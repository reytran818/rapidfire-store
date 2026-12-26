/** @jest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { useReceiptDock } from "../use-receipt-dock"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Seen = (entries: { intersectionRatio: number }[]) => void
const seen = new Map<Element, Seen>()
const resized = new Map<Element, () => void>()
const published = () => document.documentElement.style.getPropertyValue("--rf-deal-receipt-measured")

function Receipt({ id, height }: { id: string; height: number }) {
  const ref = useReceiptDock()
  return (
    <section
      id={id}
      ref={(node) => {
        if (node) Object.defineProperty(node, "offsetHeight", { configurable: true, value: height })
        ref.current = node
      }}
    />
  )
}

test("the docked receipt says how tall it is, also when another one is in sight", () => {
  Object.assign(globalThis, {
    ResizeObserver: class { constructor(private run: () => void) {} observe(el: Element) { resized.set(el, this.run) } disconnect() {} },
    IntersectionObserver: class { constructor(private run: Seen) {} observe(el: Element) { seen.set(el, this.run) } disconnect() {} },
  })
  const root = createRoot(document.body.appendChild(document.createElement("div")))
  const open = (both: boolean) => act(() => root.render(<><Receipt id="first" height={180} />{both && <Receipt id="second" height={240} />}</>))
  const inSight = (el: Element, yes: boolean) => seen.get(el)!([{ intersectionRatio: yes ? 1 : 0 }])
  open(true)
  const [first, second] = ["first", "second"].map((id) => document.getElementById(id)!)
  expect(published()).toBe("")

  inSight(first, true)
  expect(published()).toBe("180px")

  // A receipt out of sight keeps quiet when it changes.
  resized.get(second)!()
  expect(published()).toBe("180px")

  inSight(first, false)
  inSight(second, true)
  expect(published()).toBe("240px")

  // Scrolling up brings the first one back into the page while the second is still docked, and down again.
  inSight(first, true)
  expect(published()).toBe("240px")
  inSight(first, false)
  expect(published()).toBe("240px")

  // The bundle price adds lines to the receipt in sight.
  Object.defineProperty(second, "offsetHeight", { configurable: true, value: 300 })
  resized.get(second)!()
  expect(published()).toBe("300px")

  // The second builder closes while both are in sight.
  inSight(first, true)
  open(false)
  expect(published()).toBe("180px")
  act(() => root.unmount())
})
