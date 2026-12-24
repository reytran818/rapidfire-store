import fs from "fs"
import path from "path"

const dir = path.join(__dirname, "..")
const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf8")

// Tier rails (and the carousel they bring) are only used by tiered category pages. The plain browser that the store
// and brand pages ship must not import them, or every brand page pays for a carousel it never renders.
it("keeps the tier rails out of the plain catalog browser", () => {
  expect(read("index.tsx")).not.toMatch(/import (?!type )[^\n]*from "\.\/tier-sections"/)
})

it("gives category pages a tiered browser that supplies the tier rails", () => {
  const tiered = read("tiered.tsx")
  expect(tiered).toMatch(/^"use client"/)
  expect(tiered).toMatch(/import TierSections from "\.\/tier-sections"/)
  expect(tiered).toMatch(/tierRails=\{TierSections\}/)
  const template = fs.readFileSync(path.join(__dirname, "../../../../categories/templates/index.tsx"), "utf8")
  expect(template).toMatch(/@modules\/store\/components\/catalog-browser\/tiered"/)
})
