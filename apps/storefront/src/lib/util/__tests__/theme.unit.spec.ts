/** @jest-environment jsdom */

import { applyTheme, THEME_BOOT, THEME_KEY } from "../theme"

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
  document.head.innerHTML = '<meta name="theme-color" content="#FFFFFF"><meta name="color-scheme" content="light">'
})

const boot = () => window.eval(THEME_BOOT)
const meta = (name: string) => document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content

test.each([null, "system", "light", "invalid"])("first paint is light for stored choice %s", (stored) => {
  if (stored !== null) localStorage.setItem(THEME_KEY, stored)
  boot()
  expect(document.documentElement.dataset.theme).toBeUndefined()
  expect(meta("theme-color")).toBe("#FFFFFF")
  expect(meta("color-scheme")).toBe("light")
})

test("saved dark applies before paint and Light restores the default browser colors", () => {
  localStorage.setItem(THEME_KEY, "dark")
  boot()
  expect(document.documentElement.dataset.theme).toBe("dark")
  expect(meta("theme-color")).toBe("#000000")
  expect(meta("color-scheme")).toBe("dark")

  applyTheme("light")
  expect(document.documentElement.dataset.theme).toBeUndefined()
  expect(meta("theme-color")).toBe("#FFFFFF")
  expect(meta("color-scheme")).toBe("light")
})

test("boot can apply dark before the default meta tags are parsed and does not duplicate its own tags", () => {
  document.head.innerHTML = ""
  localStorage.setItem(THEME_KEY, "dark")
  boot()
  applyTheme("dark")
  expect(document.head.querySelectorAll("meta")).toHaveLength(2)
  expect(meta("theme-color")).toBe("#000000")
  expect(meta("color-scheme")).toBe("dark")
})

test("blocked storage leaves the initial theme in light", () => {
  const get = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Blocked") })
  try {
    expect(boot).not.toThrow()
    expect(document.documentElement.dataset.theme).toBeUndefined()
    expect(meta("theme-color")).toBe("#FFFFFF")
  } finally {
    get.mockRestore()
  }
})

test("restoreSavedTheme re-applies only a saved Dark choice", () => {
  const { restoreSavedTheme } = jest.requireActual<typeof import("../theme")>("../theme")
  restoreSavedTheme()
  expect(document.documentElement.dataset.theme).toBeUndefined()
  localStorage.setItem(THEME_KEY, "dark")
  restoreSavedTheme()
  expect(document.documentElement.dataset.theme).toBe("dark")
  expect(meta("color-scheme")).toBe("dark")
})
