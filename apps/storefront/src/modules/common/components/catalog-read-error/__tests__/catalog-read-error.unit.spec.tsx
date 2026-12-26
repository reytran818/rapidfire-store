/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import CatalogReadError from "../index"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it("says plainly that the page could not be loaded, and Try again loads it anew", () => {
  const host = document.createElement("div")
  act(() => { createRoot(host).render(<CatalogReadError what="This product" error={new Error("the catalog did not answer")} />) })
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("This product could not be loaded. Please try again in a moment.")
  expect(host.querySelector("h1")?.textContent).toBe("Not available right now.")
  const again = host.querySelector("a")!
  expect(again.textContent).toBe("Try again")
  expect(again.getAttribute("href")).toBe("")
})
