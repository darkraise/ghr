import { defineFont, defineStyle, defineThemeConfig } from "darkraise-ui/theme-config"

const NO_SHADOW = "0 0 transparent"

// ghr has one look: the forge style below sets the kit's shapes and shadows,
// ghr-theme.css overrides the palette the engine derives, and the only choice
// left to the viewer is the colour mode.
export const themeConfig = defineThemeConfig({
  defaults: {
    style: "forge",
    mode: "system",
    accentColor: "blue",
    surfaceColor: "slate",
    backgroundStyle: "solid",
    font: "mona-sans",
    headingFont: "body",
    fontSize: "large",
    density: "compact",
    radius: "subtle",
    elevation: "standard",
    outerGlow: "none",
    innerGlow: "none",
  },
  switcher: { enabled: false },
  fonts: {
    "mona-sans": defineFont({
      label: "Mona Sans",
      family: '"Mona Sans Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
      role: "sans",
    }),
  },
  styles: {
    // Flat boxes ruled by 1px borders. Only dialogs keep a shadow.
    forge: defineStyle({
      label: "Forge",
      signatures: { fieldFill: "surface", tableHead: "plain" },
      tokens: {
        shared: {
          buttonEdge: NO_SHADOW,
          buttonShadow: NO_SHADOW,
          buttonNeutralEdge: NO_SHADOW,
          buttonNeutralShadow: NO_SHADOW,
          dropdownShadow: NO_SHADOW,
          overlayShadow: NO_SHADOW,
          // The kit's own dialog shadow also lightens the dialog in dark mode.
          modalShadow: "0 16px 40px rgb(0 0 0 / 0.2)",
        },
        dark: { modalShadow: "0 16px 40px rgb(0 0 0 / 0.6)" },
      },
    }),
  },
})
