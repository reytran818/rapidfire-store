/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"

jest.mock("next/navigation", () => ({ usePathname: () => "/us" }))
jest.mock("next/dynamic", () => () => function Notice() { return <p>notice</p> })
jest.mock("@lib/tracking/track", () => ({ setTrackingActive: jest.fn(), track: jest.fn() }))
jest.mock("@lib/tracking/engine", () => ({ startEngine: jest.fn() }))

import { track } from "@lib/tracking/track"
import type { TrackingConfig } from "@lib/tracking/types"
import { confirmAge } from "@lib/util/age-gate-boot"
import TrackingBoot from "../tracking-boot"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const html = document.documentElement
const passed = () => jest.mocked(track).mock.calls.filter(([event]) => event.type === "age_gate")

let root: ReturnType<typeof createRoot>
const start = (config: Partial<TrackingConfig> = {}) => {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  return act(async () => root.render(<TrackingBoot config={{ enabled: true, ...config } as TrackingConfig} />))
}
beforeEach(() => {
  html.dataset.ageGate = "pending"
  delete html.dataset.agePassed
  jest.mocked(track).mockClear()
})
afterEach(() => act(() => root.unmount()))

test("counts a tap on the 21+ button once, before the app has started or after", async () => {
  confirmAge()
  await start()
  expect(passed()).toHaveLength(1)
  act(() => root.unmount())

  html.dataset.ageGate = "pending"
  await start()
  expect(passed()).toHaveLength(1)
  await act(async () => confirmAge()) // the script in <head>
  await act(async () => confirmAge()) // the button's own handler, after the first call has been counted
  expect(passed()).toHaveLength(2)
  await act(async () => { html.dataset.ageGate = "exempt" })
  await act(async () => { html.dataset.ageGate = "ok" })
  expect(passed()).toHaveLength(2)
})

test("a visitor who passed the gate earlier is not counted again", async () => {
  html.dataset.ageGate = "ok"
  await start()
  expect(passed()).toHaveLength(0)
  expect(track).toHaveBeenCalledWith({ type: "page_view", path: "/us" })
})

test("shows the notice only when it is asked for, and after the 21+ gate", async () => {
  await start({ consentMode: "notice" })
  expect(document.body.textContent).not.toContain("notice")
  await act(async () => confirmAge())
  expect(document.body.textContent).toContain("notice")
})
