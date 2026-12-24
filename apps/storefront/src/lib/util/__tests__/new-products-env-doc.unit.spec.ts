import { readFileSync } from "fs"
import { join } from "path"
import { NEW_PRODUCT_WINDOW_DAYS, newWindowDaysFromEnv } from "../new-products"

// The storefront's optional server variables are listed in `.env.example` (never a secret). `NEW_PRODUCT_WINDOW_DAYS`
// must stay documented there with the same default and range the code enforces.
const template = readFileSync(join(__dirname, "../../../../.env.example"), "utf8")

describe("NEW_PRODUCT_WINDOW_DAYS is documented", () => {
  it("is listed as optional, commented out, with the default the code uses", () => {
    expect(template).toMatch(new RegExp(`^# NEW_PRODUCT_WINDOW_DAYS=${NEW_PRODUCT_WINDOW_DAYS}$`, "m"))
  })

  it("states the accepted range and that it is a server variable", () => {
    expect(template).toMatch(/whole days/i)
    expect(template).toMatch(/1 to 365/)
    expect(template).toMatch(/default 30/i)
    expect(template).toMatch(/server env/i)
  })

  it("the documented default is what the code falls back to for an unset or invalid value", () => {
    expect(newWindowDaysFromEnv(undefined)).toBe(30)
    expect(newWindowDaysFromEnv("0")).toBe(30)
    expect(newWindowDaysFromEnv("366")).toBe(30)
    expect(newWindowDaysFromEnv("14")).toBe(14)
  })
})
