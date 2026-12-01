export interface AuthState {
  setup_required: boolean
  authenticated: boolean
}

export interface JobInfo {
  run_id: number
  run_attempt?: number
  run_number: string
  workflow: string
  name: string
  html_url?: string
  started_at: string
}

export interface InstanceStatus {
  id: string
  repo: string
  runner_name: string
  state: string
  since: string
  job?: JobInfo
  stopping?: boolean
}

export interface HistoryEntry {
  id: string
  repo: string
  run_id: number
  run_attempt?: number
  run_number: string
  workflow: string
  job_name: string
  conclusion: string
  started_at: string
  finished_at: string
  html_url?: string
}

export interface RepoStatus {
  name: string
  paused: boolean
  removing?: boolean
  max: number
  active: number
  queued: number
  oldest_queued_at?: string
  error?: string
  last_job?: HistoryEntry
  // GitHub's last reported visibility; absent until GitHub has answered.
  public?: boolean
}

export interface MaintenanceStatus {
  running: boolean
  last_started?: string
  last_finished?: string
  last_outcome?: string
}

export interface RunnerUpdate {
  installed?: string
  latest?: string
  latest_published?: string
  deadline?: string
  checked_at?: string
  check_error?: string
  queued?: boolean
  queued_at?: string
  running?: boolean
  preparing?: boolean
  last_outcome?: string
  last_error?: string
  last_finished?: string
}

// ghr's own release state; an older daemon sends none.
export interface GhrUpdate {
  installed: string
  development?: boolean
  newer?: boolean
  latest?: string
  checked_at?: string
  check_error?: string
  installing?: boolean
  // download, verify, smoke, waiting, swap or restart
  step?: string
  restart_pending?: string
  last_outcome?: string
  last_error?: string
}

export type JobName = "ghr_update_check" | "runner_update_check" | "prune" | "storage_measure" | "package_index"

// A background task. name is typed string: a JSON fixture's strings do not
// narrow to JobName.
export interface JobStatus {
  name: string
  title: string
  description: string
  enabled: boolean
  every: string
  running?: boolean
  pending?: boolean
  last_start?: string
  last_finish?: string
  last_error?: string
  next?: string
}

export interface JobConfig {
  enabled: boolean
  every: string
}

export type JobsConfig = Record<JobName, JobConfig>

export interface JobPatch {
  enabled?: boolean
  every?: string
}

export interface RestartStatus {
  pending?: string[]
  blocked_by?: string[]
  available: boolean
  web_listen?: string
  failed?: string
}

export interface WebListenError {
  address: string
  reason: string
  serving_on?: string
}

export interface Status {
  now: string
  epoch: string
  mode: string
  global_max: number
  degraded: boolean
  degraded_reason?: string
  rate_remaining: number
  rate_limit?: number
  disk_pct: number
  disk_used_bytes: number
  disk_total_bytes: number
  disk_root?: string
  repos: RepoStatus[]
  instances: InstanceStatus[]
  maintenance: MaintenanceStatus
  runner_update: RunnerUpdate
  web_setup_required?: boolean
  unconfigured?: boolean
  setup_pending?: boolean
  restart: RestartStatus
  web_listen_error?: WebListenError
  github_storage?: StorageAlert
  artifact_store?: ArtifactStoreSummary
  ghr_update?: GhrUpdate
  jobs?: JobStatus[]
}

export interface SetupState {
  configured: boolean
  starting: boolean
  setup_pending: boolean
  toolchains_pending: boolean
  owner: string
  web_listen: string
}

export interface GhrEvent {
  seq: number
  time: string
  level: string
  repo?: string
  msg: string
}

export interface Step {
  number: number
  name: string
  status: string
  conclusion: string
  started_at?: string
  completed_at?: string
}

export interface LogChunk {
  data: string
  next: string
}

export interface Container {
  id: string
  name: string
  image: string
  state: string
  project: string
}

export interface MetricSample {
  at: string
  live: number
  queued: number
  cpu?: number
  mem?: number
}

export interface Metrics {
  samples: MetricSample[]
  cpu?: number
  mem_used?: number
  mem_total?: number
  disk_pct: number
}

export interface RunnerLimits {
  memory_max: string
  cpu_quota: string
}

export interface WebConfig {
  listen?: string
  hosts?: string[]
}

export interface RepoConfig {
  name: string
  max?: number
  warm?: number
  labels?: string[]
  cleanup_name_prefixes?: string[]
  paused?: boolean
  removing?: boolean
  allow_public?: boolean
  runner_limits?: Partial<RunnerLimits>
}

export interface Config {
  owner: string
  mode: string
  global_max: number
  poll_interval: string
  start_timeout: string
  idle_timeout: string
  disk_high_water: number
  build_cache_keep: string
  history_retention: string
  labels: string[] | null
  runner_limits: RunnerLimits
  repos: RepoConfig[] | null
  watch_repos?: string[]
  web?: WebConfig
  github_storage?: GitHubStorageConfig
  artifact_store?: ArtifactStoreConfig
  jobs?: JobsConfig
}

export interface TokenStatus {
  state: string
  checked_at?: string
  reason?: string
  rate_remaining?: number
  rate_limit?: number
  rate_reset?: string
  expires_at?: string
}

export interface Registration {
  id: number
  name: string
  status: string
  busy: boolean
  labels: string[]
  ghr: boolean
}

export interface LabelGroup {
  labels: string[]
  jobs: string[]
  more: number
  count: number
  last_seen: string
}

export interface LabelCheck {
  state: string
  checked_at?: string
  partial: boolean
  error?: string
  groups: LabelGroup[]
}

export interface AvailableRepo {
  name: string
  private: boolean
  configured: boolean
  watched: boolean
}

export interface Toolchain {
  tool: string
  version: string
  arch: string
  path: string
  bytes: number
  installed_at: string
}

export interface Folder {
  name: string
  bytes: number
}

export interface PackageCache {
  name: string
  label: string
  paths: string[] | null
  present: boolean
  bytes: number
  files: number
  last_written?: string
}

export interface DockerRow {
  type: string
  count: number
  active: number
  bytes: number
  reclaimable: number
}

export interface BuildCacheType {
  type: string
  count: number
  bytes: number
  reclaimable: number
}

export interface DockerDisk {
  rows: DockerRow[] | null
  build_cache_types: BuildCacheType[] | null
  disk_pct: number
}

export interface Operation {
  id: string
  kind: string
  target: string
  started_at: string
  progress?: string
  finished_at?: string
  outcome?: string
  message?: string
}

export interface Operations {
  current: Operation | null
  queued: number
  recent: Operation[] | null
}

export interface PruneStep {
  name: string
  freed: number
  error?: string
}

export interface LastPrune {
  trigger: string
  scope: string
  started_at: string
  finished_at?: string
  outcome?: string
  steps: PruneStep[] | null
}

export interface Storage {
  toolchains: Toolchain[] | null
  other_tool_cache: Folder[] | null
  package_caches: PackageCache[] | null
  docker: DockerDisk
  measured_at?: string
  measuring: boolean
  measure_error?: string
  operations: Operations
  last_prune: LastPrune | null
  caches_on_data_root: boolean
}

export interface ToolchainChoice {
  spec: string
  version: string
  lts?: boolean
}

// An apt package. version is set only while it is installed; candidate is
// read only for managed packages.
export interface PackageInfo {
  name: string
  version?: string
  candidate?: string
  description?: string
  installed: boolean
  upgradable?: boolean
  bytes: number
  managed?: boolean
  error?: string
}

export interface Packages {
  index_updated_at?: string
  managed: PackageInfo[] | null
  base: PackageInfo[] | null
  detected: PackageInfo[] | null
}

export interface AddPackagesResult {
  adopt: string[]
  install: string[]
}

export interface RunnerLimitsPatch {
  memory_max?: string
  cpu_quota?: string
}

// A null max or warm clears the value, so the repository inherits it again.
export interface RepoPatch {
  max?: number | null
  warm?: number | null
  labels?: string[]
  cleanup_name_prefixes?: string[]
  paused?: boolean
  allow_public?: boolean
  // An empty value clears the repository's override.
  runner_limits?: RunnerLimitsPatch
}

export interface WebPatch {
  listen?: string
  hosts?: string[]
}

export interface ConfigPatch {
  mode?: string
  global_max?: number
  poll_interval?: string
  start_timeout?: string
  idle_timeout?: string
  history_retention?: string
  disk_high_water?: number
  build_cache_keep?: string
  labels?: string[]
  runner_limits?: RunnerLimitsPatch
  repos?: Record<string, RepoPatch>
  web?: WebPatch
  github_storage?: GitHubStoragePatch
  artifact_store?: ArtifactStorePatch
  jobs?: Partial<Record<JobName, JobPatch>>
}

export interface AddRepoRequest {
  name: string
  max?: number
  labels?: string[]
  allow_public: boolean
}

export type PruneScope = "standard" | "build-cache-keep" | "build-cache-all" | "dangling-images" | "unused-volumes"

export type ActivityWindow = "1h" | "3h" | "24h" | "7d" | "30d"

export interface ActivitySegment {
  state: string
  from: string
  to: string | null
}

export interface ActivityRun {
  instance_id: string
  repo: string
  workflow?: string
  job?: string
  run_number?: string
  segments: ActivitySegment[]
  html_url?: string
  stopping?: boolean
}

export interface ActivityLane {
  runs: ActivityRun[]
}

export interface ActivityBucket {
  start: string
  end: string
  busy_minutes: number
  busy_pct: number | null
  succeeded: number
  failed: number
  cancelled: number
  unknown: number
  waiting_max: number | null
  cpu_avg: number | null
}

export interface ActivityPoint {
  at: string
  value: number
}

export interface ActivityCPU {
  at: string
  cpu: number | null
  mem: number | null
}

export interface ActivityHour {
  start: string
  succeeded: number
  failed: number
  cancelled: number
  unknown: number
}

export interface ActivityRepo {
  repo: string
  hours: ActivityHour[]
  week: ActivityWeek
}

export interface ActivityWeek {
  succeeded: number
  failed: number
  cancelled: number
  unknown: number
}

export interface Activity {
  window: string
  tz: string
  from: string
  to: string
  capacity: number | null
  history_from: string
  lanes: ActivityLane[]
  buckets: ActivityBucket[]
  waiting: ActivityPoint[]
  cpu: ActivityCPU[]
  repos: ActivityRepo[]
}

export interface ActionsRun {
  repo: string
  id: number
  run_number: number
  workflow: string
  title: string
  branch: string
  event: string
  actor: string
  status: string
  conclusion: string
  started_at: string
  updated_at: string
  html_url: string
  ghr: boolean
  watched: boolean
}

export interface ActionsRepo {
  repo: string
  watched: boolean
  error?: string
  retry_at?: string
}

export interface Actions {
  fetched_at: string
  runs: ActionsRun[]
  repos: ActionsRepo[]
}

export interface RunJob {
  id: number
  name: string
  status: string
  conclusion: string
  started_at?: string
  completed_at?: string
  runner_name: string
  labels: string[]
  html_url: string
  ghr: boolean
  steps: Step[]
}

export interface GraphNode {
  key: string
  name: string
  column: number
  needs: string[]
  job_ids: number[]
  group: boolean
}

export interface RunGraph {
  nodes: GraphNode[]
}

export interface RunArtifact {
  id: number
  name: string
  size_bytes: number
  expired: boolean
  expires_at?: string
}

export interface RunDetail {
  repo: string
  watched: boolean
  id: number
  run_number: number
  attempt: number
  attempts: number
  workflow: string
  title: string
  branch: string
  event: string
  actor: string
  status: string
  conclusion: string
  head_sha: string
  path: string
  pull_requests: number[]
  started_at: string
  updated_at: string
  html_url: string
  jobs: RunJob[]
  graph?: RunGraph
  graph_note?: string
  artifacts: RunArtifact[]
  fetched_at: string
}

export interface Annotation {
  level: string
  job_id: number
  job_name: string
  step: number
  step_name: string
  line: number
  message: string
}

// omitted maps a job ID, as a JSON object key, to the annotations beyond the
// per-job cap.
export interface RunAnnotations {
  items: Annotation[]
  omitted: Record<string, number>
  unread: number
  expired_logs: number
  too_large: number
  failed: number
}

export interface LogLine {
  n: number
  kind: string
  text: string
}

export interface LogStep {
  number: number
  name: string
  lines: LogLine[]
}

export interface JobLog {
  job_id: number
  too_large: boolean
  expired: boolean
  no_log: boolean
  steps: LogStep[]
}

export interface DownloadURL {
  url: string
}

// The quota levels; the snapshot sends them as plain strings.
export type QuotaLevel = "" | "projected" | "warn" | "critical" | "exhausted"

export interface GitHubQuota {
  month: string
  read_at: string
  included_gb_hours: number
  used_gb_hours: number
  actions_gb_hours: number
  packages_gb_hours: number
  rate_gb_hours_per_hour: number
  estimated_gb_hours: number
  projected_gb_hours: number
  runs_out_at?: string
  level: string
  resets_at: string
}

export interface ArtifactItem {
  id: number
  name: string
  bytes: number
  created_at: string
  expires_at?: string
  run_id: number
  branch: string
}

export interface CacheItem {
  id: number
  key: string
  ref: string
  bytes: number
  last_used_at: string
}

export interface RepoStorage {
  name: string
  visibility: string
  covered: boolean
  artifact_count: number
  artifact_bytes: number
  cache_count: number
  cache_bytes: number
  retention_days: number
  retention_max_days: number
  cleanup: string
  cleanup_source: string
  artifacts: ArtifactItem[]
  caches: CacheItem[]
  error?: string
}

export interface OperationFailure {
  repo: string
  id?: number
  error: string
}

export interface GitHubOperation {
  id: string
  kind: string
  repo?: string
  total: number
  done: number
  bytes: number
  failed: OperationFailure[]
  started_at: string
  finished_at?: string
}

export interface Deletion {
  at: string
  repo: string
  kind: string
  name: string
  bytes: number
  age: string
  // cleanup, expired or manual
  by: string
  // "rustfs" for the self-hosted store; absent for GitHub, as in snapshots from before it existed
  store?: string
}

export interface GitHubStorage {
  checked_at?: string
  quota?: GitHubQuota
  quota_error?: string
  error?: string
  repos: RepoStorage[]
  operation?: GitHubOperation
  deletions: Deletion[]
}

export interface StorageAlert {
  level: string
  month: string
  used_gb_hours: number
  included_gb_hours: number
  used_pct: number
  runs_out_at?: string
  resets_at: string
}

export interface GitHubStorageConfig {
  included_mb?: number
  warn_pct?: number[]
  cleanup_max_age?: string
  repos?: Record<string, { cleanup: string }>
}

// An empty cleanup_max_age turns the cleanup off; a null repository value
// removes that repository's override.
export interface GitHubStoragePatch {
  included_mb?: number
  warn_pct?: number[]
  cleanup_max_age?: string
  repos?: Record<string, string | null>
}

export interface StoragePreview {
  repo: string
  count: number
  bytes: number
}

// The key IDs arrive shortened; the API never returns a secret.
export interface ArtifactKeyInfo {
  id: string
  set_at: string
}

export interface ArtifactStoreItem {
  key: string
  name: string
  run_id: number
  attempt: number
  workflow?: string
  job?: string
  branch?: string
  sha?: string
  bytes: number
  files: number
  digest?: string
  uploaded_at: string
  expires_at?: string
}

// not_served: not listed under repos in config.yaml, so it cannot be turned on.
export type ArtifactRepoState = "on" | "off" | "not_served" | "public"

export interface ArtifactStoreRepo {
  name: string
  private: boolean
  enabled: boolean
  state: ArtifactRepoState
  // "off" or an age such as "7d"
  cleanup: string
  // override, global or default
  cleanup_source: string
  bytes: number
  count: number
  // Newest first, at most 500; count is the total.
  items: ArtifactStoreItem[]
}

export interface ArtifactStore {
  configured: boolean
  endpoint?: string
  bucket?: string
  region?: string
  admin_key?: ArtifactKeyInfo
  job_key?: ArtifactKeyInfo
  checked_at?: string
  error?: string
  used_bytes: number
  count: number
  capacity_bytes?: number
  other_bytes?: number
  repos: ArtifactStoreRepo[]
  operation?: GitHubOperation
  deletions: Deletion[]
}

export interface ArtifactStoreSummary {
  used_bytes: number
  capacity_bytes?: number
  repos_on: number
  error?: string
}

export interface ArtifactStoreCheck {
  name: string
  ok: boolean
  detail: string
}

export interface ArtifactStoreTest {
  checks: ArtifactStoreCheck[]
}

export type ArtifactLinkTTL = "1h" | "24h" | "7d"

export type ArtifactKeyWhich = "admin" | "job"

export interface ArtifactLink {
  url: string
  expires_at: string
}

export interface ArtifactStoreConfig {
  endpoint?: string
  bucket?: string
  region?: string
  cleanup_max_age?: string
  capacity_gb?: number
  repos?: Record<string, { enabled?: boolean; cleanup?: string }>
}

// Repository switches and cleanup go through PUT /artifact-store/repos/{repo}, not here.
export interface ArtifactStorePatch {
  endpoint?: string
  bucket?: string
  region?: string
  cleanup_max_age?: string
  capacity_gb?: number
}
