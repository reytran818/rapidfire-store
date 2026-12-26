/** @jest-environment jsdom */
import fs from "node:fs"
import path from "node:path"
import { cutOff, CUT_OFF_BOOT } from "../cut-off"

it.each([
  ["Safari, a request or its answer", new TypeError("Load failed")],
  ["Safari, no connection", new TypeError("The Internet connection appears to be offline.")],
  ["Safari, the connection dropped", new TypeError("The network connection was lost.")],
  ["Chrome, a request", new TypeError("Failed to fetch")],
  ["Chrome, an answer", new TypeError("network error")],
  ["Firefox, a request", new TypeError("NetworkError when attempting to fetch resource.")],
  ["Firefox, an answer", new TypeError("Error in input stream")],
  ["React, an answer that ended too early", new Error("Connection closed.")],
  ["Next, the page itself", new Error("The connection to the page was unexpectedly closed, possibly due to the stop button being clicked, loss of Wi-Fi, or an unstable internet connection.")],
])("%s: the answer was cut off", (_who, error) => {
  expect(cutOff(error)).toBe(true)
})

it.each([
  ["a mistake of the shop", new TypeError("undefined is not an object (evaluating 'navigator.connection.type')")],
  ["an error of the server", new Error("An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details.")],
  ["React's short form", new Error("Minified React error #418; visit https://react.dev/errors/418 for the full message")],
  ["something thrown that is no error", "Load failed" as unknown as Error],
])("%s is shown at once", (_what, error) => {
  expect(cutOff(error)).toBe(false)
})

// The 3 seconds are a delay: with "reduce motion" the stylesheet shortens every duration, never a delay.
it("the page is empty for 3 seconds, with reduced motion too", () => {
  const css = fs.readFileSync(path.join(process.cwd(), "src/styles/globals.css"), "utf8")
  expect(css).toMatch(/@keyframes rf-cut-off \{\s*from,\s*to \{\s*visibility: hidden;/)
  expect(css).toMatch(/\.rf-cut-off \{\s*animation: rf-cut-off 1ms 3s backwards;\s*\}/)
  expect(css).not.toMatch(/animation-delay:[^;]*!important/)
})

it.each([
  ["came back with the error page of a part it lost while it was being left", true, "rf-cut-off", 1],
  ["came back whole", true, "", 0],
  ["is shown for the first time", false, "rf-cut-off", 0],
])("a page that %s", (_page, persisted, className, loadedAgain) => {
  const reload = jest.fn()
  new Function("location", CUT_OFF_BOOT)({ reload })
  document.body.innerHTML = `<div class="${className}">This page could not be loaded.</div>`
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }))
  expect(reload).toHaveBeenCalledTimes(loadedAgain)
})
