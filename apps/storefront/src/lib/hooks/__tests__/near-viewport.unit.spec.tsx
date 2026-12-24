/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { useNearViewport } from "../use-near-viewport"

it("activates optional content once near the viewport and disconnects on cleanup", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const saved = globalThis.IntersectionObserver
  const disconnect = jest.fn()
  const observe = jest.fn()
  let notify: IntersectionObserverCallback
  globalThis.IntersectionObserver = jest.fn((callback) => {
    notify = callback
    return { observe, disconnect }
  }) as unknown as typeof IntersectionObserver
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  function Content() {
    const [ref, near] = useNearViewport()
    return <div ref={ref}>{near ? "Ready" : "Waiting"}</div>
  }
  try {
    act(() => root.render(<Content />))
    expect(host.textContent).toBe("Waiting")
    expect(observe).toHaveBeenCalledWith(host.firstChild)
    act(() => notify([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver))
    expect(host.textContent).toBe("Waiting")
    act(() => notify([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver))
    expect(host.textContent).toBe("Ready")
    expect(disconnect).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    expect(disconnect).toHaveBeenCalledTimes(2)
    host.remove()
    globalThis.IntersectionObserver = saved
  }
})
