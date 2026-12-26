/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { setTrackingActive } from "@lib/tracking/track"
import { setOptOutChoice } from "@lib/tracking/consent"

// Review events-pipeline-3, finding 3: "Use my location" is not offered while Global Privacy Control or the
// "Do Not Sell or Share" choice is on, even with tracking running.

jest.mock("@modules/common/components/overlay", () => ({
  __esModule: true,
  default: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null),
}))

import DeliveryPanel from "../panel"

const props = { open: true, close: () => undefined, saved: "", draft: "", setDraft: () => undefined, inputId: "zip", maxLength: 80, save: () => undefined }

async function render() {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => root.render(<DeliveryPanel {...props} />))
  return { host, root }
}

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // The address field asks whether this is a touch screen.
  window.matchMedia = (() => ({ matches: false })) as never
})
beforeEach(() => {
  setTrackingActive(true)
  document.cookie = "rf_dnss=; Max-Age=0; path=/"
  Reflect.deleteProperty(navigator, "globalPrivacyControl")
})

it("offers the button while tracking runs and no choice is on", async () => {
  const { host, root } = await render()
  expect(host.querySelector('[data-testid="share-location"]')).not.toBeNull()
  // Choosing "Do Not Sell or Share" hides it at once.
  await act(async () => setOptOutChoice(true))
  expect(host.querySelector('[data-testid="share-location"]')).toBeNull()
  await act(async () => root.unmount())
})

it("is not offered with Global Privacy Control", async () => {
  Object.defineProperty(navigator, "globalPrivacyControl", { value: true, configurable: true })
  const { host, root } = await render()
  expect(host.querySelector('[data-testid="share-location"]')).toBeNull()
  await act(async () => root.unmount())
})
