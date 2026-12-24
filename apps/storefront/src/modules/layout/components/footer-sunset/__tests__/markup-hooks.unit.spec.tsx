import fs from "node:fs"
import path from "node:path"
import { JSDOM } from "jsdom"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import FooterSunset from "../index"

const storefront = path.resolve(__dirname, "../../../../../..")
const shell = fs.readFileSync(path.join(storefront, "src/styles/original/shell.css"), "utf8")
// Keep this contract inside the artwork block when other footer styles are appended.
const cssEnd = shell.indexOf("/* End footer sunset */")
if (cssEnd < 0) throw new Error("Missing footer sunset stylesheet boundary")
const css = shell.slice(shell.indexOf("Footer sunset (modules"), cssEnd)

const host = new JSDOM("").window.document.createElement("div")
host.innerHTML = renderToStaticMarkup(<FooterSunset />)
const clouds = (selector: string) => Array.from(host.querySelectorAll(`div.rf-sunset-cloud${selector}`))

/** Attributes the inline initializer sets in the browser; the server markup never carries them. */
const SET_BY_SCRIPT = ["data-live"]

describe("footer sunset: the stylesheet's hooks reach the rendered markup", () => {
  it("renders the side and depth of every cloud layer, so the banks part in opposite directions and the near ones travel further", () => {
    expect(clouds("")).toHaveLength(4)
    expect(clouds('[data-side="left"]')).toHaveLength(2)
    expect(clouds('[data-side="right"]')).toHaveLength(2)
    expect(clouds("[data-near]")).toHaveLength(2)
    expect(clouds('[data-near][data-side="left"]')).toHaveLength(1)
    expect(clouds('[data-near][data-side="right"]')).toHaveLength(1)
    expect(clouds(':not([data-near])[data-side="right"]')).toHaveLength(1)
    // No cloud is left on the default translation by accident: each one names its side.
    expect(clouds(":not([data-side])")).toHaveLength(0)
  })

  it("gives the four cloud groups four different starting translations: opposite signs per side, larger for near", () => {
    const part = (selector: string) => {
      const escaped = selector.replace(/[.[\]"]/g, "\\$&")
      const rule = css.match(new RegExp(`${escaped} \\{[^}]*--rf-sunset-part: (-?[\\d.]+)%`))
      expect(rule).not.toBeNull()
      return Number(rule![1])
    }
    const far = part(".rf-sunset-cloud")
    const farRight = part('.rf-sunset-cloud[data-side="right"]')
    const near = part(".rf-sunset-cloud[data-near]")
    const nearRight = part('.rf-sunset-cloud[data-near][data-side="right"]')
    expect(far).toBeGreaterThan(0)
    expect(farRight).toBe(-far)
    expect(nearRight).toBe(-near)
    expect(near).toBeGreaterThan(far)
  })

  it("drifts the four cloud groups on their own too: opposite directions per side, the near pair further and faster", () => {
    const waft = (selector: string) => {
      const escaped = selector.replace(/[.[\]"]/g, "\\$&")
      const rule = css.match(new RegExp(`\\.rf-sunset\\[data-live\\] ${escaped} \\{[^}]*--sunset-waft: (-?[\\d.]+)%`))
      expect(rule).not.toBeNull()
      return Number(rule![1])
    }
    const far = waft(".rf-sunset-waft")
    const near = waft(".rf-sunset-cloud[data-near] .rf-sunset-waft")
    expect(far).toBeGreaterThan(0)
    expect(waft('.rf-sunset-cloud[data-side="right"] .rf-sunset-waft')).toBe(-far)
    expect(waft('.rf-sunset-cloud[data-near][data-side="right"] .rf-sunset-waft')).toBe(-near)
    expect(near).toBeGreaterThan(far)
    // Each cloud layer holds exactly one drifting drawing, and the near ones loop in less time.
    const seconds = (selector: string) =>
      clouds(selector).map((cloud) => {
        const drawings = cloud.querySelectorAll("svg.rf-sunset-waft")
        expect(drawings).toHaveLength(1)
        return Number(drawings[0].getAttribute("style")?.match(/--sunset-t:([\d.]+)s/)?.[1])
      })
    expect(Math.max(...seconds("[data-near]"))).toBeLessThan(Math.min(...seconds(":not([data-near])")))
  })

  it("matches every attribute selector of the sunset stylesheet against a rendered element", () => {
    const selectors = Array.from(new Set(css.match(/\.rf-sunset[\w-]*(?:\[[^\]]+\])+/g) ?? []))
    expect(selectors.length).toBeGreaterThan(4)
    const unmatched = selectors
      .filter((selector) => !SET_BY_SCRIPT.some((attribute) => selector.includes(`[${attribute}`)))
      .filter((selector) => host.querySelector(selector) === null)
    expect(unmatched).toEqual([])
  })

  it("keeps every data attribute the artwork source writes in the markup (none is dropped by a wrapper component)", () => {
    const source = fs.readFileSync(path.join(__dirname, "../index.tsx"), "utf8")
    const written = Array.from(new Set(Array.from(source.matchAll(/[\s{](data-[a-z-]+)=/g)).map((m) => m[1])))
    expect(written).toEqual(expect.arrayContaining(["data-side", "data-near", "data-soft", "data-fill", "data-phone", "data-kind", "data-part", "data-line", "data-ring"]))
    for (const attribute of written) expect(host.querySelector(`[${attribute}]`)).not.toBeNull()
  })
})
