import { US_STATES, cityLine, usStateCode } from "../address"
import compareAddresses from "../compare-addresses"

describe("US states", () => {
  it("lists the 50 states and DC once each", () => {
    expect(US_STATES).toHaveLength(51)
    expect(new Set(US_STATES.map(([code]) => code)).size).toBe(51)
    expect(new Set(US_STATES.map(([, name]) => name)).size).toBe(51)
    for (const [code] of US_STATES) expect(code).toMatch(/^[A-Z]{2}$/)
  })

  it.each([
    ["CA", "CA"], ["ca", "CA"], [" California ", "CA"], ["VIRGINIA", "VA"], ["new  york", "NY"], ["us-tx", "TX"], ["D.C.", "DC"],
  ])("reads %p as %s", (typed, code) => expect(usStateCode(typed)).toBe(code))

  it.each([undefined, null, "", "TEST", "1", "Davao del Sur", "Cali", "US-"])("knows %p is no state", (typed) => {
    expect(usStateCode(typed)).toBeNull()
  })
})

it("writes the city line like a parcel label, without stray commas when something is missing", () => {
  expect(cityLine({ city: "Los Angeles", province: "CA", postal_code: "90001" })).toBe("Los Angeles, CA 90001")
  expect(cityLine({ city: "Los Angeles", province: null, postal_code: "90001" })).toBe("Los Angeles 90001")
  expect(cityLine({ city: null, province: null, postal_code: null })).toBe("")
  expect(cityLine(undefined)).toBe("")
})

describe("compareAddresses", () => {
  const home = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "Apt 4", company: null, postal_code: "90001", city: "Los Angeles", country_code: "us", province: "California", phone: null }

  it("tells two apartments in one building apart", () => {
    expect(compareAddresses(home, { ...home, address_2: "Apt 5" })).toBe(false)
    expect(compareAddresses(home, { ...home, address_2: "" })).toBe(false)
  })

  it("matches a saved address with the form it filled in", () => {
    expect(compareAddresses(home, { ...home, company: "", phone: undefined, province: "CA" })).toBe(true)
    expect(compareAddresses({ ...home, id: "one" }, { ...home, id: "two" })).toBe(true)
  })

  it.each(["first_name", "last_name", "address_1", "company", "postal_code", "city", "country_code", "province", "phone"])("sees a different %s", (field) => {
    expect(compareAddresses(home, { ...home, [field]: "other" })).toBe(false)
  })
})
