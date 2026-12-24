const path = require("path")
const motion = require("./motion.tokens")

// colour token -> oklch(var(--rf-<name>)), with Tailwind opacity modifiers.
// A few tokens carry their own alpha in --rf-<name>-a (dark hairlines, muted
// text, the overlay); it is multiplied in so modifiers and utilities both work.
const WITH_ALPHA = new Set(["hairline", "fg-muted", "fg-faint", "overlay"])
const tok =
  (name) =>
  ({ opacityValue }) => {
    const a = opacityValue === undefined ? "1" : opacityValue
    return WITH_ALPHA.has(name)
      ? `oklch(var(--rf-${name}) / calc(var(--rf-${name}-a) * ${a}))`
      : opacityValue === undefined
      ? `oklch(var(--rf-${name}))`
      : `oklch(var(--rf-${name}) / ${opacityValue})`
  }

module.exports = {
  presets: [require("@medusajs/ui-preset")],
  // Light first (owner, 2026-12-02): any dark variant applies only under the explicit choice.
  darkMode: ["selector", '[data-theme="dark"]'],
  content: [
    "./src/app/**/*.{js,ts,jsx,tsx}",
    "./src/pages/**/*.{js,ts,jsx,tsx}",
    "./src/components/**/*.{js,ts,jsx,tsx}",
    "./src/modules/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      transitionDuration: Object.fromEntries(
        Object.keys(motion.duration).map((k) => [k, `var(--rf-dur-${k})`])
      ),
      transitionTimingFunction: Object.fromEntries(
        Object.keys(motion.easing).map((k) => [k, `var(--rf-ease-${k})`])
      ),
      transitionProperty: {
        width: "width margin",
        height: "height",
        bg: "background-color",
        display: "display opacity",
        visibility: "visibility",
        padding: "padding-top padding-right padding-bottom padding-left",
      },
      colors: {
        // ---- Rapid Fire colour tokens. Values live in globals.css as oklch
        // channel triplets, one set per mode (light default, dark). ----
        canvas: tok("canvas"),
        card: { DEFAULT: tok("card"), well: tok("card-well") },
        band: { DEFAULT: tok("band"), chip: tok("band-chip") },
        magenta: { deep: tok("magenta-deep") },
        "price-pink": tok("price-pink"),
        sidebar: tok("sidebar"),
        "dark-table": tok("dark-table"),
        chip: tok("chip"),
        deal: tok("deal"),
        finder: tok("finder"),
        panel: {
          DEFAULT: tok("panel"),
          raised: tok("panel-raised"),
          sunken: tok("panel-sunken"),
        },
        hairline: {
          DEFAULT: tok("hairline"),
          strong: tok("hairline-strong"),
        },
        fg: {
          DEFAULT: tok("fg"),
          muted: tok("fg-muted"),
          faint: tok("fg-faint"),
        },
        // Brand magenta: focus rings, active tab rule, link hover.
        brand: { DEFAULT: tok("brand"), accent: tok("accent") },
        // Action fill (price/add buttons): the brand hue, deep enough for
        // white text at 4.5:1 or better.
        action: {
          DEFAULT: tok("action"),
          hover: tok("action-hover"),
          pressed: tok("action-pressed"),
          fg: tok("action-fg"),
          text: tok("action-text"),
        },
        // strain-type label colours (text only)
        indica: tok("indica"),
        sativa: tok("sativa"),
        hybrid: tok("hybrid"),
        cbd: tok("cbd"),
        danger: tok("danger"),
        // badge fills (tile and product badges); text is badge-fg
        badge: {
          featured: tok("badge-featured"),
          limited: tok("badge-limited"),
          rare: tok("badge-rare"),
          deal: tok("badge-deal"),
          flavors: tok("badge-flavors"),
          alum: tok("badge-alum"),
          fg: tok("badge-fg"),
        },
        strip: { DEFAULT: tok("strip-bg"), fg: tok("strip-fg") },
        overlay: tok("overlay"),
        // Starter markup uses these scales (skeletons, transfer pages); map
        // them onto the tokens so they follow the mode.
        gray: {
          50: tok("panel-raised"),
          100: tok("panel-raised"),
          200: tok("hairline"),
          300: tok("hairline-strong"),
          400: tok("fg-faint"),
          500: tok("fg-faint"),
          600: tok("fg-muted"),
          700: tok("fg-muted"),
          800: tok("fg"),
          900: tok("fg"),
        },
        zinc: {
          200: tok("hairline"),
          600: tok("fg-muted"),
          900: tok("fg"),
        },
        neutral: {
          50: tok("panel-raised"),
        },
      },
      borderRadius: {
        none: "0rem",
        soft: "0.125rem",
        base: "4px",
        rounded: "8px",
        large: "12px",
        circle: "9999px",
        btn: "var(--rf-radius-btn)",
        tile: "var(--rf-radius-tile)",
        chip: "var(--rf-radius-pill)",
        panel: "var(--rf-radius-tile)",
        "panel-lg": "var(--rf-radius-modal)",
        modal: "var(--rf-radius-modal)",
      },
      width: {
        tile: "var(--rf-tile-w)",
        sidebar: "var(--rf-sidebar-w)",
        drawer: "var(--rf-drawer-w)",
        "rail-fade": "var(--rf-rail-fade-w)",
        "rail-arrow": "var(--rf-rail-arrow)",
      },
      minWidth: {
        tile: "var(--rf-tile-w)",
      },
      // Bars and controls are min-height: their text may grow with the
      // shopper's font size, and the bar grows with it instead of clipping.
      height: {
        "icon-btn": "var(--rf-icon-btn)",
      },
      size: {
        "icon-btn": "var(--rf-icon-btn)",
      },
      spacing: {
        gutter: "var(--rf-gutter)",
        "gutter-lg": "var(--rf-gutter-lg)",
        "tile-gap": "var(--rf-tile-gap)",
        "tile-gap-lg": "var(--rf-tile-gap-lg)",
        "rail-gap": "var(--rf-rail-gap)",
        "section-gap": "var(--rf-section-gap)",
        "modal-pad": "var(--rf-modal-pad)",
        "tile-image-pad": "var(--rf-tile-image-pad)",
      },
      boxShadow: {
        modal: "0 24px 64px -24px rgb(0 0 0 / 0.4)",
        close: "var(--rf-shadow-close)",
        arrow: "var(--rf-shadow-arrow)",
        banner: "var(--rf-shadow-banner)",
        "bottom-bar": "var(--rf-shadow-bottom-bar)",
        // Replace the UI preset's blue interactive outlines with token colours.
        "borders-base": "0 0 0 1px oklch(var(--rf-hairline-strong))",
        "borders-strong-with-shadow": "0 0 0 1px oklch(var(--rf-fg))",
        "borders-interactive": "0 0 0 1px oklch(var(--rf-brand))",
        "borders-interactive-with-active": "0 0 0 1px oklch(var(--rf-fg))",
        "borders-interactive-with-focus":
          "0 0 0 1px oklch(var(--rf-brand)), 0 0 0 3px oklch(var(--rf-brand) / 0.35)",
        "details-contrast-on-bg-interactive": "none",
      },
      maxWidth: {
        "8xl": "100rem",
        content: "var(--rf-content-max)",
        "modal-product": "var(--rf-modal-product-w)",
        "modal-bag": "var(--rf-modal-bag-w)",
        "modal-sm": "var(--rf-modal-sm-w)",
        sidebar: "var(--rf-sidebar-w)",
      },
      minHeight: {
        hero: "var(--rf-hero-h)",
        header: "var(--rf-header-h)",
        "minimum-bar": "var(--rf-minimum-bar-h)",
        "pdp-add": "var(--rf-pdp-add-h)",
        "bottom-bar": "var(--rf-bottom-bar-h)",
        tabbar: "var(--rf-tabbar-h)",
        banner: "var(--rf-banner-h)",
        "btn-sm": "var(--rf-btn-h-sm)",
        "btn-md": "var(--rf-btn-h-md)",
        "btn-lg": "var(--rf-btn-h-lg)",
        "price-btn": "var(--rf-price-btn-h)",
        stepper: "var(--rf-stepper-h)",
      },
      maxHeight: {
        modal: "var(--rf-modal-max-h)",
      },
      // Breakpoints from the spec (576 / 768 / 992) plus the 376 tile step.
      // `desktop` (1024) keeps the starter's cart, checkout and account
      // layouts, which were laid out for that width.
      screens: {
        "2xsmall": "320px",
        tiny: "376px",
        xsmall: "576px",
        small: "768px",
        medium: "992px",
        desktop: "1024px",
        large: "1440px",
        xlarge: "1680px",
        "2xlarge": "1920px",
      },
      zIndex: {
        fade: "var(--rf-z-fade)",
        arrow: "var(--rf-z-arrow)",
        "bag-footer": "var(--rf-z-bag-footer)",
        header: "var(--rf-z-header)",
        close: "var(--rf-z-close)",
        overlay: "var(--rf-z-overlay)",
        "pdp-close": "var(--rf-z-pdp-close)",
        "pdp-bar": "var(--rf-z-pdp-bar)",
        drawer: "var(--rf-z-drawer)",
        tabbar: "var(--rf-z-tabbar)",
        toast: "var(--rf-z-toast)",
        progress: "var(--rf-z-progress)",
      },
      letterSpacing: {
        label: "0.0375rem",
        eyebrow: "0.2em",
        section: "0.3em",
        manifesto: "0.35em",
      },
      fontSize: {
        "3xl": "1.875rem",
        banner: ["var(--rf-fs-banner)", { lineHeight: "1.2" }],
        hero: ["var(--rf-fs-hero)", { lineHeight: "normal" }],
        "hero-sub": ["var(--rf-fs-hero-sub)", { lineHeight: "1.4" }],
        display: ["var(--rf-fs-display)", { lineHeight: "1.02", letterSpacing: "-0.01em" }],
        "display-sub": ["var(--rf-fs-display-sub)", { lineHeight: "1.4" }],
        "section-title": ["var(--rf-fs-section-title)", { lineHeight: "1.15" }],
        "section-sub": ["var(--rf-fs-section-sub)", { lineHeight: "normal" }],
        "tile-name": ["var(--rf-fs-tile-name)", { lineHeight: "1.4" }],
        "tile-meta": ["var(--rf-fs-tile-meta)", { lineHeight: "1.3" }],
        chip: ["var(--rf-fs-chip)", { lineHeight: "1.4" }],
        "tile-brand": ["var(--rf-fs-tile-brand)", { lineHeight: "1.3" }],
        "tile-price": ["var(--rf-fs-tile-price)", { lineHeight: "1" }],
        "product-name": ["var(--rf-fs-product-name)", { lineHeight: "1" }],
        "product-price": ["var(--rf-fs-product-price)", { lineHeight: "1" }],
        "modal-title": ["var(--rf-fs-modal-title)", { lineHeight: "1.15" }],
        body: ["var(--rf-fs-body)", { lineHeight: "1.5rem" }],
        button: ["var(--rf-fs-button)", { lineHeight: "1.25rem" }],
        micro: ["var(--rf-fs-micro)", { lineHeight: "1rem", letterSpacing: "0.0375rem" }],
        nav: ["var(--rf-fs-nav)", { lineHeight: "1.75rem" }],
        note: ["var(--rf-fs-note)", { lineHeight: "1.25rem" }],
        title: ["var(--rf-fs-title)", { lineHeight: "2rem" }],
        mono: ["var(--rf-fs-mono)", { lineHeight: "1rem" }],
        prose: ["var(--rf-fs-prose)", { lineHeight: "1.5rem" }],
      },
      fontFamily: {
        display: ["var(--font-polysans)", "Helvetica Neue", "Arial", "sans-serif"],
        ui: ["var(--font-clash)", "Arial", "sans-serif"],
        mono: ["var(--font-berkeley-mono)", "ui-monospace", "Menlo", "monospace"],
        sans: ["var(--font-okxs)", "Arial", "sans-serif"],
      },
      keyframes: {
        "rf-fade-up": {
          "0%": { opacity: "0", transform: "translateY(8px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        ring: {
          "0%": { transform: "rotate(0deg)" },
          "100%": { transform: "rotate(360deg)" },
        },
        "fade-in-right": {
          "0%": {
            opacity: "0",
            transform: "translateX(10px)",
          },
          "100%": {
            opacity: "1",
            transform: "translateX(0)",
          },
        },
        "fade-in-top": {
          "0%": {
            opacity: "0",
            transform: "translateY(-10px)",
          },
          "100%": {
            opacity: "1",
            transform: "translateY(0)",
          },
        },
        "fade-out-top": {
          "0%": {
            height: "100%",
          },
          "99%": {
            height: "0",
          },
          "100%": {
            visibility: "hidden",
          },
        },
        "accordion-slide-up": {
          "0%": {
            height: "var(--radix-accordion-content-height)",
            opacity: "1",
          },
          "100%": {
            height: "0",
            opacity: "0",
          },
        },
        "accordion-slide-down": {
          "0%": {
            "min-height": "0",
            "max-height": "0",
            opacity: "0",
          },
          "100%": {
            "min-height": "var(--radix-accordion-content-height)",
            "max-height": "none",
            opacity: "1",
          },
        },
        enter: {
          "0%": { transform: "scale(0.9)", opacity: 0 },
          "100%": { transform: "scale(1)", opacity: 1 },
        },
        leave: {
          "0%": { transform: "scale(1)", opacity: 1 },
          "100%": { transform: "scale(0.9)", opacity: 0 },
        },
        "slide-in": {
          "0%": { transform: "translateY(-100%)" },
          "100%": { transform: "translateY(0)" },
        },
      },
      animation: {
        "rf-fade-up": "rf-fade-up 0.5s cubic-bezier(0.2, 0.7, 0.2, 1) both",
        ring: "ring 2.2s cubic-bezier(0.5, 0, 0.5, 1) infinite",
        "fade-in-right":
          "fade-in-right 0.3s cubic-bezier(0.5, 0, 0.5, 1) forwards",
        "fade-in-top": "fade-in-top 0.2s cubic-bezier(0.5, 0, 0.5, 1) forwards",
        "fade-out-top":
          "fade-out-top 0.2s cubic-bezier(0.5, 0, 0.5, 1) forwards",
        "accordion-open":
          "accordion-slide-down 300ms cubic-bezier(0.87, 0, 0.13, 1) forwards",
        "accordion-close":
          "accordion-slide-up 300ms cubic-bezier(0.87, 0, 0.13, 1) forwards",
        enter: "enter 200ms ease-out",
        "slide-in": "slide-in 1.2s cubic-bezier(.41,.73,.51,1.02)",
        leave: "leave 150ms ease-in forwards",
      },
    },
  },
  plugins: [
    require("tailwindcss-radix")(),
    // expose the motion tokens as CSS variables
    ({ addBase }) =>
      addBase({
        ":root": {
          ...Object.fromEntries(
            Object.entries(motion.duration).map(([k, v]) => [`--rf-dur-${k}`, v])
          ),
          ...Object.fromEntries(
            Object.entries(motion.easing).map(([k, v]) => [`--rf-ease-${k}`, v])
          ),
        },
      }),
  ],
}
