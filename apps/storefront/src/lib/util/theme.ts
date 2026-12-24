export const THEME_KEY = "rf_theme"
export type Theme = "light" | "dark"

// Self-contained so the same function can run in the document head before hydration.
export function applyTheme(theme: Theme) {
  const root = document.documentElement
  if (theme === "dark") root.dataset.theme = "dark"
  else delete root.dataset.theme

  document.head.querySelectorAll("meta[data-rf-theme]").forEach((meta) => meta.remove())
  if (theme === "dark") {
    // The static light metadata may still be parsing. The first matching tag wins.
    for (const [name, content] of [["theme-color", "#000000"], ["color-scheme", "dark"]]) {
      const meta = document.createElement("meta")
      meta.name = name
      meta.content = content
      meta.setAttribute("data-rf-theme", "")
      document.head.prepend(meta)
    }
  }
}

export const THEME_BOOT = `try{if(localStorage.getItem(${JSON.stringify(THEME_KEY)})==="dark"){(${applyTheme.toString()})("dark")}}catch(e){}`

// Next's error shell (a notFound() after streaming started) client-renders <html> without the
// attributes the head boot set, and React never runs that inline script. The always-mounted age
// gate calls this after every render path so a saved Dark choice survives; Light needs nothing.
export function restoreSavedTheme() {
  try {
    if (localStorage.getItem(THEME_KEY) === "dark" && document.documentElement.dataset.theme !== "dark") {
      applyTheme("dark")
    }
  } catch {
    // Storage blocked: the light default stands.
  }
}
