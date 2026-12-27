/** @jest-environment jsdom */
import { readFileSync } from "node:fs"
import postcss from "postcss"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import Stepper from "../stepper"

const noop = () => {}

function renderToStaticMarkup(element: React.ReactElement) {
  const box = document.createElement("div")
  const r = createRoot(box)
  act(() => r.render(element))
  const html = box.innerHTML
  act(() => r.unmount())
  return html
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const render = (element: React.ReactElement) => act(() => root.render(element))
const minus = () => host.querySelector<HTMLButtonElement>('[data-testid="stepper-decrease"]')!
const plus = () => host.querySelector<HTMLButtonElement>('[data-testid="stepper-increase"]')!

// The card, product page and bag steppers must render exactly what they did before the
// bounded mode existed. These strings were taken from the component before the change.
const UNCHANGED: Array<[string, React.ReactElement, string]> = [
  [
    "card action stepper",
    <Stepper key="a" quantity={2} label="Gelato" onIncrease={noop} onDecrease={noop} variant="action" fullWidth />,
    '<div role="group" aria-label="Quantity of Gelato" class="flex items-stretch overflow-hidden min-h-stepper rounded-btn bg-action text-action-fg w-full"><button type="button" aria-label="Decrease quantity of Gelato" class="flex shrink-0 self-stretch items-center justify-center disabled:cursor-not-allowed disabled:opacity-40 w-[var(--rf-stepper-h)] hover:bg-action-hover" data-testid="stepper-decrease">',
  ],
  [
    "bag compact stepper at one",
    <Stepper key="b" quantity={1} label="Gelato" onIncrease={noop} onDecrease={noop} variant="compact" maxReached />,
    '<div role="group" aria-label="Quantity of Gelato" class="flex items-stretch overflow-hidden min-h-11 rounded-btn text-fg w-fit"><button type="button" aria-label="Remove Gelato from cart" class="flex shrink-0 self-stretch items-center justify-center disabled:cursor-not-allowed disabled:opacity-40 w-11 rounded-btn hover:bg-panel-raised" data-testid="stepper-decrease">',
  ],
]

describe("Stepper", () => {
  it.each(UNCHANGED)("leaves the %s markup unchanged", (_name, element, prefix) => {
    expect(renderToStaticMarkup(element).startsWith(prefix)).toBe(true)
  })

  it("keeps the unbounded plus at the limit as it was", () => {
    const html = renderToStaticMarkup(
      <Stepper quantity={3} label="Gelato" onIncrease={noop} onDecrease={noop} variant="action" maxReached />,
    )
    expect(html).toContain(
      '<button type="button" disabled="" aria-label="Maximum quantity of Gelato reached" class="flex shrink-0 self-stretch items-center justify-center disabled:cursor-not-allowed disabled:opacity-40 w-[var(--rf-stepper-h)] hover:bg-action-hover" data-again="" data-testid="stepper-increase">',
    )
  })

  describe("bounded mode (minReached)", () => {
    const bounded = (props: Partial<React.ComponentProps<typeof Stepper>>) => (
      <Stepper quantity={1} minReached={false} label="Gelato" onIncrease={noop} onDecrease={noop} variant="action" className="rf-stepper-bounded" {...props} />
    )

    it("disables minus at the minimum and never turns it into the remove button", () => {
      render(bounded({ quantity: 0, minReached: true }))
      expect(minus().disabled).toBe(true)
      expect(minus().getAttribute("aria-label")).toBe("Decrease quantity of Gelato")
      expect(minus().querySelector("path")?.getAttribute("d")).toBe("M5 12h14")
      render(bounded({ quantity: 1 }))
      expect(minus().disabled).toBe(false)
      expect(minus().getAttribute("aria-label")).toBe("Decrease quantity of Gelato")
      expect(minus().querySelector("path")?.getAttribute("d")).toBe("M5 12h14")
    })

    it("disables plus at the limit and names the product on both buttons", () => {
      render(bounded({ quantity: 2, maxReached: true }))
      expect(plus().disabled).toBe(true)
      expect(plus().getAttribute("aria-label")).toBe("Maximum quantity of Gelato reached")
      expect(minus().getAttribute("aria-label")).toContain("Gelato")
    })

    it("keeps both targets at least 44 px and passes the click event", () => {
      const onIncrease = jest.fn()
      render(bounded({ onIncrease }))
      for (const button of [minus(), plus()]) expect(button.className).toContain("w-[var(--rf-stepper-h)]")
      expect(host.querySelector('[role="group"]')!.className).toContain("min-h-stepper")
      act(() => plus().click())
      expect(onIncrease).toHaveBeenCalledWith(expect.objectContaining({ type: "click" }))
    })
  })

  it("styles a bounded stepper's disabled ends by shape and colour, overriding the opacity fade", () => {
    const css = postcss.parse(readFileSync("src/styles/globals.css", "utf8"))
    const group = document.createElement("div")
    group.className = "rf-stepper-bounded"
    const button = group.appendChild(document.createElement("button"))
    button.disabled = true
    const applied: string[] = []
    css.walkRules((rule) => {
      if (!rule.selector.includes("rf-stepper-bounded") || !button.matches(rule.selector)) return
      rule.walkAtRules("apply", ({ params }) => {
        applied.push(...params.split(/\s+/))
      })
    })
    expect(applied).toEqual(expect.arrayContaining(["border-dashed", "bg-panel", "text-fg-muted", "opacity-100"]))
    button.disabled = false
    let enabled = 0
    css.walkRules((rule) => { if (rule.selector.includes("rf-stepper-bounded") && button.matches(rule.selector)) enabled++ })
    expect(enabled).toBe(0)
  })

  it("draws an inset focus ring on bounded buttons, since the group clips the page ring", () => {
    const css = postcss.parse(readFileSync("src/styles/globals.css", "utf8"))
    const decls: Record<string, string> = {}
    css.walkRules((rule) => {
      if (rule.selector !== ".rf-stepper-bounded > button:focus-visible") return
      rule.walkDecls((d) => { decls[d.prop] = d.value })
    })
    expect(decls.outline).toBe("2px solid currentColor")
    expect(decls["outline-offset"]).toBe("-4px")
  })
})
