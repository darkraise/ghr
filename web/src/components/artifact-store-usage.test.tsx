import { screen, within } from "@testing-library/react"
import type { ReactNode } from "react"
import { describe, expect, it } from "vitest"
import { keys } from "@/api/hooks"
import { mockApi } from "@/test/api"
import { fixtures } from "@/test/fixtures"
import { renderRoutes } from "@/test/routes"
import { SETUP_GUIDE } from "./artifact-store-setup"
import { ArtifactStoreEmpty, ArtifactStoreUsage } from "./artifact-store-usage"

function draw(ui: () => ReactNode) {
  mockApi({})
  const view = renderRoutes({ "/": ui, "/settings/$section": () => <p>settings</p> }, "/")
  // useNow reads the daemon's clock from the status, here 2026-10-03 14:05.
  view.queryClient.setQueryData(keys.status, fixtures.status)
  return view
}

describe("ArtifactStoreUsage", () => {
  it("shows use against the capacity, the count, the repositories on and the bucket", async () => {
    draw(() => <ArtifactStoreUsage store={fixtures.artifactStore} />)
    const card = await screen.findByRole("region", { name: "RustFS storage" })
    const used = within(card).getByRole("region", { name: "Used" })
    expect(within(used).getByText("423.8 MB")).toBeInTheDocument()
    expect(within(used).getByText("of 50.0 GB")).toBeInTheDocument()
    expect(within(within(card).getByRole("region", { name: "Artifacts" })).getByText("5")).toBeInTheDocument()
    const on = within(card).getByRole("region", { name: "Repositories on" })
    expect(within(on).getByText("2")).toBeInTheDocument()
    expect(within(on).getByText("of 3 private")).toBeInTheDocument()
    expect(within(within(card).getByRole("region", { name: "Bucket" })).getByText("s3.example.sg / gha-artifacts")).toBeInTheDocument()
    expect(within(card).getByRole("img", { name: "423.8 MB of 50.0 GB used" })).toBeInTheDocument()
    expect(within(card).getByText("Listed 14:00")).toBeInTheDocument()
    expect(within(card).getByText("Capacity is the size you set in Settings; ghr does not read the VPS disk.")).toBeInTheDocument()
  })

  it.each([
    [0.5, "bg-series"],
    [0.7, "bg-warning"],
    [0.9, "bg-destructive"],
  ])("tints the bar at a share of %d", async (share, tint) => {
    draw(() => <ArtifactStoreUsage store={{ ...fixtures.artifactStore, capacity_bytes: 1000, used_bytes: share * 1000 }} />)
    const card = await screen.findByRole("region", { name: "RustFS storage" })
    expect(within(card).getByRole("img").firstElementChild).toHaveClass(tint)
  })

  it("shows the total alone without a capacity", async () => {
    draw(() => <ArtifactStoreUsage store={{ ...fixtures.artifactStore, capacity_bytes: undefined }} />)
    const card = await screen.findByRole("region", { name: "RustFS storage" })
    expect(within(card).queryByRole("img")).toBeNull()
    expect(within(within(card).getByRole("region", { name: "Used" })).queryByText(/^of /)).toBeNull()
    expect(within(card).getByText("Set a capacity in Settings to see use against it; ghr does not read the VPS disk.")).toBeInTheDocument()
  })

  it("counts only the repositories whose state is on", async () => {
    const repos = fixtures.artifactStore.repos.map((r) => (r.name === "old-docs" ? { ...r, enabled: true } : r))
    draw(() => <ArtifactStoreUsage store={{ ...fixtures.artifactStore, repos }} />)
    const card = await screen.findByRole("region", { name: "RustFS storage" })
    expect(within(within(card).getByRole("region", { name: "Repositories on" })).getByText("2")).toBeInTheDocument()
  })
})

describe("ArtifactStoreEmpty", () => {
  it("explains the feature and the 7-day default, and leads to setup", async () => {
    draw(() => <ArtifactStoreEmpty />)
    const box = await screen.findByRole("region", { name: "Keep artifacts on your own S3 storage" })
    expect(box).toHaveTextContent("GitHub keeps them 90 days by default, so check workflows that read old artifacts.")
    expect(box).toHaveTextContent("Jobs on other runners, GitHub-hosted ones included, keep storing on GitHub.")
    expect(box).toHaveTextContent("ghr hands the store settings to the runners it starts for them.")
    expect(box).not.toHaveTextContent(/variable and secret/)
    expect(within(box).getAllByRole("listitem")).toHaveLength(3)
    expect(within(box).getByRole("link", { name: "Set up" })).toHaveAttribute("href", "/settings/self-hosted-storage")
    expect(within(box).getByRole("link", { name: "Read the setup guide" })).toHaveAttribute("href", SETUP_GUIDE)
  })
})
