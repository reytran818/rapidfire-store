"use client"

import { applyTheme, THEME_KEY, type Theme } from "@lib/util/theme"
import { clsx as clx } from "clsx"
import { useEffect, useId, useState } from "react"

const OPTIONS = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const

export default function ThemeToggle() {
  const [choice, setChoice] = useState<Theme>("light")
  const name = useId()

  useEffect(() => {
    setChoice(document.documentElement.dataset.theme === "dark" ? "dark" : "light")
  }, [])

  function select(theme: Theme) {
    applyTheme(theme)
    setChoice(theme)
    try {
      localStorage.setItem(THEME_KEY, theme)
    } catch {
      // The choice still applies to the current page when storage is unavailable.
    }
  }

  return (
    <fieldset aria-label="Color mode" data-testid="theme-toggle">
      <legend className="micro-label mb-2">Appearance</legend>
      <div className="grid grid-cols-2 gap-1 rounded-btn bg-panel-raised p-1">
        {OPTIONS.map(({ value, label }) => (
          <label key={value} className="relative cursor-pointer">
            <input
              type="radio"
              name={name}
              value={value}
              checked={choice === value}
              onChange={() => select(value)}
              className="peer sr-only"
            />
            <span className={clx(
              "flex min-h-11 items-center justify-center rounded-btn font-ui text-button font-medium peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-brand",
              choice === value ? "bg-fg text-canvas" : "text-fg-muted hover:text-fg"
            )}>
              {label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
