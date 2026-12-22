import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { beforeEach, describe, expect, it } from "vitest"
import { themeConfig } from "@/theme.config"

const script = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../public/theme-init.js"), "utf8")
const run = () => new Function(script)()
const root = document.documentElement

describe("theme-init.js", () => {
  beforeEach(() => {
    localStorage.clear()
    for (const name of root.getAttributeNames()) if (name.startsWith("data-")) root.removeAttribute(name)
  })

  it("clears the old theme settings once and keeps the mode", () => {
    localStorage.setItem("theme-preset", "glass")
    localStorage.setItem("theme-density", "spacious")
    localStorage.setItem("mode", "light")
    localStorage.setItem("ghr-activity-window", "24h")
    run()
    expect(localStorage.getItem("theme-preset")).toBeNull()
    expect(localStorage.getItem("theme-density")).toBeNull()
    expect(localStorage.getItem("mode")).toBe("light")
    expect(localStorage.getItem("ghr-activity-window")).toBe("24h")
    expect(localStorage.getItem("ghr-theme-v2")).toBe("1")
    expect(root.getAttribute("data-mode")).toBe("light")
  })

  it("clears them only the first time", () => {
    localStorage.setItem("ghr-theme-v2", "1")
    localStorage.setItem("theme-radius", "pill")
    run()
    expect(localStorage.getItem("theme-radius")).toBe("pill")
  })

  function prefersDark(matches: boolean) {
    const original = window.matchMedia
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string) => ({ matches: query.includes("dark") ? matches : false, media: query, addEventListener() {}, removeEventListener() {} }),
    })
    return () => Object.defineProperty(window, "matchMedia", { writable: true, configurable: true, value: original })
  }

  it.each([
    [true, "dark"],
    [false, "light"],
  ])("follows the system when no mode is saved (prefers dark: %s)", (matches, expected) => {
    const restore = prefersDark(matches)
    try {
      run()
      expect(root.getAttribute("data-mode")).toBe(expected)
    } finally {
      restore()
    }
  })

  it.each([
    ["dark", false],
    ["light", true],
  ])("keeps a saved %s mode whatever the system prefers", (saved, systemDark) => {
    const restore = prefersDark(systemDark)
    try {
      localStorage.setItem("mode", saved)
      run()
      expect(root.getAttribute("data-mode")).toBe(saved)
    } finally {
      restore()
    }
  })

  it.each([
    [false, "light"],
    [true, "dark"],
  ])("resolves system from the media query (prefers dark: %s)", (prefersDark, expected) => {
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({ ...original(query), matches: prefersDark })) as typeof window.matchMedia
    try {
      localStorage.setItem("mode", "system")
      run()
      expect(root.getAttribute("data-mode")).toBe(expected)
    } finally {
      window.matchMedia = original
    }
  })

  it("pins the theme axes before React mounts, as theme.config.ts sets them", () => {
    run()
    expect(root.getAttribute("data-style")).toBe(themeConfig.defaults.style)
    expect(root.getAttribute("data-font")).toBe(themeConfig.defaults.font)
    expect(root.getAttribute("data-elevation")).toBe(themeConfig.defaults.elevation)
    expect(root.getAttribute("data-density")).toBe("compact")
    expect(root.getAttribute("data-radius")).toBe("subtle")
    expect(root.getAttribute("data-font-size")).toBe("large")
  })
})
