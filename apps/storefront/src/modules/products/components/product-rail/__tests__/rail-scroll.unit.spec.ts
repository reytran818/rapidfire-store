jest.mock("react", () => ({
  ...jest.requireActual("react"),
  useRef: jest.fn(), useState: jest.fn(), useEffect: jest.fn(),
  useCallback: (callback: unknown) => callback,
}))
jest.mock("@modules/common/components/ui", () => ({ clx: (...classes: unknown[]) => classes.filter(Boolean).join(" ") }))
jest.mock("@modules/design", () => ({ ChevronLeftIcon: () => null, ChevronRightIcon: () => null }))
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: () => null }))
jest.mock("next/navigation", () => ({ usePathname: () => "/us", useSearchParams: () => new URLSearchParams() }))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams() }))

import { useEffect, useRef, useState, type ReactElement } from "react"
import RailScroller from "../rail-scroller"

type ElementProps = { children?: ReactElement<ElementProps> | ReactElement<ElementProps>[]; className?: string }
const fades = (tree: ReactElement<ElementProps>): string[] =>
  (Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children]).flatMap((child) => {
    if (!child || typeof child !== "object" || !child.props) return []
    return child.props.className?.includes("rf-rail-fade") ? [child.props.className] : fades(child)
  })

it("product rail fades disappear at the end and when the rail no longer overflows", () => {
  const listeners = new Map<string, () => void>()
  const el = {
    scrollLeft: 0, clientWidth: 375, scrollWidth: 1500,
    addEventListener: jest.fn((name: string, callback: () => void) => listeners.set(name, callback)),
    removeEventListener: jest.fn(),
  }
  const states: boolean[] = []
  const effects: (() => void | (() => void))[] = []
  let stateIndex = 0
  let resize: () => void = () => undefined
  const disconnect = jest.fn()
  const previousObserver = globalThis.ResizeObserver
  globalThis.ResizeObserver = jest.fn((callback: () => void) => {
    resize = callback
    return { observe: jest.fn(), disconnect }
  }) as unknown as typeof ResizeObserver
  jest.mocked(useState).mockImplementation((initial?: unknown) => {
    const index = stateIndex++
    if (!(index in states)) states[index] = Boolean(initial)
    return [states[index], (value: boolean) => { states[index] = value }] as never
  })
  jest.mocked(useRef).mockImplementation(() => ({ current: el }) as never)
  jest.mocked(useEffect).mockImplementation((effect) => { effects.push(effect) })
  const render = () => {
    stateIndex = 0
    return RailScroller({ label: "Products", count: 10, children: null }) as ReactElement<ElementProps>
  }
  try {
    render()
    const cleanups = effects.map((effect) => effect())
    expect(fades(render()).at(-1)).toContain("opacity-100")
    el.scrollLeft = el.scrollWidth - el.clientWidth
    listeners.get("scroll")!()
    expect(fades(render()).at(-1)).toContain("opacity-0")
    expect(fades(render())[0]).toContain("opacity-100")
    el.scrollLeft = 0
    el.scrollWidth = el.clientWidth
    resize()
    expect(fades(render()).every((fade) => fade.includes("opacity-0"))).toBe(true)
    cleanups.forEach((cleanup) => { if (typeof cleanup === "function") cleanup() })
    expect(el.removeEventListener).toHaveBeenCalledWith("scroll", expect.any(Function))
    expect(disconnect).toHaveBeenCalledTimes(1)
  } finally {
    globalThis.ResizeObserver = previousObserver
    jest.resetAllMocks()
  }
})
