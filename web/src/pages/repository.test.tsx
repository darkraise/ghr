import { act, screen, waitFor, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import type { Config, RepoConfig } from "@/api/types"
import { json, mockApi, noContent } from "@/test/api"
import { authedRoutes, fixtures } from "@/test/fixtures"
import { renderApp } from "@/test/render"

function routes(over: Record<string, unknown> = {}) {
  return authedRoutes({ "GET /api/history": [], ...over })
}

// The daemon applies a PATCH, so the config read after it reflects the save.
// A null clears the value, and the daemon then leaves the key out; so does an
// empty runner limit.
function applyingRoutes(initial: Config = fixtures.config) {
  let config = initial
  const present = (o: object) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== ""))
  return routes({
    "GET /api/config": () => config,
    "PATCH /api/config": ({ body }: { body: unknown }) => {
      const patch = (body as { repos: Record<string, Record<string, unknown>> }).repos.darkmem
      const apply = (r: RepoConfig) => {
        const limits = patch?.runner_limits ? { runner_limits: present({ ...r.runner_limits, ...(patch.runner_limits as object) }) } : {}
        return present({ ...r, ...patch, ...limits }) as unknown as RepoConfig
      }
      config = { ...config, repos: (config.repos ?? []).map((r) => (r.name === "darkmem" ? apply(r) : r)) }
      return noContent()
    },
  })
}

// The config the daemon serves once darkmem's max has become the given number.
function withMax(max: number): Config {
  return { ...fixtures.config, repos: (fixtures.config.repos ?? []).map((r) => (r.name === "darkmem" ? { ...r, max } : r)) }
}

describe("repository page", () => {
  it("shows the repo's state, settings and the labels its runners get", async () => {
    mockApi(routes())
    renderApp("/repositories/darkmem/settings")
    expect(await screen.findByLabelText("Max")).toHaveValue("2")
    expect(screen.getByLabelText("Warm")).toHaveValue("1")
    expect(screen.getByText("Running 1 of 2 runners, 3 jobs waiting")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Remove gpu" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Remove darkmem-" })).toBeInTheDocument()
    expect(within(screen.getByRole("list", { name: "Runner labels" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "self-hosted",
      "linux",
      "x64",
      "homelabglobal",
      "gpu",
    ])
    expect(screen.getByText("Leave empty for the default: 1 in queue mode, no limit in all mode. 0 means no limit.")).toBeInTheDocument()
    expect(screen.getByRole("region", { name: "Capacity" })).toBeInTheDocument()
  })

  it("saves only the changed field", async () => {
    const { calls } = mockApi(applyingRoutes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "3")
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect((await screen.findAllByText("Repositories saved")).length).toBeGreaterThan(0)
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ repos: { darkmem: { max: 3 } } })
    await waitFor(() => expect(screen.queryByText("1 unsaved change")).toBeNull())
    expect(screen.queryByText(/Daemon did not apply/)).toBeNull()
  })

  it("starts a fresh draft on another repository", async () => {
    mockApi(routes())
    const { user, router } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "2")
    expect(screen.queryByText(/unsaved change/)).toBeNull()
    await router.navigate({ to: "/repositories/$name/$section", params: { name: "darkcloud", section: "settings" } })
    expect(await screen.findByRole("heading", { name: "darkcloud" })).toBeInTheDocument()
    expect(screen.getByLabelText("Max")).toHaveValue("")
    expect(screen.queryByText(/unsaved change/)).toBeNull()
  })

  it("says when the daemon did not apply a field", async () => {
    mockApi(routes({ "PATCH /api/config": () => noContent() }))
    const { user } = renderApp("/repositories/darkmem/settings")
    await user.type(await screen.findByRole("textbox", { name: "Prefixes" }), "test_{Enter}")
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect(
      (await screen.findAllByText("Daemon did not apply darkmem.cleanup_name_prefixes; is it older than this ghr?")).length,
    ).toBeGreaterThan(0)
  })

  it("shows the saved value when the config cannot be read back after a save", async () => {
    let saved = false
    mockApi(
      routes({
        "GET /api/config": () => (saved ? json({ error: "ghr is restarting" }, 503) : fixtures.config),
        "PATCH /api/config": () => {
          saved = true
          return noContent()
        },
      }),
    )
    const { user } = renderApp("/repositories/darkmem/settings")
    await user.type(await screen.findByRole("textbox", { name: "Prefixes" }), "test_{Enter}")
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect((await screen.findAllByText("Saved, but re-reading the config failed: ghr is restarting")).length).toBeGreaterThan(0)
    expect(screen.getByText("test_")).toBeInTheDocument()
    expect(screen.queryByText(/unsaved change/)).toBeNull()
  })

  it("shows a rejected save and keeps the edit", async () => {
    mockApi(
      routes({
        "PATCH /api/config": () =>
          json({ error: "darkmem: needs at least one label in labels or repo labels; a; b; c" }, 400),
      }),
    )
    const { user } = renderApp("/repositories/darkmem/settings")
    await user.click(await screen.findByRole("button", { name: "Remove gpu" }))
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect(await screen.findByText("Save rejected")).toBeInTheDocument()
    expect(screen.getByText("darkmem: needs at least one label in labels or repo labels")).toBeInTheDocument()
    expect(screen.getByText("and 1 more")).toBeInTheDocument()
    expect((await screen.findAllByText("Repositories not saved")).length).toBeGreaterThan(0)
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument()
  })

  it("blocks a save while warm exceeds max", async () => {
    const { calls } = mockApi(routes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const warm = await screen.findByLabelText("Warm")
    await user.clear(warm)
    await user.type(warm, "3")
    expect(screen.getByText("Warm must be <= max")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect((await screen.findAllByText("Fix the highlighted settings first")).length).toBeGreaterThan(0)
    expect(calls.some((c) => c.method === "PATCH")).toBe(false)
  })

  it("sends null for an emptied box, so the value is inherited again", async () => {
    const { calls } = mockApi(applyingRoutes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    expect(max).toHaveValue("")
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument()
    expect(screen.queryByText("Enter a number from 0 to 99")).toBeNull()
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ repos: { darkmem: { max: null } } }))
    await waitFor(() => expect(screen.queryByText("1 unsaved change")).toBeNull())
    // Toasts of earlier tests stay on screen, so this names the field.
    expect(screen.queryAllByText(/Daemon did not apply darkmem\.max/)).toHaveLength(0)
    expect(screen.getByLabelText("Max")).toHaveValue("")
  })

  it("Down in an empty Warm gives 0, not 98", async () => {
    const repos = fixtures.config.repos?.map((r) => ({ ...r, warm: undefined }))
    mockApi(routes({ "GET /api/config": { ...fixtures.config, repos } }))
    const { user } = renderApp("/repositories/darkmem/settings")
    const warm = await screen.findByLabelText("Warm")
    expect(warm).toHaveValue("")
    await user.click(warm)
    await user.keyboard("{ArrowDown}")
    expect(warm).toHaveValue("0")
  })

  it.each([
    ["queue", "2"],
    ["all", "1"],
  ])("Up in an empty Max steps from the %s mode default", async (mode, shown) => {
    const repos = fixtures.config.repos?.map((r) => ({ ...r, max: undefined }))
    mockApi(routes({ "GET /api/config": { ...fixtures.config, mode, repos } }))
    const { user } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    expect(max).toHaveValue("")
    await user.click(max)
    await user.keyboard("{ArrowUp}")
    expect(max).toHaveValue(shown)
  })

  it("stops checking warm against max once max is emptied", async () => {
    const { calls } = mockApi(applyingRoutes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const warm = await screen.findByLabelText("Warm")
    await user.clear(warm)
    await user.type(warm, "3")
    expect(screen.getByText("Warm must be <= max")).toBeInTheDocument()
    await user.clear(screen.getByLabelText("Max"))
    expect(screen.queryByText("Warm must be <= max")).toBeNull()
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ repos: { darkmem: { max: null, warm: 3 } } }))
  })

  it("forgets an edit typed back to the loaded value, so a later change at the daemon shows", async () => {
    let config: Config = fixtures.config
    mockApi(routes({ "GET /api/config": () => config }))
    const { user, queryClient } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "3")
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument()
    await user.clear(max)
    await user.type(max, "2")
    await user.tab()
    expect(screen.queryByText(/unsaved change/)).toBeNull()
    config = withMax(5)
    await queryClient.refetchQueries({ queryKey: ["config"] })
    await waitFor(() => expect(screen.getByLabelText("Max")).toHaveValue("5"))
    expect(screen.queryByText(/unsaved change/)).toBeNull()
  })

  it("forgets an edit once the daemon holds the same value", async () => {
    let config: Config = fixtures.config
    mockApi(routes({ "GET /api/config": () => config }))
    const { user, queryClient } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "3")
    await user.tab()
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument()
    config = withMax(3)
    await queryClient.refetchQueries({ queryKey: ["config"] })
    await waitFor(() => expect(screen.queryByText(/unsaved change/)).toBeNull())
    config = withMax(4)
    await queryClient.refetchQueries({ queryKey: ["config"] })
    await waitFor(() => expect(screen.getByLabelText("Max")).toHaveValue("4"))
    expect(screen.queryByText(/unsaved change/)).toBeNull()
  })

  it("keeps an edit typed back to the old value while its save is in flight", async () => {
    let config: Config = fixtures.config
    let answer: () => void = () => undefined
    const { calls } = mockApi(
      routes({
        "GET /api/config": () => config,
        "PATCH /api/config": () =>
          new Promise<Response>((resolve) => {
            answer = () => {
              config = withMax(3)
              resolve(noContent())
            }
          }),
      }),
    )
    const { user } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "3")
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true))
    await user.clear(max)
    await user.type(max, "2")
    answer()
    expect(await screen.findByText("1 unsaved change")).toBeInTheDocument()
    expect(screen.getByLabelText("Max")).toHaveValue("2")
  })

  it("finds a duplicate label ignoring case, and a duplicate prefix only when it is the same text", async () => {
    mockApi(routes())
    const { user } = renderApp("/repositories/darkmem/settings")
    await user.type(await screen.findByRole("textbox", { name: "Repo labels" }), "GPU{Enter}")
    expect(screen.getByText("Already listed as gpu")).toBeInTheDocument()
    await user.type(screen.getByRole("textbox", { name: "Prefixes" }), "DARKMEM-{Enter}")
    expect(screen.getByRole("button", { name: "Remove DARKMEM-" })).toBeInTheDocument()
    await user.type(screen.getByRole("textbox", { name: "Prefixes" }), "darkmem-{Enter}")
    expect(screen.getByText("Already listed as darkmem-")).toBeInTheDocument()
  })

  it("disables the form while the daemon is unreachable", async () => {
    mockApi(routes({ "GET /api/status": () => json({ error: "connection refused" }, 502) }))
    renderApp("/repositories/darkmem/settings")
    await waitFor(() => expect(screen.getByLabelText("Max")).toBeDisabled())
    expect(screen.getByRole("textbox", { name: "Prefixes" })).toBeDisabled()
    expect(screen.getByLabelText("CPU quota")).toBeDisabled()
    expect(screen.getByLabelText("Memory max")).toBeDisabled()
  })

  it("discards the edits", async () => {
    mockApi(routes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "5")
    await user.click(screen.getByRole("button", { name: "Discard" }))
    expect(screen.getByLabelText("Max")).toHaveValue("2")
    expect(screen.queryByText("1 unsaved change")).toBeNull()
  })

  it("asks before leaving with unsaved edits", async () => {
    mockApi(routes())
    const { user, router } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "5")
    await user.click(screen.getByRole("link", { name: /^Runners/ }))
    expect(await screen.findByText("You have 1 unsaved change on the Repositories page.")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/repositories/darkmem/settings")
  })

  it("locks the form while the repo is being removed", async () => {
    const repos = fixtures.status.repos.map((r) => (r.name === "darkmem" ? { ...r, removing: true } : r))
    mockApi(routes({ "GET /api/status": { ...fixtures.status, repos } }))
    renderApp("/repositories/darkmem/settings")
    expect(await screen.findByLabelText("Max")).toBeDisabled()
    expect(screen.getByRole("textbox", { name: "Repo labels" })).toBeDisabled()
    expect(screen.getByLabelText("CPU quota")).toBeDisabled()
    expect(screen.getByLabelText("Memory max")).toBeDisabled()
    expect(screen.getByText("Being removed. Running jobs finish first, and settings are read-only.")).toBeInTheDocument()
  })

  it("shows a failed config read with a retry instead of loading forever", async () => {
    mockApi(routes({ "GET /api/config": () => json({ error: "config unreadable" }, 500) }))
    renderApp("/repositories/darkmem")
    expect(await screen.findByRole("alert")).toHaveTextContent("config unreadable")
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument()
    expect(screen.queryByText("Loading")).toBeNull()
  })

  it("says when the repo is not configured", async () => {
    mockApi(routes())
    renderApp("/repositories/nope")
    expect(await screen.findByText("Repository not found. It may have been removed.")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Go to Repositories" })).toHaveAttribute("href", "/repositories")
  })

  it("moves to the configured spelling of a name written in another case", async () => {
    mockApi(routes())
    const { router } = renderApp("/repositories/DarkMem/settings")
    await waitFor(() => expect(router.state.location.pathname).toBe("/repositories/darkmem/settings"))
    expect(await screen.findByLabelText("Max")).toHaveValue("2")
  })

  it("is reached from the Repositories page", async () => {
    mockApi(routes())
    const { user, router } = renderApp("/repositories")
    await user.click(await screen.findByRole("link", { name: "darkmem" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/repositories/darkmem"))
  })

  it("pauses from the header and links to the repository's history", async () => {
    const { calls } = mockApi(routes({ "POST /api/repos/darkmem/pause": () => noContent() }))
    const { user } = renderApp("/repositories/darkmem")
    expect(await screen.findByRole("link", { name: "View history" })).toHaveAttribute("href", "/history?repo=darkmem")
    await user.click(screen.getByRole("button", { name: "Pause" }))
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/api/repos/darkmem/pause")).toBe(true))
  })

  it("offers to cancel a removal from the header, and keeps Remove locked", async () => {
    const repos = fixtures.status.repos.map((r) => (r.name === "darkmem" ? { ...r, removing: true } : r))
    const { calls } = mockApi(
      routes({ "GET /api/status": { ...fixtures.status, repos }, "POST /api/repos/darkmem/resume": () => noContent() }),
    )
    const { user } = renderApp("/repositories/darkmem")
    await user.click(await screen.findByRole("button", { name: "Cancel removal" }))
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/api/repos/darkmem/resume")).toBe(true))
    await user.click(screen.getByRole("button", { name: "More actions for darkmem" }))
    expect(await screen.findByRole("menuitem", { name: "Remove" })).toHaveAttribute("aria-disabled", "true")
  })

  it("removes from the More actions menu after confirmation", async () => {
    const { calls } = mockApi(routes({ "DELETE /api/repos/darkmem": () => noContent() }))
    const { user } = renderApp("/repositories/darkmem")
    await user.click(await screen.findByRole("button", { name: "More actions for darkmem" }))
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }))
    const ask = within(await screen.findByRole("alertdialog"))
    expect(ask.getByText("Remove darkmem?")).toBeInTheDocument()
    await user.click(ask.getByRole("button", { name: "Remove" }))
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/repos/darkmem")).toBe(true))
  })

  it("disables pause and remove until the repository's status exists, but not its history", async () => {
    const repos = fixtures.status.repos.filter((r) => r.name !== "darkmem")
    mockApi(routes({ "GET /api/status": { ...fixtures.status, repos } }))
    const { user } = renderApp("/repositories/darkmem")
    expect(await screen.findByRole("button", { name: "Pause" })).toBeDisabled()
    expect(screen.getByRole("link", { name: "View history" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "More actions for darkmem" }))
    expect(await screen.findByRole("menuitem", { name: "Remove" })).toHaveAttribute("aria-disabled", "true")
  })

  it("marks a changed field", async () => {
    mockApi(routes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "3")
    expect(screen.getByText("Changed")).toHaveClass("text-warning")
  })

  it("opens on the overview and keeps the form on its own section", async () => {
    mockApi(routes())
    renderApp("/repositories/darkmem")
    const nav = await screen.findByRole("navigation", { name: "Repository" })
    expect(within(nav).getAllByRole("link").map((a) => a.textContent)).toEqual([
      "Overview",
      "Capacity and labels",
      "Workflow labels",
      "GitHub registrations",
    ])
    expect(within(nav).getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page")
    const chart = await screen.findByRole("group", { name: "Jobs per bucket for the last 24 hours" })
    expect(screen.getByRole("region", { name: "Last 24 hours" })).toContainElement(chart)
    expect(screen.queryByLabelText("Max")).not.toBeInTheDocument()
  })

  it.each([
    ["settings", "Capacity and labels"],
    ["labels", "Workflow labels"],
    ["registrations", "GitHub registrations"],
  ])("shows the %s section at its own address", async (section, link) => {
    mockApi(routes())
    renderApp(`/repositories/darkmem/${section}`)
    const nav = await screen.findByRole("navigation", { name: "Repository" })
    expect(within(nav).getByRole("link", { name: link })).toHaveAttribute("aria-current", "page")
    expect(within(nav).getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-current")
    expect(screen.queryByRole("group", { name: "Jobs per bucket for the last 24 hours" })).not.toBeInTheDocument()
  })

  it("shows the capacity form on the settings section only", async () => {
    mockApi(routes())
    renderApp("/repositories/darkmem/settings")
    expect(await screen.findByLabelText("Max")).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Capacity" })).toBeInTheDocument()
  })

  it("says so when the section does not exist", async () => {
    mockApi(routes())
    renderApp("/repositories/darkmem/nope")
    expect(await screen.findByText("This repository has no such section.")).toBeInTheDocument()
  })

  it("keeps an unsaved change, with no guard, when another section is opened from the list", async () => {
    mockApi(routes())
    const { user, router } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "3")
    const nav = within(screen.getByRole("navigation", { name: "Repository" }))
    await user.click(nav.getByRole("link", { name: "Overview" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/repositories/darkmem"))
    expect(screen.queryByText("Unsaved changes")).toBeNull()
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument()
    await user.click(nav.getByRole("link", { name: "Capacity and labels" }))
    expect(await screen.findByLabelText("Max")).toHaveValue("3")
  })

  it.each(["/repositories", "/repositories/darkmem-2/settings"])("guards an unsaved change when the repository is left for %s", async (to) => {
    mockApi(routes())
    const { user, router } = renderApp("/repositories/darkmem/settings")
    const max = await screen.findByLabelText("Max")
    await user.clear(max)
    await user.type(max, "3")
    act(() => router.history.push(to))
    expect(await screen.findByText("Unsaved changes")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/repositories/darkmem/settings")
  })

  it.each([
    ["Running", {}, "bg-running/15", "text-running"],
    ["Paused", { paused: true }, "bg-muted-foreground/15", "text-muted-foreground"],
    ["Error", { error: "runner image missing" }, "bg-destructive/15", "text-destructive"],
  ])("shows the repository's state as a pill before the header actions (%s)", async (word, over, fill, text) => {
    const repos = fixtures.status.repos.map((r) => (r.name === "darkmem" ? { ...r, ...over } : r))
    mockApi(routes({ "GET /api/status": { ...fixtures.status, repos } }))
    renderApp("/repositories/darkmem")
    // The header first renders without the pill until status loads, so find the word, not a node captured early.
    const label = await waitFor(() => within(screen.getByRole("link", { name: "View history" }).closest("div") as HTMLElement).getByText(word))
    const actions = label.closest("div") as HTMLElement
    expect(actions.firstElementChild).toContainElement(label)
    expect(label.parentElement).toHaveClass("rounded-full", fill)
    expect(label.parentElement?.querySelector("svg")).toHaveClass(text)
  })
})

// The config the daemon serves once darkmem has the given runner limits.
function withLimits(runner_limits: RepoConfig["runner_limits"]): Config {
  return { ...fixtures.config, repos: (fixtures.config.repos ?? []).map((r) => (r.name === "darkmem" ? { ...r, runner_limits } : r)) }
}

describe("repository runner limits", () => {
  it("shows the global limit an empty field falls back to", async () => {
    mockApi(routes())
    renderApp("/repositories/darkmem/settings")
    const cpu = await screen.findByLabelText("CPU quota")
    expect(cpu).toHaveValue("")
    expect(cpu).toHaveAttribute("placeholder", "200")
    expect(screen.getByLabelText("Memory max")).toHaveAttribute("placeholder", "6144")
    expect(screen.getByText("Per runner. Leave empty to use the global 200%.")).toBeInTheDocument()
    expect(screen.getByText("Per runner. Leave empty to use the global 6144 MB.")).toBeInTheDocument()
  })

  it("saves overrides under runner_limits, and an emptied box clears one", async () => {
    const { calls } = mockApi(applyingRoutes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const cpu = await screen.findByLabelText("CPU quota")
    await user.type(cpu, "400")
    await user.type(screen.getByLabelText("Memory max"), "12288")
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ repos: { darkmem: { runner_limits: { cpu_quota: "400%", memory_max: "12288M" } } } }),
    )
    await waitFor(() => expect(screen.queryByText(/unsaved change/)).toBeNull())
    expect(screen.getByLabelText("CPU quota")).toHaveValue("400")
    await user.clear(screen.getByLabelText("CPU quota"))
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")[1]?.body).toEqual({ repos: { darkmem: { runner_limits: { cpu_quota: "" } } } }))
    await waitFor(() => expect(screen.queryByText(/unsaved change/)).toBeNull())
    expect(screen.queryAllByText(/Daemon did not apply darkmem\./)).toHaveLength(0)
    expect(screen.getByLabelText("CPU quota")).toHaveValue("")
    expect(screen.getByLabelText("CPU quota")).toHaveAttribute("placeholder", "200")
    expect(screen.getByLabelText("Memory max")).toHaveValue("12288")
  })

  it("steps an empty field from the global limit", async () => {
    mockApi(routes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const cpu = await screen.findByLabelText("CPU quota")
    await user.click(cpu)
    await user.keyboard("{ArrowUp}")
    expect(cpu).toHaveValue("201")
  })

  it("blocks a save while a limit is below 1", async () => {
    const { calls } = mockApi(routes())
    const { user } = renderApp("/repositories/darkmem/settings")
    await user.type(await screen.findByLabelText("CPU quota"), "0")
    expect(screen.getByText("Enter a whole number of 1 or more")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect((await screen.findAllByText("Fix the highlighted settings first")).length).toBeGreaterThan(0)
    expect(calls.some((c) => c.method === "PATCH")).toBe(false)
  })

  it("shows an override the field cannot show as a number as its text", async () => {
    mockApi(routes({ "GET /api/config": withLimits({ memory_max: "infinity" }) }))
    renderApp("/repositories/darkmem/settings")
    const memory = await screen.findByLabelText("Memory max")
    expect(memory).toHaveValue("")
    expect(memory).toHaveAttribute("placeholder", "infinity")
  })
})

describe("repository workflow runs", () => {
  const runs = () => within(screen.getByRole("region", { name: "Workflow runs" }))

  it("lists the repository's own runs on the overview, in progress first", async () => {
    mockApi(routes())
    renderApp("/repositories/darkmem")
    expect(await screen.findByRole("link", { name: /^Fix the cache key/ })).toBeInTheDocument()
    const box = runs()
    const heads = box.getAllByRole("rowheader").map((h) => h.textContent)
    expect(heads[0]).toBe("In progress")
    expect(box.getByRole("link", { name: /^Bump the runner/ })).toBeInTheDocument()
    expect(box.queryByRole("link", { name: /^deploy/ })).not.toBeInTheDocument()
    expect(box.queryByRole("link", { name: /^Publish the guide/ })).not.toBeInTheDocument()
    expect(box.getByRole("link", { name: "All runs in Actions" })).toHaveAttribute("href", "/actions?repo=darkmem")
  })

  it("says when nothing of the repository is running", async () => {
    mockApi(routes())
    renderApp("/repositories/darkcloud")
    expect(await screen.findByRole("link", { name: /^deploy/ })).toBeInTheDocument()
    expect(runs().getByText("Nothing is running or queued.")).toBeInTheDocument()
  })

  it("shows the newest 10 finished runs", async () => {
    const [, done] = fixtures.actions.runs
    if (!done) throw new Error("fixture has too few runs")
    const many = Array.from({ length: 12 }, (_, i) => ({
      ...done,
      repo: "darkmem",
      status: "completed",
      conclusion: "success",
      id: 500 + i,
      title: `Run ${i}`,
      started_at: `2026-10-03T13:${String(10 + i).padStart(2, "0")}:00Z`,
      updated_at: `2026-10-03T13:${String(11 + i).padStart(2, "0")}:00Z`,
    }))
    mockApi(routes({ "GET /api/actions": { ...fixtures.actions, runs: many.reverse() } }))
    renderApp("/repositories/darkmem")
    expect(await screen.findByRole("link", { name: /^Run 11/ })).toBeInTheDocument()
    expect(runs().getAllByRole("link", { name: /^Run \d+/ })).toHaveLength(10)
    expect(runs().queryByRole("link", { name: /^Run 1,/ })).not.toBeInTheDocument()
  })

  it("reports a failed read with a retry", async () => {
    mockApi(routes({ "GET /api/actions": () => json({ error: "bad gateway" }, 502) }))
    renderApp("/repositories/darkmem")
    expect(await screen.findByText("bad gateway")).toBeInTheDocument()
    expect(runs().getByRole("button", { name: "Try again" })).toBeInTheDocument()
  })

  it("says when GitHub could not be read for the repository", async () => {
    const repos = fixtures.actions.repos.map((r) => (r.repo === "darkmem" ? { ...r, error: "GitHub rate limit; API calls are paused" } : r))
    mockApi(routes({ "GET /api/actions": { ...fixtures.actions, repos } }))
    renderApp("/repositories/darkmem")
    expect(await screen.findByText(/^darkmem: GitHub rate limit; API calls are paused/)).toBeInTheDocument()
  })
})

const PUBLIC_HELP = "Jobs started from a fork, such as a fork's pull request, are refused. A workflow that runs untrusted code on another event, such as an issue comment or a merge queue, still runs it on this host."

const publicConfig: Config = {
  ...fixtures.config,
  repos: (fixtures.config.repos ?? []).map((r) => (r.name === "darkmem" ? { ...r, allow_public: true } : r)),
}

describe("Serve when public", () => {
  it("asks before serving a public repository and sends the whole save once confirmed", async () => {
    const { calls } = mockApi(applyingRoutes())
    const { user } = renderApp("/repositories/darkmem/settings")
    const toggle = await screen.findByRole("switch", { name: "Serve when public" })
    expect(toggle).not.toBeChecked()
    expect(screen.getByText(PUBLIC_HELP)).toBeInTheDocument()
    expect(screen.queryByText(/GitHub reports this repository public/)).toBeNull()
    const max = screen.getByLabelText("Max")
    await user.clear(max)
    await user.type(max, "3")
    await user.click(toggle)
    expect(screen.getByText("2 unsaved changes")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    const ask = await screen.findByRole("alertdialog", { name: "Serve darkmem while it is public?" })
    expect(within(ask).getByText(PUBLIC_HELP)).toBeInTheDocument()
    expect(calls.some((c) => c.method === "PATCH")).toBe(false)
    await user.click(within(ask).getByRole("button", { name: "Serve when public" }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([{ repos: { darkmem: { max: 3, allow_public: true } } }]),
    )
    await waitFor(() => expect(screen.queryByText(/unsaved change/)).toBeNull())
    expect(screen.getByRole("switch", { name: "Serve when public" })).toBeChecked()
    expect(screen.queryAllByText(/Daemon did not apply darkmem\.allow_public/)).toHaveLength(0)
  })

  it("sends nothing when the question is cancelled, and keeps the draft", async () => {
    const { calls } = mockApi(applyingRoutes())
    const { user } = renderApp("/repositories/darkmem/settings")
    await user.click(await screen.findByRole("switch", { name: "Serve when public" }))
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    const ask = await screen.findByRole("alertdialog", { name: "Serve darkmem while it is public?" })
    await user.click(within(ask).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect(calls.some((c) => c.method === "PATCH")).toBe(false)
    expect(screen.getByText("1 unsaved change")).toBeInTheDocument()
    expect(screen.getByRole("switch", { name: "Serve when public" })).toBeChecked()
  })

  it("asks the same question when the guard saves on leaving", async () => {
    const { calls } = mockApi(applyingRoutes())
    const { user, router } = renderApp("/repositories/darkmem/settings")
    await user.click(await screen.findByRole("switch", { name: "Serve when public" }))
    await user.click(screen.getByRole("link", { name: /^Runners/ }))
    const guard = await screen.findByRole("alertdialog", { name: "Unsaved changes" })
    await user.click(within(guard).getByRole("button", { name: "Save" }))
    const ask = await screen.findByRole("alertdialog", { name: "Serve darkmem while it is public?" })
    expect(calls.some((c) => c.method === "PATCH")).toBe(false)
    await user.click(within(ask).getByRole("button", { name: "Serve when public" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/runners"))
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([{ repos: { darkmem: { allow_public: true } } }])
  })

  it("saves it off without asking", async () => {
    const { calls } = mockApi(applyingRoutes(publicConfig))
    const { user } = renderApp("/repositories/darkmem/settings")
    const toggle = await screen.findByRole("switch", { name: "Serve when public" })
    expect(toggle).toBeChecked()
    await user.click(toggle)
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ repos: { darkmem: { allow_public: false } } }))
    expect(screen.queryByRole("alertdialog")).toBeNull()
    await waitFor(() => expect(screen.queryByText(/unsaved change/)).toBeNull())
    expect(screen.queryAllByText(/Daemon did not apply darkmem\.allow_public/)).toHaveLength(0)
  })

  it("notes when GitHub reports the repository public, and what turning it off does", async () => {
    const repos = fixtures.status.repos.map((r) => (r.name === "darkmem" ? { ...r, public: true } : r))
    mockApi(routes({ "GET /api/config": publicConfig, "GET /api/status": { ...fixtures.status, repos } }))
    const { user } = renderApp("/repositories/darkmem/settings")
    expect(await screen.findByText("GitHub reports this repository public.")).toBeInTheDocument()
    await user.click(screen.getByRole("switch", { name: "Serve when public" }))
    expect(screen.getByText("GitHub reports this repository public. Idle runners stop; running jobs finish.")).toBeInTheDocument()
    expect(within(screen.getByRole("region", { name: "Visibility" })).getByText("Changed")).toBeInTheDocument()
  })
})
