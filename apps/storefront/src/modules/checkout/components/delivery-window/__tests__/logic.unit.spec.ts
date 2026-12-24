import type { DeliveryAvailability } from "@lib/data/delivery"
import { createRequestGeneration } from "@lib/util/request-generation"
import { pickableWindows, reconcileChoice } from "../logic"

const w = (start: string, end = start + "x") => ({
  start,
  end,
  day: "2030-01-01",
  label: start,
})
const base = (over: Partial<DeliveryAvailability>): DeliveryAvailability => ({
  enabled: true,
  windows: [w("a"), w("b")],
  selected: null,
  message: null,
  ...over,
})

it("drops a pick that a refresh no longer offers", () => {
  expect(reconcileChoice("a", base({ windows: [w("b")] }))).toBe("")
})
it("keeps a pick that is still offered", () => {
  expect(reconcileChoice("b", base({}))).toBe("b")
})
it("falls back to the recorded window only when it is offered", () => {
  expect(reconcileChoice("zz", base({ selected: w("a") }))).toBe("a")
  expect(reconcileChoice("zz", base({ selected: w("q") }))).toBe("")
})
it("narrows recovery without reselection to the recorded window", () => {
  const data = base({ payment_recovery: true, selected: w("a") })
  expect(pickableWindows(data).map((x) => x.start)).toEqual(["a"])
  expect(reconcileChoice("b", data)).toBe("a")
})
it("ignores a slower, older reply", () => {
  const latest = createRequestGeneration()
  const first = latest.begin()
  const second = latest.begin()
  expect(first()).toBe(false)
  expect(second()).toBe(true)
  latest.invalidate()
  expect(second()).toBe(false)
})
