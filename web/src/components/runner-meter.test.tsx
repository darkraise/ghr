import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { RunnerMeter } from "./runner-meter"

describe("RunnerMeter", () => {
  it("fills a cell per busy runner in the series colour", () => {
    const { container } = render(<RunnerMeter active={2} max={3} />)
    const cells = [...container.querySelectorAll("[data-slot=runner]")]
    expect(cells.map((c) => c.classList.contains("bg-series"))).toEqual([true, true, false])
  })

  it("draws one bar in the series colour past 16 runners", () => {
    const { container } = render(<RunnerMeter active={5} max={20} />)
    const bar = container.querySelector("[data-slot=runner-track]")?.firstElementChild
    expect(bar).toHaveClass("bg-series")
    expect(bar).toHaveStyle({ width: "25%" })
  })
})
