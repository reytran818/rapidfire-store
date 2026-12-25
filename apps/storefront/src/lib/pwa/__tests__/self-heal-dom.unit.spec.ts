/** @jest-environment jsdom */
// The same script as in self-heal.unit.spec.ts, with real elements and real events: what a stand-in for the event cannot show.
import { SELF_HEAL_BOOT } from "../self-heal"

const settle = () => new Promise((r) => setTimeout(r, 5))
/** Runs the script in this page and remembers what it registered, so that the next test starts with a clean one. */
function boot(answer: number, storage: Partial<Storage> = { getItem: () => null, setItem() {}, removeItem() {} }) {
  const reload = jest.fn(), waits: number[] = [], stop: Array<() => void> = []
  const listen = (type: string, fn: EventListener, capture?: boolean) => { window.addEventListener(type, fn, capture); stop.push(() => window.removeEventListener(type, fn, capture)) }
  const page = Object.assign(Object.create(null), { fetch: async () => ({ status: answer, ok: answer === 200 }) })
  new Function("window", "document", "sessionStorage", "navigator", "location", "addEventListener", "setTimeout", SELF_HEAL_BOOT)(page, document, storage, {}, { reload }, listen, (_: unknown, ms: number) => waits.push(ms))
  return { reload, waits, stop: () => stop.forEach((f) => f()) }
}
/** A script as the bundle's loader makes it; a script of the page itself has no handler. */
function lose(handler: jest.Mock | null) {
  const script = document.createElement("script")
  script.src = "/_next/static/chunks/7046.js"
  script.onerror = handler
  document.head.append(script)
  script.dispatchEvent(new Event("error"))
}
const copies = () => Array.from(document.scripts).filter((s) => (s as { rf?: number }).rf)
let page: ReturnType<typeof boot>
afterEach(() => { page.stop(); document.head.innerHTML = "" })

it("hears of a lost script before the bundle's loader does and keeps it from it", async () => {
  page = boot(200)
  const loader = jest.fn()
  lose(loader)
  await settle()
  expect(loader).not.toHaveBeenCalled()
  expect(copies()).toHaveLength(1)
})

it("does not load the page again when the browser cannot remember that it did: the page would never stop loading", async () => {
  page = boot(404, { getItem() { throw new Error("SecurityError") } })
  const loader = jest.fn()
  lose(loader)
  await settle()
  expect(page.reload).not.toHaveBeenCalled()
  expect(loader).toHaveBeenCalledTimes(1)
})

it("a script of the page itself has no loader to tell", async () => {
  const lost = jest.fn()
  process.once("unhandledRejection", lost)
  page = boot(404, { getItem: () => "1" })
  lose(null)
  await settle()
  process.removeListener("unhandledRejection", lost)
  expect(lost).not.toHaveBeenCalled()
})

it("gives React 12 seconds", () => {
  page = boot(200)
  expect(page.waits).toEqual([12000])
})
