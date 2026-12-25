/** @jest-environment jsdom */
import React, { act, lazy, Suspense, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react"
import { hydrateRoot, type Root } from "react-dom/client"

import { EARLY_PRESS_BOOT } from "@lib/util/early-press"
import { HEAD_BOOT } from "@lib/util/head-boot"

// Real React on the whole document, as Next starts it: a menu that is awake first and a product whose script comes later.
const done: string[] = []
// How many of "1 unit" are in the cart. The server does not know, so "Add" becomes "2 +" the moment the part is awake.
let inCart = 0
const never = () => () => {}
function Product() {
  const [size, setSize] = useState("1 unit")
  const held = useSyncExternalStore(never, () => inCart, () => 0)
  const [open, setOpen] = useState(false)
  const [ready, setReady] = useState(true) // as the server sent it; then the button is off for six seconds
  useEffect(() => { setReady(false); const timer = setTimeout(() => setReady(true), 6000); return () => clearTimeout(timer) }, [])
  return (
    <main>
      <button id="open" type="button" onClick={() => { setOpen(!open); done.push(open ? "close" : "open") }}>Filters</button>
      <button id="pay" type="button" disabled={!ready} onClick={() => done.push("pay")}>Pay</button>
      <button id="size" type="button" onClick={() => setSize("3 units")}><span>3 units</span></button>
      {size === "1 unit" && held > 0
        ? <div><b>{held}</b><button id="more" type="button" data-again="" onClick={() => done.push("one more")}>+</button></div>
        : <button id="add" type="button" data-again="" onClick={() => done.push(`add ${size}`)}>Add</button>}
      <form onSubmit={(event) => { event.preventDefault(); done.push("birthday") }}>
        <input name="birthday" defaultValue="1990-01-01" />
        <button id="confirm">Confirm</button>
      </form>
      <form action="/us/search"><button id="search">Search</button></form>
      <a href="#more" id="link">More</a>
    </main>
  )
}
const HTML = `<head></head><body><button id="menu" type="button">Menu</button><!--$--><main><button id="open" type="button">Filters</button><button id="pay" type="button">Pay</button><button id="size" type="button"><span>3 units</span></button><button id="add" type="button" data-again="">Add</button><form><input name="birthday" value="1990-01-01"><button id="confirm">Confirm</button></form><form action="/us/search"><button id="search">Search</button></form><a href="#more" id="link">More</a></main><!--/$--><!--$--><button id="menu2" type="button">Second menu</button><!--/$--></body>`

const el = (id: string) => document.getElementById(id)!
const press = (id: string) => el(id).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
const stop = (event: Event) => event.stopPropagation()
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })
const dim = new Set<string>()
const dimmed = () => Array.from(dim)

let root: Root | null = null
let arrive: () => void
/**
 * The page. `later` keeps the product's script on the way until `arrive()`, with `half` a script behind it: React has worked on the
 * product then, but cannot take a press there. `onStart` runs when the menu is awake.
 */
function page(later: boolean, onStart?: () => void, half = false) {
  const Nothing = () => null
  const waitFor = (part: () => React.JSX.Element | null) => lazy(() => new Promise<{ default: typeof part }>((resolve) => { arrive = () => resolve({ default: part }) }))
  const Part = later && !half ? waitFor(Product) : Product
  const Behind = later && half ? waitFor(Nothing) : Nothing
  function Page() {
    useLayoutEffect(() => onStart?.(), [])
    return (
      <html>
        <head />
        <body>
          <button id="menu" type="button" onClick={() => done.push("menu")}>Menu</button>
          <Suspense fallback={<p>Loading</p>}><Part /><Behind /></Suspense>
          <Suspense><button id="menu2" type="button" onClick={() => done.push("menu2")}>Second menu</button></Suspense>
        </body>
      </html>
    )
  }
  return <Page />
}
const start = (later: boolean, half = false) => act(async () => { root = hydrateRoot(document, page(later, undefined, half)) })

beforeAll(() => {
  // jsdom has no animations.
  Object.assign(HTMLElement.prototype, { animate(this: HTMLElement) { const { id } = this; dim.add(id); return { cancel: () => dim.delete(id) } } })
  new Function(HEAD_BOOT)()
})
let clock = Date.now()
beforeEach(() => {
  jest.useFakeTimers({ now: clock += 60_000 }) // time never runs backwards on a phone, and the script stays from test to test
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  done.length = 0
  inCart = 0
  document.documentElement.innerHTML = HTML
})
afterEach(async () => {
  await wait(16_000)
  act(() => root?.unmount())
  root = null
  jest.useRealTimers()
})

it.each([
  ["leaves a press alone that React takes", 0, "add", "add 1 unit"],
  ["does a press that finds 2 + in the place of Add", 2, "more", "one more"],
])("%s: on a part it wakes up for the press, and on a button that works", async (_, held, button, once) => {
  // Without `act`, which would wake the whole page at once. First in this file: the tests below move the clock.
  jest.useRealTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false })
  const pause = () => new Promise((resolve) => setTimeout(resolve, 200))
  // For the press, not for a time: a busy computer needs longer now and then.
  const until = async (met: () => boolean) => { for (let i = 0; i < 20 && !met(); i++) await pause() }
  let asleep = false
  inCart = held
  root = hydrateRoot(document, page(false, () => {
    // React goes on with the next part until it has worked for 5 ms: when it is quick, the part would be awake before the press.
    for (const end = performance.now() + 10; performance.now() < end;);
    queueMicrotask(() => {
      asleep = !Object.keys(el("add")).some((key) => key.startsWith("__reactProps$"))
      press("add")
    })
  }))
  await until(() => done.length > 0)
  await pause()
  expect(asleep).toBe(true)
  expect(done).toEqual([once])
  press(button)
  await pause()
  expect(done).toEqual([once, once])
  expect(dimmed()).toEqual([])
  jest.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

it("does a press that came before the app had started, once, as soon as the button works", async () => {
  press("add")
  press("add")
  await wait(1000)
  expect(done).toEqual([])
  expect(dimmed()).toEqual(["add"])
  await start(false)
  await wait(300)
  expect(done).toEqual(["add 1 unit"])
  expect(dimmed()).toEqual([])
})

it("does the presses on a product whose script is late in their order, while the rest of the page already works", async () => {
  await start(true)
  el("size").querySelector("span")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
  await wait(300)
  press("add")
  press("menu")
  await wait(300)
  expect(done).toEqual(["menu"])
  expect(dimmed()).toEqual(["size", "add"])
  await act(async () => arrive())
  await wait(200)
  expect(done).toEqual(["menu", "add 3 units"])
  expect(dimmed()).toEqual([])
})

it("does a press made again just after the script came once, not twice", async () => {
  await start(true)
  press("add")
  press("open")
  await wait(120)
  await act(async () => arrive())
  press("add") // the customer again: nothing had happened
  press("open")
  await wait(2000)
  expect(done).toEqual(["add 1 unit", "open"])
  expect(dimmed()).toEqual([])
})

it.each([
  ["the size in the cart: one more", ["add"], [], "one more"],
  ["another size chosen first: that one", ["size", "add"], [], "add 3 units"],
  ["another size chosen after it, just after the script came: one more of the first", ["add"], ["size"], "one more"],
])("does an Add that has become 2 + by the time its script is there, %s", async (_, before, after, expected) => {
  inCart = 2
  await start(true)
  before.forEach(press)
  await wait(120)
  await act(async () => arrive())
  after.forEach(press)
  await wait(2000)
  expect(done).toEqual([expected])
  expect(dimmed()).toEqual([])
})

it("chooses the size first when 'Add' is pressed just after the script came", async () => {
  await start(true)
  press("size")
  await wait(120)
  await act(async () => arrive())
  press("add")
  await wait(120)
  expect(done).toEqual(["add 3 units"])
  expect(dimmed()).toEqual([])
})

it.each([["before", false], ["just after", true]])("keeps the order when the size is pressed again out of impatience, %s the script came", async (_, after) => {
  await start(true)
  press("size")
  press("add")
  if (!after) press("size")
  await wait(120)
  await act(async () => arrive())
  if (after) press("size")
  await wait(200)
  expect(done).toEqual(["add 3 units"])
})

it("does not press a button that turns out to be switched off, also not when it is switched on later", async () => {
  press("pay")
  await wait(100)
  expect(dimmed()).toEqual(["pay"])
  await start(false)
  await wait(100)
  expect((el("pay") as HTMLButtonElement).disabled).toBe(true)
  expect(dimmed()).toEqual([])
  await wait(8000)
  expect((el("pay") as HTMLButtonElement).disabled).toBe(false)
  expect(done).toEqual([])
})

it("does a press elsewhere while a part that has started still waits for another script", async () => {
  press("add")
  press("menu2")
  await wait(100)
  await start(true, true)
  await wait(700)
  expect(done).toEqual(["menu2"])
  expect(dimmed()).toEqual(["add"])
  await act(async () => arrive())
  await wait(600)
  expect(done).toEqual(["menu2", "add 1 unit"])
})

it.each([["before the app starts", false], ["on a part that has started but still waits for another script", true]])("never lets the browser send a form that only has a handler: pressed %s", async (_, started) => {
  const submitted: string[] = []
  const onSubmit = (event: Event) => { if (!event.defaultPrevented) submitted.push("sent"); event.preventDefault() }
  window.addEventListener("submit", onSubmit)
  if (started) await start(true, true)
  press("confirm")
  await wait(100)
  if (!started) await start(true, true)
  await wait(1200)
  expect(submitted).toEqual([])
  expect(done).toEqual([])
  expect(dimmed()).toEqual(["confirm"])
  await act(async () => arrive())
  await wait(600)
  expect(done).toEqual(["birthday"])
  expect(submitted).toEqual([])
  window.removeEventListener("submit", onSubmit)
})

it("never lets a form without an address of its own reload the page with its fields in the URL", async () => {
  const submitted: string[] = []
  const onSubmit = (event: Event) => { if (!event.defaultPrevented) submitted.push((event.target as HTMLElement).querySelector("button")!.id); event.preventDefault() }
  window.addEventListener("submit", onSubmit)
  press("confirm")
  press("search") // the browser sends this one by itself
  await wait(100)
  expect(submitted).toEqual(["search"])
  expect(dimmed()).toEqual(["confirm"])
  await start(false)
  await wait(100)
  expect(done).toEqual(["birthday"])
  expect(submitted).toEqual(["search"])
  window.removeEventListener("submit", onSubmit)
})

it("tries a button that React has worked on but not taken over twice a second, not all the time", async () => {
  Object.assign(el("add"), { __reactProps$test: {} })
  document.addEventListener("click", stop, true) // what React does with a press it cannot handle yet
  const click = jest.spyOn(el("add"), "click")
  press("add")
  await wait(2000)
  expect(dimmed()).toEqual(["add"])
  expect(click.mock.calls.length).toBeGreaterThanOrEqual(3)
  expect(click.mock.calls.length).toBeLessThanOrEqual(5)
  document.removeEventListener("click", stop, true)
  await wait(600)
  expect(dimmed()).toEqual([])
})

it("forgets a press on a button that has gone, and one that nobody took for 15 seconds", async () => {
  press("size")
  press("add")
  await wait(100)
  el("size").remove()
  await wait(100)
  expect(dimmed()).toEqual(["add"])
  await wait(15_000)
  expect(dimmed()).toEqual([])
})

it("leaves links, the 21+ button and buttons that are switched off alone", async () => {
  Object.assign(el("size"), { disabled: true })
  el("size").querySelector("span")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
  el("menu").id = "age-gate-confirm"
  press("age-gate-confirm")
  press("link")
  await wait(100)
  expect(dimmed()).toEqual([])
})

it("is written in syntax old phones know", () => {
  expect(EARLY_PRESS_BOOT).not.toMatch(/\?\.|\?\?|\basync\b|\.\.\.|<\/script/)
})
