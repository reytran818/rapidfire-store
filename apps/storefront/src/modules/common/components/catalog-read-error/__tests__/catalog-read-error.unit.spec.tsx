/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import CatalogReadError from "../index"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const refresh = jest.fn()
jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }))

it("says plainly that the page could not be loaded and renders it again on Try again", () => {
  const reset = jest.fn()
  const host = document.createElement("div")
  document.body.appendChild(host)
  act(() => { createRoot(host).render(<CatalogReadError what="This product" reset={reset} />) })
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("This product could not be loaded. Please try again in a moment.")
  expect(host.querySelector("h1")?.textContent).toBe("Not available right now.")
  const button = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Try again")!
  act(() => { button.click() })
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(reset).toHaveBeenCalledTimes(1)
})
