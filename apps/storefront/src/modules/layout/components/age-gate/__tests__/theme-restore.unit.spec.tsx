/** @jest-environment jsdom */
import React from "react"
import { act } from "react"
import { createRoot } from "react-dom/client"

jest.mock("next/navigation", () => ({ usePathname: () => "/us/checkout" }))
jest.mock("next/image", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/home/components/hero-picture", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/design", () => ({ ActionButton: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} /> }))

import AgeGate from "../index"

// Next renders a page whose notFound() fires after streaming started (checkout with no cart) as
// its error shell, then client-renders the whole tree: the <html> attributes the head boot set are
// gone and React never runs that inline script. The always-mounted gate restores a saved Dark.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
  document.body.innerHTML = '<div id="rf-content"></div><div id="host"></div>'
})

async function mount() {
  const root = createRoot(document.getElementById("host")!)
  await act(async () => root.render(<AgeGate />))
  return root
}

test("restores a saved Dark choice that the error shell dropped", async () => {
  localStorage.setItem("rf_theme", "dark")
  const root = await mount()
  expect(document.documentElement.dataset.theme).toBe("dark")
  act(() => root.unmount())
})

test.each([null, "light", "system"])("leaves the light default alone for stored %s", async (stored) => {
  if (stored) localStorage.setItem("rf_theme", stored)
  const root = await mount()
  expect(document.documentElement.hasAttribute("data-theme")).toBe(false)
  act(() => root.unmount())
})
