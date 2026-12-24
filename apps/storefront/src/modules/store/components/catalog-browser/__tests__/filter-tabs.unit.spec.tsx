/** @jest-environment jsdom */
import React, { act, useState } from "react"
import { createRoot } from "react-dom/client"
import FilterSheet from "../filter-sheet"

it("uses one tab stop and activates and focuses tabs with arrows and Home/End", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  function Sheet() {
    const [tab, setTab] = useState<"filter" | "sort">("filter")
    return <FilterSheet count={2} noun="result" onClose={() => {}} tab={tab} setTab={setTab}
      hasFilters={false} clearButton={null} groups={<button>Brand</button>}
      sortOptions={[{ value: "newest", label: "Newest" }]} sort="newest" onSort={() => {}} />
  }
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    act(() => root.render(<Sheet />))
    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1])
    tabs[0].focus()
    for (const [key, index] of [["ArrowRight", 1], ["ArrowRight", 0], ["ArrowLeft", 1], ["Home", 0], ["End", 1]] as const) {
      act(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })))
      expect(document.activeElement).toBe(tabs[index])
      expect(tabs[index].getAttribute("aria-selected")).toBe("true")
      expect(tabs.filter((t) => t.tabIndex === 0)).toEqual([tabs[index]])
      expect(host.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(tabs[index].id)
    }
    act(() => tabs[0].click())
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1])
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
