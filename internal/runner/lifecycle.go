package runner

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/darkraise/ghr/internal/config"
	"github.com/darkraise/ghr/internal/github"
	"github.com/darkraise/ghr/internal/model"
	"github.com/darkraise/ghr/internal/sched"
	"github.com/darkraise/ghr/internal/system"
)

const (
	finishTimeout  = 15 * time.Minute // bounds one finish attempt, so Wait returns on shutdown
	finishRetry    = 30 * time.Second // delay before a failed finish runs again
	conclusionWait = 30 * time.Minute // how long a finished job's conclusion is polled before "unknown"
	// maxCleanupFailures bounds consecutive failed Docker cleanups of one
	// instance (about five minutes at finishRetry) before finish frees its slot.
	maxCleanupFailures = 10
	// rollbackTimeout bounds a failed spawn's rollback, which outlives the
	// tick's context so that a cancelled tick leaks no registration.
	rollbackTimeout = 30 * time.Second
	// maxArchivedLog bounds each log file kept in an instance's archive.
	maxArchivedLog = 16 << 20
)

// RandomID returns 6 lowercase hex characters.
func RandomID() string {
	b := make([]byte, 3)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return !os.IsNotExist(err)
}

// realDirOrRemove returns nil when path is a directory itself, not a link to
// one. Anything else there is removed, a link without following it, and
// reported as fs.ErrNotExist.
func realDirOrRemove(path string) error {
	fi, err := os.Lstat(path)
	if err != nil || fi.IsDir() {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return fs.ErrNotExist
}

// uniqueID returns an ID with no live instance, instance dir, log archive,
// pending history record or history entry, so retained logs and history never
// collide. An unreadable path counts as taken, so the attempts are bounded.
func (m *Manager) uniqueID() (string, error) {
	for range 1000 {
		id := m.NewID()
		m.mu.Lock()
		_, taken := m.insts[id]
		taken = taken || m.histIDs[id]
		m.mu.Unlock()
		if !taken && !exists(m.instanceDir(id)) && !exists(filepath.Join(m.Paths.Logs, id)) &&
			!exists(m.pendingPath(id)) {
			return id, nil
		}
	}
	return "", errors.New("no free runner ID: check that the instance, log and pending dirs are readable")
}

func (m *Manager) pendingPath(id string) string { return filepath.Join(m.Paths.Pending, id+".json") }

// spawn registers a JIT runner for repo and starts it in a transient unit.
func (m *Manager) spawn(ctx context.Context, cfg *config.Config, repo string) error {
	r := cfg.Repo(repo)
	if r == nil {
		return fmt.Errorf("repo %s not configured", repo)
	}
	id, err := m.uniqueID()
	if err != nil {
		return err
	}
	name := "ghr-" + r.Name + "-" + id
	labels := cfg.CustomLabels(*r)
	// GitHub gives a JIT runner exactly the labels it is registered with, so the
	// system labels that jobs request (self-hosted, linux, x64) must be sent too.
	jit, err := m.GH.GenerateJITConfig(ctx, r.Name, name, cfg.EffectiveLabels(*r))
	if err != nil {
		return err
	}
	dir := m.instanceDir(id)
	fail := func(err error) error {
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), rollbackTimeout)
		defer cancel()
		if rerr := removeAll(dir); rerr == nil {
			m.removePrivate(id)
		} else {
			m.Events.Add("warn", r.Name, "spawn %s: remove dir: %v; reconciliation retries", id, rerr)
		}
		if derr := m.GH.DeleteRunner(dctx, r.Name, jit.Runner.ID); derr != nil && !github.IsKind(derr, github.ErrNotFound) {
			m.mu.Lock()
			m.undeleted[jit.Runner.ID] = registration{repo: r.Name, name: name}
			m.mu.Unlock()
			m.Events.Add("warn", r.Name, "spawn %s: delete registration: %v (reconciliation retries)", id, derr)
		}
		return err
	}
	dist, err := m.Host.ReadLink(m.Paths.Dist)
	if err != nil {
		return fail(err)
	}
	if err := m.Host.CopyTree(ctx, dist, dir); err != nil {
		return fail(err)
	}
	meta := Meta{ID: id, Repo: r.Name, RunnerID: jit.Runner.ID, RunnerName: name, Labels: labels,
		DistVersion: filepath.Base(dist), SpawnedAt: m.Now()}
	if err := m.writePrivateMeta(meta); err != nil {
		return fail(err)
	}
	// A copy for a person reading the directory; nothing trusts it.
	if err := writeJSON(filepath.Join(dir, MetaFile), meta); err != nil {
		return fail(err)
	}
	if b, ok := m.artifactSettingsFor(r.Name); ok {
		if err := m.writeArtifactSettings(dir, b); err != nil {
			m.Events.Add("warn", r.Name, "spawn %s: cannot write the artifact store settings: %v; its job uses GitHub's storage", id, err)
		}
	}
	if err := m.Host.ChownR(ctx, dir, RunnerUser); err != nil {
		return fail(err)
	}
	limits := cfg.LimitsFor(*r)
	spec := system.UnitSpec{
		Unit:    UnitPrefix + id,
		User:    RunnerUser,
		WorkDir: dir,
		Props: []string{
			"MemoryMax=" + limits.MemoryMax,
			"CPUQuota=" + limits.CPUQuota,
			"KillMode=control-group",
		},
		Env: map[string]string{
			"HOME":                              m.Paths.Home,
			"GHR_INSTANCE_DIR":                  dir,
			"RUNNER_TOOL_CACHE":                 m.Paths.ToolCache,
			"DOTNET_INSTALL_DIR":                filepath.Join(m.Paths.ToolCache, "dotnet"),
			"COMPOSE_PROJECT_NAME":              "ghr-" + id,
			"ACTIONS_RUNNER_HOOK_JOB_STARTED":   filepath.Join(m.Paths.Hooks, "job-started.sh"),
			"ACTIONS_RUNNER_HOOK_JOB_COMPLETED": filepath.Join(m.Paths.Hooks, "job-completed.sh"),
		},
		Command: []string{filepath.Join(dir, "run.sh"), "--jitconfig", jit.EncodedJITConfig},
	}
	if err := m.SD.Start(ctx, spec); err != nil {
		// systemd-run can fail after the unit started, which would then run
		// from dir with the registration. A unit that does not stop stays
		// tracked as starting: maintenance and the caps must still see it,
		// and the exit and start-timeout paths clean it up once it is down.
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), rollbackTimeout)
		serr := m.SD.Stop(dctx, spec.Unit)
		cancel()
		if serr != nil {
			m.mu.Lock()
			m.insts[id] = &instance{Meta: meta, State: sched.Starting, StateSince: m.Now()}
			m.mu.Unlock()
			m.Events.Add("warn", r.Name, "spawn %s: stop after a failed start: %v; tracked until the unit is down", id, serr)
			return err
		}
		return fail(err)
	}
	m.mu.Lock()
	m.insts[id] = &instance{Meta: meta, State: sched.Starting, StateSince: m.Now()}
	m.mu.Unlock()
	m.Events.Add("info", r.Name, "spawned %s (%s)", id, meta.DistVersion)
	return nil
}

func parseTime(s string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339, s)
	return t, err == nil
}

// jobInfo builds the running-job view from a hook record; a missing or
// unparsable start time falls back to now.
func jobInfo(rec JobRecord, now time.Time) *model.JobInfo {
	runID, _ := strconv.ParseInt(rec.RunID, 10, 64)
	attempt, _ := strconv.Atoi(rec.RunAttempt)
	started, ok := parseTime(rec.StartedAt)
	if !ok {
		started = now
	}
	return &model.JobInfo{RunID: runID, RunAttempt: attempt, RunNumber: rec.RunNumber, Workflow: rec.Workflow, Name: rec.Job, StartedAt: started}
}

// readJobFiles marks instances busy once their job-started hook has written job.json.
func (m *Manager) readJobFiles() {
	for _, i := range m.snapshot() {
		if i.State != sched.Starting && i.State != sched.Idle && i.State != sched.Busy {
			continue
		}
		var rec JobRecord
		if err := readJobJSON(filepath.Join(m.instanceDir(i.ID), JobFile), &rec); err != nil {
			continue
		}
		m.mu.Lock()
		inst, ok := m.insts[i.ID]
		if ok && inst.State != sched.Cleaning {
			if inst.State == sched.Starting || inst.State == sched.Idle {
				m.enterLocked(inst, sched.Busy, m.Now())
			}
			if inst.Job == nil {
				inst.Job = jobInfo(rec, m.Now())
			} else if inst.Job.RunNumber == "" && rec.RunNumber != "" {
				// A copy, not an in-place edit: finish may hold the old pointer.
				j := *inst.Job
				j.RunNumber = rec.RunNumber
				if j.Workflow == "" {
					j.Workflow = rec.Workflow
				}
				inst.Job = &j
			}
		}
		m.mu.Unlock()
	}
}

// refreshRunners moves starting and idle instances to idle or busy from the
// runners API, so an idle runner GitHub reports busy is busy even before its
// hook record or the jobs API shows the job, and notes how long an idle
// runner has been offline.
func (m *Manager) refreshRunners(ctx context.Context) {
	now := m.Now()
	for _, i := range m.snapshot() {
		if i.State != sched.Starting && i.State != sched.Idle {
			continue
		}
		r, err := m.GH.GetRunner(ctx, i.Repo, i.RunnerID)
		if err != nil {
			if tokenRejected(err) || github.IsKind(err, github.ErrRateLimit) {
				m.apiErr(i.Repo, err, now)
				return
			}
			if github.IsKind(err, github.ErrAuth) {
				m.repoRefused(i.Repo, err, now)
				continue
			}
			if github.IsKind(err, github.ErrNotFound) {
				if m.registrationGone(ctx, i.Repo, i.RunnerID, now) {
					m.markAnswered(i.ID)
					m.markLost(i.ID)
				} else if !m.apiAllowed(now) {
					return // the list was refused for the whole token, or rate-limited
				}
			}
			continue // start_timeout handles runners that never appear
		}
		m.markAnswered(i.ID)
		if r.Busy {
			m.move(i.ID, sched.Busy, sched.Starting, sched.Idle)
		} else if r.Status == "online" {
			m.move(i.ID, sched.Idle, sched.Starting)
		}
		m.noteOnline(i.ID, r.Busy || r.Status == "online", now)
	}
}

// registrationGone reports whether repo's runner list answers and does not
// hold runner id. A 404 for one runner cannot say that by itself: GitHub also
// answers 404 when the token cannot see the repository. A list that cannot be
// read goes through apiErr and concludes nothing. The list is read once per
// repository per tick.
func (m *Manager) registrationGone(ctx context.Context, repo string, id int64, now time.Time) bool {
	l := m.runnerList(ctx, repo, now)
	return l.ok && !slices.ContainsFunc(l.runners, func(r github.Runner) bool { return r.ID == id })
}

// runnerList reads repo's registered runners once per tick. A list that
// cannot be read goes through apiErr and is kept as unread for the tick.
func (m *Manager) runnerList(ctx context.Context, repo string, now time.Time) runnerList {
	key := strings.ToLower(repo)
	m.mu.Lock()
	l, read := m.lists[key]
	m.mu.Unlock()
	if read {
		return l
	}
	runners, err := m.GH.ListRunners(ctx, repo)
	if err != nil {
		if tokenRejected(err) || github.IsKind(err, github.ErrRateLimit) {
			m.apiErr(repo, err, now)
		} else {
			m.repoRefused(repo, err, now)
		}
	} else {
		l = runnerList{runners: runners, ok: true}
	}
	m.mu.Lock()
	m.lists[key] = l
	m.mu.Unlock()
	return l
}

// markLost records that an idle instance's registration is confirmed missing.
// A starting one is left to the start timeout: a registration made seconds
// ago is not declared gone on one reading.
func (m *Manager) markLost(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i, ok := m.insts[id]; ok && i.State == sched.Idle {
		i.deregistered, i.lost = true, true
	}
}

// refreshUnits starts cleanup for every instance whose unit has confirmed
// exited, and retries failed cleanups. An unknown unit state is never an exit.
func (m *Manager) refreshUnits(ctx context.Context) {
	now := m.Now()
	for _, i := range m.snapshot() {
		if i.State == sched.Cleaning {
			if !i.finishing && !now.Before(i.retryFinish) {
				m.beginFinish(i.ID)
			}
			continue
		}
		active, err := m.SD.Active(ctx, UnitPrefix+i.ID)
		if err == nil && !active {
			// Recorded here, not in the cleanup that runs in the background:
			// this tick plans its spawns before that cleanup ends.
			if repo, yes := m.neverOnline(i.ID); yes {
				d := m.spawnFailed(repo, "runner exited before coming online", now)
				m.Events.Add("warn", repo, "runner %s exited before coming online; next spawn in %s", i.ID, d)
			}
			// The snapshot can be out of date by now: a stop may have started
			// the cleanup, and one that failed waits for its retry time.
			m.startFinish(i.ID, true)
		}
	}
}

// neverOnline reports whether a runner this process spawned is gone without
// ever having come online: not one a person stopped, not one already in
// cleanup, and not one that ran a whole job between two ticks. A runner that
// ran a whole job between two ticks did come online, so its repository's
// failed starts are forgotten.
func (m *Manager) neverOnline(id string) (repo string, yes bool) {
	m.mu.Lock()
	i, ok := m.insts[id]
	if !ok || i.State == sched.Cleaning || i.cameOnline || i.adopted || i.stopping || i.startFailed {
		m.mu.Unlock()
		return "", false
	}
	repo = i.Repo
	m.mu.Unlock()
	if exists(filepath.Join(m.instanceDir(id), JobFile)) {
		m.mu.Lock()
		m.clearSpawnBackoffLocked(repo)
		m.mu.Unlock()
		return "", false
	}
	return repo, true
}

// beginFinish moves an instance to cleaning and runs finish in the background.
// A failed finish leaves it cleaning (holding its repo slot) for refreshUnits to retry.
// It starts nothing once Close has been called: the instance dir stays, and
// adoption cleans the runner up at the next start.
func (m *Manager) beginFinish(id string) { m.startFinish(id, false) }

// startFinish is beginFinish; with skipCleaning it leaves an instance that is
// already cleaning alone, so that only refreshUnits retries a failed finish,
// when its delay has passed.
func (m *Manager) startFinish(id string, skipCleaning bool) {
	m.mu.Lock()
	i, ok := m.insts[id]
	if !ok || i.finishing || m.closed || (skipCleaning && i.State == sched.Cleaning) {
		m.mu.Unlock()
		return
	}
	if i.State != sched.Cleaning {
		i.State = sched.Cleaning
		i.StateSince = m.Now()
	}
	i.finishing = true
	repo := i.Repo
	// Counted under the lock that guards closed: a caller that outlives the
	// run loop must not add to the group while Wait runs.
	m.wg.Add(1)
	m.mu.Unlock()
	go func() {
		defer m.wg.Done()
		ctx, cancel := context.WithTimeout(context.Background(), finishTimeout)
		defer cancel()
		err := m.finish(ctx, id)
		m.mu.Lock()
		if i, ok := m.insts[id]; ok {
			i.finishing = false
			if err != nil {
				i.retryFinish = m.Now().Add(finishRetry)
			}
		}
		m.mu.Unlock()
		if err != nil {
			m.Events.Add("warn", repo, "cleanup of %s failed, retrying in %s: %v", id, finishRetry, err)
		}
	}()
}

// pending is a finished job's history record waiting for its final conclusion.
// It is written before any cleanup step, so a crash at any point loses nothing.
type pending struct {
	Entry      model.HistoryEntry `json:"entry"`
	RunnerName string             `json:"runner_name"`
	Cleanup    int                `json:"cleanup"`
	Deadline   time.Time          `json:"deadline"`
}

// pendingFor builds the record from the job the manager knows of, and from
// job.json only when it knows none, for a job too short for a tick to see.
// The known job is the one the jobs API confirmed or, until a tick confirms
// it, job.json as an earlier tick or Adopt read it. The job can rewrite
// job.json, so once a job is known the record moves only the finish time,
// within the job's run time; finalize takes a conclusion only from a job of
// that run on this runner. ok is false when no job ran.
func (m *Manager) pendingFor(i instance, rec JobRecord, recOK bool) (pending, bool) {
	if !recOK && i.Job == nil {
		return pending{}, false
	}
	now := m.Now()
	e := model.HistoryEntry{ID: i.ID, Repo: i.Repo, Conclusion: "unknown", StartedAt: i.SpawnedAt, FinishedAt: now}
	if i.Job != nil {
		e.RunID, e.RunAttempt, e.RunNumber, e.Workflow = i.Job.RunID, i.Job.RunAttempt, i.Job.RunNumber, i.Job.Workflow
		e.JobName, e.HTMLURL, e.StartedAt = i.Job.Name, i.Job.HTMLURL, i.Job.StartedAt
		// The jobs API has no run number, so it is the record's, as
		// readJobFiles would have copied it at the next tick.
		if e.RunNumber == "" && recOK {
			e.RunNumber = rec.RunNumber
			if e.Workflow == "" {
				e.Workflow = rec.Workflow
			}
		}
		if t, ok := parseTime(rec.FinishedAt); recOK && ok && !t.After(now) {
			e.FinishedAt = t
			if t.Before(e.StartedAt) {
				e.FinishedAt = e.StartedAt
			}
		}
	} else {
		if id, err := strconv.ParseInt(rec.RunID, 10, 64); err == nil && id != 0 {
			e.RunID = id
		}
		e.RunAttempt, _ = strconv.Atoi(rec.RunAttempt)
		e.RunNumber, e.Workflow, e.JobName = rec.RunNumber, rec.Workflow, rec.Job
		if t, ok := parseTime(rec.StartedAt); ok {
			e.StartedAt = t
		}
		if t, ok := parseTime(rec.FinishedAt); ok {
			e.FinishedAt = t
		}
	}
	return pending{Entry: e, RunnerName: i.RunnerName, Deadline: now.Add(conclusionWait)}, true
}

// finish runs the exit steps in an order that is safe to repeat after a crash
// or failure: pending history record, log archive, Docker cleanup, instance
// dir, registration. History itself is appended by finalize.
func (m *Manager) finish(ctx context.Context, id string) error {
	cfg := m.Config()
	m.mu.Lock()
	ip, ok := m.insts[id]
	if !ok {
		m.mu.Unlock()
		return nil
	}
	i := *ip
	m.mu.Unlock()
	dir := m.instanceDir(id)

	var rec JobRecord
	recOK := readJobJSON(filepath.Join(dir, JobFile), &rec) == nil
	p, hadJob := m.pendingFor(i, rec, recOK)
	pendingPath := m.pendingPath(id)
	if hadJob {
		if err := readJSON(pendingPath, &p); err != nil {
			err := os.MkdirAll(m.Paths.Pending, 0o755)
			if err == nil {
				err = writeJSONAtomic(pendingPath, p)
			}
			if err != nil {
				if !errors.Is(err, syscall.ENOSPC) {
					return fmt.Errorf("write pending history: %w", err)
				}
				// Docker cleanup is what frees space, so a full disk must not block
				// it; the record is written again below, before the instance dir
				// (and its job.json) is removed.
				m.Events.Add("warn", i.Repo, "write pending history of %s: %v; freeing Docker resources first", id, err)
			}
		}
	}

	// The job owns _diag and may have swapped it for a link or a file. Only a
	// real directory is archived: what follows runs as root on the archive.
	archive := filepath.Join(m.Paths.Logs, id)
	diag := filepath.Join(dir, "_diag")
	if err := realDirOrRemove(diag); err == nil {
		if err := os.MkdirAll(m.Paths.Logs, 0o755); err != nil {
			return fmt.Errorf("archive logs: %w", err)
		}
		if err := os.Rename(diag, archive); err != nil {
			return fmt.Errorf("archive logs: %w", err)
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("archive logs: %w", err)
	}
	// Checked again, as a swap between the check and the rename moves the
	// link instead.
	if err := realDirOrRemove(archive); err == nil {
		if err := pruneArchive(m.Paths.Logs, id); err != nil {
			return fmt.Errorf("prune archived logs: %w", err)
		}
		if err := m.Host.ChownR(ctx, archive, "root"); err != nil {
			return fmt.Errorf("chown archived logs: %w", err)
		}
		if err := trimArchive(m.Paths.Logs, id, m.Now()); err != nil {
			return fmt.Errorf("trim archived logs: %w", err)
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("archive logs: %w", err)
	}

	removed, err := m.cleanupDocker(ctx, cfg, id, i.Repo)
	if !hadJob {
		m.mu.Lock()
		ip.cleaned += removed
		removed = ip.cleaned
		m.mu.Unlock()
	}
	if hadJob && removed > 0 {
		// Summed in the pending record, which the start of finish reads back:
		// a retry, even one after a restart, adds to what earlier attempts
		// removed. A failed write here loses this attempt's count only.
		p.Cleanup += removed
		if werr := writeJSONAtomic(pendingPath, p); werr != nil && err == nil {
			return fmt.Errorf("write pending history: %w", werr)
		}
	}
	fails, announce := 0, false
	m.mu.Lock()
	if ip, ok := m.insts[id]; ok {
		if errors.Is(err, errListProjects) {
			// Docker unreachable: giving up would delete the instance dir and
			// leak the job's resources, so wait it out without counting.
		} else if err != nil {
			ip.cleanupFails++
		} else {
			ip.cleanupFails = 0
		}
		fails = ip.cleanupFails
		if err != nil && fails >= maxCleanupFailures && !ip.gaveUp {
			ip.gaveUp, announce = true, true
		}
	}
	m.mu.Unlock()
	if err != nil {
		// A resource held from outside the compose project (a foreign container
		// on its network, say) fails every retry; holding the repo slot forever
		// would stall the repo, so give up and leave the rest to the operator.
		if fails < maxCleanupFailures {
			return fmt.Errorf("docker cleanup: %w", err)
		}
		// A later step that fails brings finish back here on every retry.
		if announce {
			m.Events.Add("error", i.Repo, "cleanup of %s failed %d times in a row; releasing its slot, remove the leftovers by hand: %v",
				id, fails, err)
		}
	}
	if hadJob {
		if err := writeJSONAtomic(pendingPath, p); err != nil {
			return fmt.Errorf("write pending history: %w", err)
		}
	}
	if err := os.RemoveAll(dir); err != nil {
		return fmt.Errorf("remove %s: %w", dir, err)
	}
	m.removePrivate(id)
	if !i.deregistered {
		if err := m.GH.DeleteRunner(ctx, i.Repo, i.RunnerID); err != nil && !github.IsKind(err, github.ErrNotFound) {
			// Reconcile retries it even if the repository stops being served.
			m.mu.Lock()
			m.undeleted[i.RunnerID] = registration{repo: i.Repo, name: i.RunnerName}
			m.mu.Unlock()
			if !github.IsKind(err, github.ErrUnprocessable) {
				m.Events.Add("warn", i.Repo, "delete registration %s: %v (reconciliation retries)", i.RunnerName, err)
			}
		}
	}

	if !hadJob {
		m.mu.Lock()
		delete(m.insts, id)
		m.mu.Unlock()
		m.Events.Add("info", i.Repo, "runner %s exited without a job; cleanup: %d ctrs", id, removed)
		return nil
	}
	// The instance stays in the map until finalize returns, so finalizePending
	// on the tick goroutine skips this record instead of finalizing it concurrently.
	m.finalize(ctx, pendingPath)
	m.mu.Lock()
	delete(m.insts, id)
	m.mu.Unlock()
	return nil
}

// finalize appends a pending record to history once the jobs API reports the
// job completed, or with conclusion "unknown" after its deadline, then deletes it.
func (m *Manager) finalize(ctx context.Context, path string) {
	var p pending
	if err := readJSON(path, &p); err != nil {
		var syntaxErr *json.SyntaxError
		var typeErr *json.UnmarshalTypeError
		switch {
		case errors.Is(err, fs.ErrNotExist):
		case errors.As(err, &syntaxErr) || errors.As(err, &typeErr):
			m.Events.Add("warn", "", "unreadable pending history %s removed: %v", filepath.Base(path), err)
			os.Remove(path)
		}
		// Any other read error leaves the record for finalizePending to retry.
		return
	}
	e := p.Entry
	final := false
	if e.RunID != 0 {
		var jobs []github.Job
		var err error
		// A re-run moves the latest attempt on, and its jobs can carry the
		// same names on other runners.
		if e.RunAttempt > 0 {
			jobs, err = m.GH.ListAttemptJobs(ctx, e.Repo, e.RunID, e.RunAttempt)
		} else {
			jobs, err = m.GH.ListJobs(ctx, e.Repo, e.RunID)
		}
		if err != nil && !github.IsKind(err, github.ErrNotFound) {
			if github.IsKind(err, github.ErrAuth) || github.IsKind(err, github.ErrRateLimit) {
				m.apiErr(e.Repo, err, m.Now())
			}
			if m.Now().Before(p.Deadline) {
				return
			}
		}
		for _, j := range jobs {
			if j.RunnerName != p.RunnerName {
				continue
			}
			e.JobName, e.HTMLURL = j.Name, j.HTMLURL
			if j.StartedAt != nil {
				e.StartedAt = *j.StartedAt
			}
			if j.CompletedAt != nil {
				e.FinishedAt = *j.CompletedAt
			}
			if j.Status == "completed" && j.Conclusion != "" {
				e.Conclusion = j.Conclusion
				final = true
			}
		}
	}
	if !final && e.RunID != 0 && m.Now().Before(p.Deadline) {
		return
	}
	if err := m.History.Append(e); err != nil {
		m.Events.Add("warn", e.Repo, "history append: %v", err)
		return
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		m.Events.Add("warn", e.Repo, "remove pending history: %v", err)
	}
	m.mu.Lock()
	m.recordLastJob(e)
	m.histIDs[e.ID] = true
	m.mu.Unlock()
	level := "warn"
	switch e.Conclusion {
	case "success":
		level = "ok"
	case "failure":
		level = "error"
	}
	m.Events.Add(level, e.Repo, "#%s %s %s %s  cleanup: %d ctrs", e.RunNumber, e.JobName, e.Conclusion,
		e.FinishedAt.Sub(e.StartedAt).Round(time.Second), p.Cleanup)
}

// Pending lists the history records waiting for their job's conclusion,
// including those whose instance is still cleaning up. Unreadable records are
// skipped; finalize deals with them.
func (m *Manager) Pending() []model.HistoryEntry {
	entries, err := os.ReadDir(m.Paths.Pending)
	if err != nil {
		return nil
	}
	var out []model.HistoryEntry
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || !idRe.MatchString(id) {
			continue
		}
		var p pending
		if err := readJSON(filepath.Join(m.Paths.Pending, e.Name()), &p); err == nil {
			out = append(out, p.Entry)
		}
	}
	return out
}

// finalizePending retries every pending history record whose instance is gone.
func (m *Manager) finalizePending(ctx context.Context) {
	entries, err := os.ReadDir(m.Paths.Pending)
	if err != nil {
		return
	}
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || !idRe.MatchString(id) {
			continue
		}
		m.mu.Lock()
		_, live := m.insts[id]
		m.mu.Unlock()
		if !live {
			m.finalize(ctx, filepath.Join(m.Paths.Pending, e.Name()))
		}
	}
}

// stopIdle stops idle runners chosen by sched.IdleToStop. It chooses from
// planConfig, so every idle runner of a blocked repo is stopped. An unread
// repo is not blocked: its runners stay.
func (m *Manager) stopIdle(ctx context.Context, cfg *config.Config, now time.Time) {
	byID := map[string]instance{}
	for _, i := range m.snapshot() {
		byID[i.ID] = i
	}
	for _, id := range sched.IdleToStop(m.planConfig(cfg), m.schedInstances(cfg), now) {
		if m.stopIdleRunner(ctx, byID[id], now) == idleKept && !m.apiAllowed(now) {
			return
		}
	}
}

// stopDeregistered retries the unit stop of idle runners whose registration
// is already gone. It needs no GitHub call, so it runs on the ticks in which
// API calls are not allowed and stopIdle does not run.
func (m *Manager) stopDeregistered(ctx context.Context, now time.Time) {
	for _, i := range m.snapshot() {
		if i.State == sched.Idle && i.deregistered {
			m.stopIdleRunner(ctx, i, now)
		}
	}
}

// idleStop is what stopIdleRunner did with an idle runner.
type idleStop int

const (
	idleStopped idleStop = iota
	idleBusy             // the runners API reported a job; it is busy now
	idleKept             // the check or the stop failed; it keeps running
)

// stopIdleRunner stops i only after the runners API affirms it is not busy
// and its registration is deleted; any error leaves it running. GitHub
// refuses to delete a busy runner (422), so a job handed to i after the check
// is never killed by the stop.
func (m *Manager) stopIdleRunner(ctx context.Context, i instance, now time.Time) idleStop {
	m.mu.Lock()
	cur := m.insts[i.ID]
	// A stop a person asked for can move the runner to cleanup, or remove it,
	// after the caller's snapshot, and that cleanup deletes the registration
	// itself. The unit is down either way, so this counts as stopped.
	if cur == nil || cur.State == sched.Cleaning {
		m.mu.Unlock()
		return idleStopped
	}
	gone := cur.deregistered
	m.mu.Unlock()
	// A runner whose registration is already gone can take no job and its
	// check answers 404, so only the unit stop is repeated.
	if !gone {
		if res, ok := m.deregisterIdle(ctx, i, now); !ok {
			return res
		}
	}
	// Deregistered, the runner exits on its own even if this stop fails.
	if err := m.SD.Stop(ctx, UnitPrefix+i.ID); err != nil {
		m.Events.Add("warn", i.Repo, "stop idle %s: %v", i.ID, err)
		return idleKept
	}
	m.mu.Lock()
	lost, offline := false, time.Time{}
	if p := m.insts[i.ID]; p != nil {
		lost, offline = p.lost, p.offlineSince
	}
	m.mu.Unlock()
	switch {
	case lost:
		m.Events.Add("warn", i.Repo, "runner %s registration is gone; stopped", i.ID)
	case !offline.IsZero() && now.Sub(offline) >= m.Config().StartTimeout.D():
		m.Events.Add("warn", i.Repo, "runner %s offline for %s; replaced", i.ID, now.Sub(offline).Round(time.Second))
	default:
		m.Events.Add("info", i.Repo, "stopped idle runner %s", i.ID)
	}
	return idleStopped
}

// deregisterIdle deletes i's registration once the runners API affirms it is
// not busy; ok is false, with what became of i, when it did not.
func (m *Manager) deregisterIdle(ctx context.Context, i instance, now time.Time) (idleStop, bool) {
	r, err := m.GH.GetRunner(ctx, i.Repo, i.RunnerID)
	if err != nil {
		if !github.IsKind(err, github.ErrNotFound) {
			m.apiErr(i.Repo, err, now)
			return idleKept, false
		}
		if !m.registrationGone(ctx, i.Repo, i.RunnerID, now) {
			return idleKept, false
		}
		m.markLost(i.ID)
		return idleStopped, true
	}
	if r.Busy {
		m.move(i.ID, sched.Busy, sched.Starting, sched.Idle)
		return idleBusy, false
	}
	if err := m.GH.DeleteRunner(ctx, i.Repo, i.RunnerID); err != nil {
		switch {
		case github.IsKind(err, github.ErrUnprocessable):
			m.move(i.ID, sched.Busy, sched.Starting, sched.Idle)
			return idleBusy, false
		case github.IsKind(err, github.ErrNotFound):
			if !m.registrationGone(ctx, i.Repo, i.RunnerID, now) {
				return idleKept, false
			}
			m.markLost(i.ID)
			return idleStopped, true
		}
		m.apiErr(i.Repo, err, now)
		return idleKept, false
	}
	m.mu.Lock()
	if p := m.insts[i.ID]; p != nil {
		p.deregistered = true
	}
	m.mu.Unlock()
	return idleStopped, true
}

// stopStartTimedOut deregisters and stops runners that never came online.
// GitHub refuses to delete a busy runner (422), so a job handed to one at the
// last moment is never killed by the stop.
func (m *Manager) stopStartTimedOut(ctx context.Context, cfg *config.Config, now time.Time) {
	for _, id := range sched.StartTimedOut(cfg, m.schedInstances(cfg), now) {
		m.mu.Lock()
		i, ok := m.insts[id]
		var cur instance
		if ok {
			cur = *i
		}
		m.mu.Unlock()
		// A stop a person asked for can finish and remove a runner while this
		// loop is stopping another one, and a job recorded meanwhile makes it
		// busy. A runner the runners API did not answer for in this tick is
		// left alone: an API pause or a failed call says nothing about whether
		// it came online. One already deregistered can take no job. One already
		// stopped for its timeout waits for refreshUnits to see its unit exit.
		if !ok || cur.State != sched.Starting || cur.startFailed || (!cur.answered && !cur.deregistered) {
			continue
		}
		repo := cur.Repo
		if !cur.deregistered {
			if !m.apiAllowed(now) {
				continue
			}
			err := m.GH.DeleteRunner(ctx, repo, cur.RunnerID)
			switch {
			case github.IsKind(err, github.ErrUnprocessable):
				m.move(id, sched.Busy, sched.Starting, sched.Idle)
				continue
			case github.IsKind(err, github.ErrNotFound):
				// A 404 also answers a token that cannot see the repository,
				// and a runner that took a job meanwhile must not be killed
				// on it: only a readable runner list without it says gone.
				if !m.registrationGone(ctx, repo, cur.RunnerID, now) {
					continue
				}
			case err != nil:
				m.apiErr(repo, err, now)
				continue
			}
			m.mu.Lock()
			if p := m.insts[id]; p != nil {
				p.deregistered = true
			}
			m.mu.Unlock()
		}
		if err := m.SD.Stop(ctx, UnitPrefix+id); err != nil {
			m.Events.Add("warn", repo, "stop %s: %v", id, err)
			continue
		}
		// Recorded now, not by the refreshUnits that sees the unit exit, because
		// this tick can plan the replacement first.
		m.mu.Lock()
		if p := m.insts[id]; p != nil {
			p.startFailed = true
		}
		m.mu.Unlock()
		d := m.spawnFailed(repo, "runner did not come online", now)
		m.Events.Add("warn", repo, "runner %s did not come online within %s; stopped, next spawn in %s", id, cfg.StartTimeout, d)
	}
}
