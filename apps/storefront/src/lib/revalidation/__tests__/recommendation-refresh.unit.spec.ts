jest.mock("react", () => ({ ...jest.requireActual("react"), useEffect: jest.fn(), useState: jest.fn() }))
jest.mock("@lib/context/live-context", () => jest.requireActual("@lib/context/__tests__/plain-context"))
import { useEffect, useState } from "react"
import { RecommendationRefreshProvider } from "../recommendation-refresh"

it("changes the shared version on server reconciliation, visible focus and restored pages, then removes listeners", () => {
  const originalWindow = global.window
  const originalDocument = global.document
  const windowEvents = new EventTarget()
  const documentEvents = Object.assign(new EventTarget(), { visibilityState: "visible" })
  Object.assign(global, { window: windowEvents, document: documentEvents })
  let resume = 0
  let cleanup: (() => void) | undefined
  jest.mocked(useState).mockImplementation(() => [resume, (update: (value: number) => number) => { resume = update(resume) }] as never)
  jest.mocked(useEffect).mockImplementation((effect) => { cleanup = effect() as () => void })
  const render = (version: string) => RecommendationRefreshProvider({ version, children: null }).props.value
  try {
    expect(render("first")).toBe("first:0")
    documentEvents.visibilityState = "hidden"
    documentEvents.dispatchEvent(new Event("visibilitychange"))
    windowEvents.dispatchEvent(new Event("focus"))
    expect(resume).toBe(0)
    documentEvents.visibilityState = "visible"
    documentEvents.dispatchEvent(new Event("visibilitychange"))
    windowEvents.dispatchEvent(new Event("focus"))
    windowEvents.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }))
    expect(resume).toBe(2)
    windowEvents.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))
    expect(resume).toBe(3)
    cleanup?.()
    expect(render("second")).toBe("second:3")
    cleanup?.()
    windowEvents.dispatchEvent(new Event("focus"))
    documentEvents.dispatchEvent(new Event("visibilitychange"))
    expect(resume).toBe(3)
  } finally {
    cleanup?.()
    Object.assign(global, { window: originalWindow, document: originalDocument })
  }
})
