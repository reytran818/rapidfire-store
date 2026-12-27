/** @jest-environment jsdom */
import React, { act } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { createRoot } from "react-dom/client"
import { emptyFilters, FACET_KEYS } from "@lib/util/catalog-filters"
import FilterGroups, { type FacetOptions } from "../filter-groups"

jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))

it("keeps multi-select choices visible in a collapsed filter summary", () => {
  const facets = Object.fromEntries(
    FACET_KEYS.map((key) => [key, []]),
  ) as unknown as FacetOptions
  facets.brand = [
    { value: "brand-a", label: "Brand A", count: 2 },
    { value: "brand-b", label: "Brand B", count: 3 },
    { value: "brand-c", label: "Brand C", count: 0 },
  ]
  const host = document.createElement("div")
  host.innerHTML = renderToStaticMarkup(
    <FilterGroups
      compact
      filters={{ ...emptyFilters(), brand: ["brand-a", "brand-b"] }}
      facets={facets}
      show={["brand"]}
      showSale={false}
      onToggle={jest.fn()}
      onView={jest.fn()}
      onStock={jest.fn()}
      onPrice={jest.fn()}
    />,
  )
  const group = Array.from(host.querySelectorAll("details")).find((el) =>
    el.querySelector("summary")?.textContent?.startsWith("Brand"),
  )!
  expect(group.querySelector("summary")?.textContent).toBe("Brand (2)")
  expect(group.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(
    2,
  )
  expect(
    group
      .querySelector('[data-testid="filter-brand-brand-c"]')
      ?.hasAttribute("disabled"),
  ).toBe(true)
})


it("closes an expanded filter with Escape, restores focus and keeps selections", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const facets = Object.fromEntries(FACET_KEYS.map((key) => [key, []])) as unknown as FacetOptions
  facets.brand = [
    { value: "brand-a", label: "Brand A", count: 2 },
    { value: "brand-b", label: "Brand B", count: 3 },
  ]
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    act(() => root.render(<FilterGroups compact filters={{ ...emptyFilters(), brand: ["brand-a", "brand-b"] }} facets={facets} show={["brand"]} showSale={false} onToggle={jest.fn()} onView={jest.fn()} onStock={jest.fn()} onPrice={jest.fn()} />))
    const details = Array.from(host.querySelectorAll("details")).find((el) => el.querySelector("summary")?.textContent?.startsWith("Brand"))!
    details.open = true
    const input = details.querySelector("input")!
    input.focus()
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })))
    expect(details.open).toBe(false)
    expect(document.activeElement).toBe(details.querySelector("summary"))
    expect(details.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(2)
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})

it("submits both price fields together and follows a cleared range", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.useFakeTimers()
  const host = document.createElement("div")
  const root = createRoot(host)
  const onPrice = jest.fn()
  const render = (filters = emptyFilters()) => act(() => root.render(
    <FilterGroups filters={filters} facets={{} as FacetOptions} show={[]} showSale={false}
      onToggle={jest.fn()} onView={jest.fn()} onStock={jest.fn()} onPrice={onPrice} />
  ))
  try {
    render({ ...emptyFilters(), minPrice: 1, maxPrice: 40 })
    const inputs = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="number"]'))
    expect(inputs.map((input) => input.labels?.[0].textContent)).toEqual(["Min $", "Max $"])
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    inputs.forEach((input, i) => {
      set.call(input, i === 0 ? "2.50" : "25")
      act(() => { input.dispatchEvent(new Event("input", { bubbles: true })) })
    })
    act(() => jest.advanceTimersByTime(350))
    expect(onPrice.mock.calls).toEqual([[2.5, 25]])
    render()
    expect(inputs.map((input) => input.value)).toEqual(["", ""])
  } finally {
    act(() => root.unmount())
    jest.useRealTimers()
  }
})
