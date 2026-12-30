/** @jest-environment jsdom */
import { askBeforeLeaving, setFirstAddNote, takeLostFirstAdd } from "../unsaved-add"

const noteAt = (time: number) => {
  jest.spyOn(Date, "now").mockReturnValue(time)
  setFirstAddNote(true)
  jest.restoreAllMocks()
}

beforeEach(() => sessionStorage.clear())

describe("the note left while a first add is being saved", () => {
  it("is read once: an empty cart after it says the add is lost, then nothing more", () => {
    noteAt(1_000)
    expect(takeLostFirstAdd({ hasLines: false, now: 3_000 })).toBe(true)
    expect(takeLostFirstAdd({ hasLines: false, now: 3_000 })).toBe(false)
  })

  it("says nothing when the cart has the add (the answer got through, or the cookie was set before the page was left)", () => {
    noteAt(1_000)
    expect(takeLostFirstAdd({ hasLines: true, now: 3_000 })).toBe(false)
    expect(sessionStorage.length).toBe(0)
  })

  it("says nothing without a note, after it was cleared, or when it is old", () => {
    expect(takeLostFirstAdd({ hasLines: false })).toBe(false)
    noteAt(1_000)
    setFirstAddNote(false)
    expect(takeLostFirstAdd({ hasLines: false, now: 2_000 })).toBe(false)
    noteAt(1_000)
    expect(takeLostFirstAdd({ hasLines: false, now: 1_000 + 5 * 60_000 + 1 })).toBe(false)
    sessionStorage.setItem("rf-add", "not a time")
    expect(takeLostFirstAdd({ hasLines: false })).toBe(false)
  })

  it("never throws when the tab's memory is not available", () => {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage")!
    Object.defineProperty(window, "sessionStorage", { configurable: true, get() { throw new Error("blocked") } })
    try {
      expect(() => setFirstAddNote(true)).not.toThrow()
      expect(() => setFirstAddNote(false)).not.toThrow()
      expect(takeLostFirstAdd({ hasLines: false })).toBe(false)
    } finally {
      Object.defineProperty(window, "sessionStorage", original)
    }
  })

  it("never throws when reading or clearing the memory fails", () => {
    const read = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked") })
    try { expect(takeLostFirstAdd({ hasLines: false })).toBe(false) } finally { read.mockRestore() }
  })

  it("asks the browser to question a page change", () => {
    const event = new Event("beforeunload", { cancelable: true })
    askBeforeLeaving(event)
    expect(event.defaultPrevented).toBe(true)
  })
})
