/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { renderToString } from "react-dom/server"
jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))
import PersonalRails from "../personal-rails"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let failChunk = false
const loadChunk = jest.fn()
jest.mock("../personal-rails-content", () => {
  return {
    __esModule: true,
    get default() {
      loadChunk()
      if (failChunk) throw new Error("Chunk unavailable")
      return () => <section data-testid="loaded-personal-rails" />
    },
  }
}, { virtual: true })

let host: HTMLDivElement
let root: Root
let approach: IntersectionObserverCallback
const disconnect = jest.fn()
beforeEach(() => {
  failChunk = false
  loadChunk.mockClear()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  disconnect.mockClear()
  global.IntersectionObserver = jest.fn((callback) => {
    approach = callback
    return { observe: jest.fn(), disconnect }
  }) as unknown as typeof IntersectionObserver
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it("reserves the existing signed-in rail space without loading personal code during server rendering", () => {
  const html = renderToString(<PersonalRails />)
  expect(html).toContain('data-testid="home-rails"')
  expect(html).toContain("data-rails-pending")
  expect(loadChunk).not.toHaveBeenCalled()
})

it("keeps the reservation without loading code on hydration, then loads on approach", async () => {
  await act(async () => root.render(<PersonalRails />))
  expect(host.querySelector("[data-rails-pending]")).not.toBeNull()
  expect(host.querySelector('[data-testid="loaded-personal-rails"]')).toBeNull()
  expect(loadChunk).not.toHaveBeenCalled()
  await act(async () => { approach([{ isIntersecting: false }] as IntersectionObserverEntry[], {} as IntersectionObserver) })
  expect(loadChunk).not.toHaveBeenCalled()
  await act(async () => { approach([{ isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver) })
  expect(host.querySelector('[data-testid="loaded-personal-rails"]')).not.toBeNull()
  expect(host.querySelector("[data-rails-pending]")).toBeNull()
})

it("releases reserved space if the deferred code fails to load", async () => {
  failChunk = true
  act(() => { root.render(<PersonalRails />) })
  await act(async () => { approach([{ isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver) })
  expect(host.innerHTML).toBe("")
})

it("can unmount before the import resolves", async () => {
  act(() => root.render(<PersonalRails />))
  act(() => { approach([{ isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver) })
  act(() => root.unmount())
  await act(async () => { await Promise.resolve() })
  expect(host.innerHTML).toBe("")
  expect(disconnect).toHaveBeenCalled()
})


it("waits until the below-fold rail approaches the viewport before loading its code", async () => {
  const saved = globalThis.IntersectionObserver
  let enter: IntersectionObserverCallback | undefined
  const disconnect = jest.fn()
  const observe = jest.fn()
  globalThis.IntersectionObserver = jest.fn((callback) => {
    enter = callback
    return { observe, disconnect }
  }) as unknown as typeof IntersectionObserver
  try {
    await act(async () => { root.render(<PersonalRails />) })
    expect(observe).toHaveBeenCalled()
    expect(loadChunk).not.toHaveBeenCalled()
    await act(async () => { enter!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    expect(host.querySelector('[data-testid="loaded-personal-rails"]')).not.toBeNull()
    expect(disconnect).toHaveBeenCalled()
  } finally {
    globalThis.IntersectionObserver = saved
  }
})
