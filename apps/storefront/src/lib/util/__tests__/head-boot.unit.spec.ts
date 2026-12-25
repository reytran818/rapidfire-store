/** @jest-environment jsdom */
import fs from "node:fs"
import path from "node:path"

import { HEAD_BOOT } from "@lib/util/head-boot"

const html = document.documentElement

// The parts have their own tests. This one runs them as the browser gets them, in one script.
it("runs every part of the script in the head", () => {
  jest.useFakeTimers()
  document.cookie = "rf_si=1"
  localStorage.setItem("rf_theme", "dark")
  document.body.innerHTML = '<button id="age-gate-confirm">I am 21 or older</button><button id="add">Add to cart</button>'
  const noticed: string[] = []
  Object.assign(HTMLElement.prototype, { animate(this: HTMLElement) { noticed.push(this.id); return { cancel: jest.fn() } } })

  new Function(HEAD_BOOT)()
  expect(html.dataset.ageGate).toBe("pending")
  expect(html.hasAttribute("data-signed-in")).toBe(true)
  expect(html.dataset.theme).toBe("dark")

  document.getElementById("age-gate-confirm")!.click()
  expect(html.dataset.ageGate).toBe("ok")

  document.getElementById("add")!.click()
  jest.advanceTimersByTime(10)
  expect(noticed).toEqual(["add"])
})

it("is in the head of the root layout", () => {
  expect(fs.readFileSync(path.join(__dirname, "../../../app/layout.tsx"), "utf8")).toContain("<script dangerouslySetInnerHTML={{ __html: HEAD_BOOT }} />")
})
