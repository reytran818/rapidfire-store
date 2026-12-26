/** @jest-environment jsdom */
let coarse = true
let reduced = false
const load = () => jest.requireActual<typeof import("../tap-tick")>("../tap-tick").tapTick
const setVibrate = (value: unknown) => Object.defineProperty(navigator, "vibrate", { value, configurable: true })
const setSwitch = (on: boolean) => {
  if (on) Object.defineProperty(HTMLInputElement.prototype, "switch", { value: false, configurable: true, writable: true })
  else delete (HTMLInputElement.prototype as { switch?: unknown }).switch
}
const switches = () => Array.from(document.querySelectorAll<HTMLInputElement>("input[switch]"))

beforeEach(() => {
  coarse = true
  reduced = false
  jest.resetModules()
  document.body.innerHTML = ""
  setVibrate(undefined)
  setSwitch(true)
  window.matchMedia = ((query: string) => ({ matches: query.includes("coarse") ? coarse : reduced })) as never
})
afterEach(() => setSwitch(false))

it("vibrates where the browser can", () => {
  const vibrate = jest.fn()
  setVibrate(vibrate)
  load()()
  expect(vibrate).toHaveBeenCalledWith(10)
  expect(switches()).toHaveLength(0)
})

it("flips one hidden switch on an iPhone, over and over, and nobody meets it", () => {
  const tapTick = load()
  const heard = jest.fn()
  for (const type of ["click", "input", "change"]) document.addEventListener(type, heard)
  tapTick()
  expect(switches()).toHaveLength(1)
  const [input] = switches()
  expect(input.checked).toBe(true)
  tapTick()
  expect(switches()).toEqual([input])
  expect(input.checked).toBe(false)
  // Not for a keyboard, a screen reader or a form, and no press of the shopper that anything else could count.
  expect(input.tabIndex).toBe(-1)
  expect(input.closest('label[aria-hidden="true"]')).not.toBeNull()
  expect(input.name).toBe("")
  expect(heard).not.toHaveBeenCalled()
  for (const type of ["click", "input", "change"]) document.removeEventListener(type, heard)
})

it("leaves the focus where the shopper is, though Safari gives it to the switch", () => {
  const tapTick = load()
  tapTick()
  const [input] = switches()
  input.addEventListener("click", () => input.focus())
  document.body.insertAdjacentHTML("beforeend", '<input id="email">')
  const email = document.getElementById("email")!
  email.focus()
  tapTick()
  expect(document.activeElement).toBe(email)
  email.blur()
  tapTick()
  expect(document.activeElement).toBe(document.body)
})

it("comes back when a page change took the switch away", () => {
  const tapTick = load()
  tapTick()
  document.body.innerHTML = ""
  tapTick()
  expect(switches()).toHaveLength(1)
})

it.each([
  ["the visitor asked for less motion", () => { reduced = true }],
  ["there is no touch screen", () => { coarse = false }],
  ["the browser has neither", () => setSwitch(false)],
])("does nothing when %s", (_name, set) => {
  set()
  load()()
  expect(switches()).toHaveLength(0)
})
