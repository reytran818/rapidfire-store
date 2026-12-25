/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"

jest.mock("next/navigation", () => ({ usePathname: () => "/us" }))
jest.mock("next/image", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/home/components/hero-picture", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/design", () => jest.requireActual("@modules/design/components/action-button").default && { ActionButton: jest.requireActual("@modules/design/components/action-button").default })
jest.mock("@modules/common/components/localized-client-link", () => () => null)

import { AGE_GATE_CONFIRM } from "@lib/util/age-gate-boot"
import AgeGate from "../index"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const html = document.documentElement
const content = () => document.getElementById("rf-content")!
const button = () => document.getElementById("age-gate-confirm")

async function mount() {
  const root = createRoot(document.getElementById("host")!)
  await act(async () => root.render(<AgeGate />))
  return () => act(() => root.unmount())
}

let removeScript = () => {}
beforeEach(() => {
  document.cookie = "rf_age_ok=; Max-Age=0; Path=/"
  html.dataset.ageGate = "pending"
  delete html.dataset.agePassed
  document.body.innerHTML = '<div id="rf-content"><input id="search"></div><div id="host"></div>'
  const added = jest.spyOn(document, "addEventListener")
  new Function(AGE_GATE_CONFIRM)()
  const [type, listener, capture] = added.mock.calls[0]
  added.mockRestore()
  removeScript = () => document.removeEventListener(type, listener as EventListener, capture)
})
afterEach(() => removeScript())

test("a tap before the app has started passes the gate, and the app then leaves it closed", async () => {
  const host = document.getElementById("host")!
  host.innerHTML = '<div id="age-gate"><p>Are you 21 or older?</p><button id="age-gate-confirm"><span>I am 21 or older</span></button></div>'
  host.querySelector("p")!.click()
  expect(html.dataset.ageGate).toBe("pending")
  expect(document.cookie).not.toContain("rf_age_ok")

  host.querySelector("span")!.click()
  expect(html.dataset.ageGate).toBe("ok")
  expect(document.cookie).toContain("rf_age_ok=1")

  host.innerHTML = ""
  const unmount = await mount()
  expect(button()).toBeNull()
  expect(content().hasAttribute("inert")).toBe(false)
  unmount()
})

test.each(["with the script", "on Next's error page, which has no script"])("a tap on the running app (%s) passes the gate for 30 days, closes it and frees the page", async (page) => {
  if (!page.startsWith("with")) removeScript()
  const unmount = await mount()
  expect(content().hasAttribute("inert")).toBe(true)
  const cookies: string[] = []
  const written = jest.spyOn(document, "cookie", "set").mockImplementation((value) => void cookies.push(value))
  await act(async () => { button()!.click() })
  written.mockRestore()
  expect(Array.from(new Set(cookies))).toEqual(["rf_age_ok=1; Max-Age=2592000; Path=/; SameSite=Lax"])
  expect(html.dataset.ageGate).toBe("ok")
  expect(button()).toBeNull()
  expect(content().hasAttribute("inert")).toBe(false)
  unmount()
})

test("a visitor who has passed the gate keeps the field they are typing in when the app starts", async () => {
  document.cookie = "rf_age_ok=1; Path=/"
  html.dataset.ageGate = "ok"
  const inert = jest.spyOn(content(), "setAttribute")
  const unmount = await mount()
  expect(inert).not.toHaveBeenCalledWith("inert", "")
  unmount()
})
