/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import LastGood from ".."

it("keeps the newest page that was good while a read fails, with what was typed on it", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement("div"), root = createRoot(host)
  const show = (text: string, failed = false) => {
    act(() => root.render(<LastGood failed={failed}>{failed ? <b>{text}</b> : <p>{text} <input /></p>}</LastGood>))
    return host.textContent!.trim()
  }
  // Never good: the page says what is wrong.
  expect(show("We could not load your cart", true)).toBe("We could not load your cart")
  expect(show("Total $10")).toBe("Total $10")
  host.querySelector("input")!.value = "ana@example.com"
  expect(show("Total $20")).toBe("Total $20")
  expect(show("We could not load your cart", true)).toBe("Total $20")
  expect(show("We could not load your cart", true)).toBe("Total $20")
  expect(show("Total $30")).toBe("Total $30")
  expect(host.querySelector("input")!.value).toBe("ana@example.com")
  act(() => root.unmount())
})
