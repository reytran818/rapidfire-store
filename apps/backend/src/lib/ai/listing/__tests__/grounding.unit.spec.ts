import { checkCopy } from "../compliance"
import { checkGrounding, numbersIn } from "../grounding"

const facts = { title: "Moon Melon", sizes: ["1 g", "3 units"], package_size: "5-pack, 2.5 g", photos: [{ photo: 1 }] }

describe("number grounding: every number must appear in the facts", () => {
  it("canonicalises numbers", () => {
    expect(numbersIn("3.50 g, 1,000 pieces and 7")).toEqual(["3.5", "1000", "7"])
  })

  it("accepts numbers that are in the facts", () => {
    expect(checkGrounding("A 5-pack holding 2.5 g. Also sold as 3 units.", facts)).toEqual({
      ok: true,
      unknown_numbers: [],
      number_words: [],
    })
  })

  it("catches an invented number", () => {
    const result = checkGrounding("Each pre-roll weighs 0.5 g.", facts)
    expect(result.ok).toBe(false)
    expect(result.unknown_numbers).toEqual(["0.5"])
  })

  it("catches spelled-out quantities unless the facts contain the word", () => {
    expect(checkGrounding("A pack of five.", facts).number_words).toEqual(["five"])
    expect(checkGrounding("Half an ounce.", facts).number_words).toEqual(["half"])
    expect(checkGrounding("Double Up is listed.", { title: "Double Up" }).ok).toBe(true)
  })

  it("blocks invented numbers in model copy and flags them in staff copy", () => {
    const model = checkCopy("Each pre-roll weighs 0.5 g.", "description", { facts, names: [], source: "model" })
    expect(model.find((v) => v.rule === "ungrounded_number")?.severity).toBe("block")
    const staff = checkCopy("Each pre-roll weighs 0.5 g.", "description", { facts, names: [], source: "staff" })
    expect(staff.find((v) => v.rule === "ungrounded_number")?.severity).toBe("flag")
  })

  it("numbers inside the (once-masked) title do not count, but the title does not ground them elsewhere", () => {
    const v = checkCopy("Gelato 41 is a flower.", "description", { facts: { title: "Gelato 41" }, names: [], title: "Gelato 41", source: "model" })
    expect(v).toEqual([])
    const again = checkCopy("Gelato 41 is a flower. It is number 41.", "description", { facts: { title: "Gelato 41" }, names: [], title: "Gelato 41", source: "model" })
    expect(again.map((x) => x.rule)).toContain("ungrounded_number")
  })
})
