import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { render } from "@testing-library/react"
import { generateTokens, ThemeProvider } from "darkraise-ui/theme"
import { resolveRegistry } from "darkraise-ui/theme-config"
import { createElement } from "react"
import { describe, expect, it, vi } from "vitest"
import { themeConfig } from "@/theme.config"

const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "ghr-theme.css"), "utf8")

// Every declaration of each rule whose selector list holds the selector, in order.
function block(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!(rule[1] ?? "").split(",").some((s) => s.trim() === selector)) continue
    for (const m of (rule[2] ?? "").matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1] ?? ""] = (m[2] ?? "").trim()
  }
  if (Object.keys(out).length === 0) throw new Error(`ghr-theme.css has no "${selector}" rule`)
  return out
}

// Replaces a token that is only var(--other) with the other token's value.
function resolved(t: Record<string, string>): Record<string, string> {
  const value = (v: string): string => {
    const alias = /^var\((--[\w-]+)\)/.exec(v)?.[1]
    return alias === undefined ? v : value(t[alias] ?? "")
  }
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, value(v)]))
}

function declared(mode: "dark" | "light"): Record<string, string> {
  return { ...block(":root"), ...block(`:root[data-mode="${mode}"]`) }
}

function tokens(mode: "dark" | "light"): Record<string, string> {
  return resolved(declared(mode))
}

const PANEL = ':root[data-mode="light"] .ghr-log-panel'

function rgb(value: string): number[] {
  const [h = 0, s = 0, l = 0] = value.replace("!important", "").trim().split(/\s+/).map((p) => parseFloat(p))
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return [f(0), f(8), f(4)]
}

function luminance(value: string): number {
  const [r = 0, g = 0, b = 0] = rgb(value).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string | undefined, b: string | undefined): number {
  const x = luminance(a ?? "")
  const y = luminance(b ?? "")
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

const PAIRS: [string, string, number][] = [
  ["--foreground", "--background", 4.5],
  ["--foreground", "--card", 4.5],
  ["--muted-foreground", "--background", 4.5],
  ["--muted-foreground", "--card", 4.5],
  ["--muted-foreground", "--muted", 4.5],
  ["--primary", "--background", 4.5],
  ["--primary", "--card", 4.5],
  ["--success", "--background", 4.5],
  ["--success", "--card", 4.5],
  ["--destructive", "--background", 4.5],
  ["--destructive", "--card", 4.5],
  ["--warning", "--background", 4.5],
  ["--warning", "--card", 4.5],
  ["--primary-foreground", "--primary", 4.5],
  ...["success", "destructive", "warning", "info"].flatMap((s): [string, string, number][] => [
    [`--${s}-text`, `--${s}-subtle`, 4.5],
    [`--${s}-edge`, `--${s}-subtle`, 3],
    [`--${s}-solid-foreground`, `--${s}-solid`, 4.5],
    ["--foreground", `--${s}-subtle`, 4.5],
  ]),
  ["--field-edge-color", "--background", 3],
  ["--field-edge-color", "--card", 3],
  ["--primary", "--muted", 3],
]

// Tokens the engine writes that no part of ghr's UI paints: the colour ramps
// behind the kit's own styles, the kit's sidebar, which ghr's shell does not
// use, the signal accent and further chart series.
const UNPAINTED = /^--(neutral-\d+|primary-\d+|sidebar-.+|surface-sidebar|signal-.+|chart-[678])$/
// Already the plain values under a solid background, or black and white.
const NEUTRAL = /^--(sf-hue.*|noise-opacity|content-gradient-overlay|bg-style|surface-tint|.+-wash)$/

describe("ghr palette", () => {
  it.each(["dark", "light"] as const)("overrides every colour the engine writes in %s mode", (mode) => {
    const { accentColor, surfaceColor, backgroundStyle } = themeConfig.defaults
    const engine = generateTokens({
      accentColor,
      surfaceColor,
      backgroundStyle,
      mode,
      frosted: false,
      contrast: "standard",
      darkAccentChroma: "standard",
      tintWithAccent: false,
    })
    const ours = declared(mode)
    const painted = Object.keys(engine).filter((k) => !UNPAINTED.test(k) && !NEUTRAL.test(k))
    expect(painted.length).toBeGreaterThan(40)
    expect(painted.filter((k) => !ours[k]?.endsWith("!important"))).toEqual([])
    expect(engine["--noise-opacity"]).toBe("0")
    expect(engine["--content-gradient-overlay"]).toBe("none")
    expect(engine["--sf-hue"]).toBe("transparent")
  })

  it.each(["dark", "light"] as const)("keeps text and outlines readable in %s mode", (mode) => {
    const t = tokens(mode)
    for (const [fg, bg, min] of PAIRS) expect(contrast(t[fg], t[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(min)
  })

  it("draws no shadow but the dialogs'", () => {
    const { modalShadow, ...rest } = themeConfig.styles.forge.tokens?.shared ?? {}
    expect(modalShadow).toMatch(/^0 16px 40px /)
    expect(new Set(Object.values(rest))).toEqual(new Set(["0 0 transparent"]))
  })
})

const LOG_COLOURS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"].flatMap((c) => [
  `--log-ansi-${c}`,
  `--log-ansi-bright-${c}`,
])

describe("log palette", () => {
  it.each(["dark", "light"] as const)("is dark and readable in %s mode", (mode) => {
    const t = tokens(mode)
    expect(luminance(t["--log-bg"] ?? "")).toBeLessThan(0.02)
    for (const fg of ["--log-fg", "--log-muted", "--log-command", ...LOG_COLOURS]) {
      expect(contrast(t[fg], t["--log-bg"]), `${fg} on --log-bg`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t[fg], t["--log-target-bg"]), `${fg} on --log-target-bg`).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(t["--log-error-fg"], t["--log-error-bg"])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t["--log-warning-fg"], t["--log-warning-bg"])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t["--log-fg"], t["--log-match-bg"])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t["--log-current"], t["--log-bg"])).toBeGreaterThanOrEqual(3)
  })

  it("declares each log colour once, in :root", () => {
    const declared = [...css.matchAll(/(--log-[\w-]+):/g)].map((m) => m[1])
    expect(declared).toHaveLength(new Set(declared).size)
    expect(Object.keys(block(":root")).filter((k) => k.startsWith("--log-"))).toEqual(declared)
  })
})

describe("ghr chrome styles", () => {
  it("paints the log panel dark and marks error and warning lines on their left edge", () => {
    expect(css).toMatch(/\.ghr-log-panel \{\s*background: hsl\(var\(--log-bg\)\);\s*color: hsl\(var\(--log-fg\)\);/)
    expect(css).toMatch(/\.ghr-log-error \{[^}]*box-shadow: inset 2px 0 0 hsl\(var\(--destructive\)\);/)
    expect(css).toMatch(/\.ghr-log-warning \{[^}]*box-shadow: inset 2px 0 0 hsl\(var\(--warning\)\);/)
  })

  it("keeps the light-mode log panel readable with the dark palette", () => {
    const light = tokens("light")
    const panel = resolved({ ...declared("light"), ...block(PANEL) })
    const checks: [string, number][] = [
      ["--foreground", 4.5],
      ["--muted-foreground", 4.5],
      ["--warning", 4.5],
      ["--destructive", 4.5],
      ["--success", 4.5],
      ["--running", 4.5],
      ["--primary", 3],
    ]
    for (const [fg, min] of checks) {
      expect(contrast(panel[fg], light["--log-bg"]), `${fg} on the log`).toBeGreaterThanOrEqual(min)
      expect(contrast(panel[fg], panel["--card"]), `${fg} on a panel card`).toBeGreaterThanOrEqual(min)
    }
  })

  it("recomputes the kit's surface fills inside the log panel", () => {
    // The kit computes these on <html>; without them the panel's cards and
    // fields stay the light-mode white.
    const panel = block(PANEL)
    expect(panel["--surface-card-fill"]).toBe("hsl(var(--card))")
    expect(panel["--surface-card-fill-opaque"]).toBe("hsl(var(--card))")
    expect(panel["--control-surface"]).toBe("var(--card)")
    expect(panel["--field-edge"]).toBe("hsl(var(--field-edge-color))")
  })

  it("pins one radius: 6px on controls and on surfaces", () => {
    expect(block(":root[data-radius]")).toEqual({ "--radius": "6px", "--radius-control": "6px" })
    expect(css).toMatch(/--radius-md: 6px;/)
    expect(css).toMatch(/--radius-xl: 6px;/)
  })

  it("pulses, and leaves reduced motion to the kit's own rule", () => {
    expect(css).toMatch(/\.ghr-pulse \{\s*animation: ghr-pulse 1\.8s ease-out infinite;/)
    const kit = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../node_modules/darkraise-ui/dist/styles.css"), "utf8")
    expect(kit).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{\s*animation-duration: 0\.01ms !important;\s*animation-iteration-count: 1 !important;\s*transition-duration: 0s !important;/)
  })

  it("lets the document scroll", () => {
    expect(css).toMatch(/html,\s*body \{\s*height: auto;\s*overflow: visible;\s*\}/)
  })

  it("draws every Lucide icon at one stroke width", () => {
    expect(css).toMatch(/\.lucide \{\s*stroke-width: 1\.75;/)
  })
})

describe("theme config", () => {
  it("has no definition or default the kit would ignore", () => {
    expect(resolveRegistry(themeConfig).issues).toEqual([])
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    render(createElement(ThemeProvider, { config: themeConfig, children: null }))
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it("pins the look and turns the switcher off", () => {
    expect(themeConfig.switcher.enabled).toBe(false)
    expect(themeConfig.defaults).toMatchObject({
      style: "forge",
      font: "mona-sans",
      density: "compact",
      fontSize: "large",
      radius: "subtle",
      backgroundStyle: "solid",
      outerGlow: "none",
      innerGlow: "none",
      mode: "system",
    })
  })
})
