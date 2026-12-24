import {
  generateReference,
  generateUniqueReference,
  isValidReference,
  normalizeReference,
  REFERENCE_ALPHABET,
} from "../lib/reference"

describe("payment references", () => {
  it("uses the RF-XXXX format", () => {
    const ref = generateReference()
    expect(ref).toMatch(/^RF-[A-Z0-9]{4}$/)
    expect(isValidReference(ref)).toBe(true)
  })

  it("never uses characters that are easy to misread", () => {
    for (const ambiguous of ["0", "O", "1", "I", "L", "U"]) {
      expect(REFERENCE_ALPHABET).not.toContain(ambiguous)
    }
    expect(new Set(REFERENCE_ALPHABET).size).toBe(REFERENCE_ALPHABET.length)
    const codes = Array.from({ length: 2000 }, () => generateReference().slice(3)).join("")
    expect(codes).not.toMatch(/[01OILU]/)
  })

  it("produces unique references even under many draws", async () => {
    const taken = new Set<string>()
    for (let i = 0; i < 5000; i++) {
      const ref = await generateUniqueReference(async (candidate) => taken.has(candidate))
      expect(taken.has(ref)).toBe(false)
      taken.add(ref)
    }
    expect(taken.size).toBe(5000)
  })

  it("moves to a longer code when the short space is crowded", async () => {
    const draws: number[] = []
    const ref = await generateUniqueReference(async (candidate) => candidate.length === 7, {
      random: (max) => {
        draws.push(max)
        return 0
      },
    })
    expect(ref).toBe("RF-22222")
    expect(isValidReference(ref)).toBe(true)
  })

  it("gives up instead of looping forever", async () => {
    await expect(generateUniqueReference(async () => true, { attemptsPerLength: 2 })).rejects.toThrow(
      "unique"
    )
  })

  it("normalizes what people type", () => {
    expect(normalizeReference("rf-7k2q")).toBe("RF-7K2Q")
    expect(normalizeReference(" RF 7K2Q ")).toBe("RF-7K2Q")
    expect(normalizeReference("7k2q")).toBe("RF-7K2Q")
    expect(normalizeReference("RF-0O1I")).toBeUndefined()
    expect(normalizeReference("hello world")).toBeUndefined()
    expect(isValidReference("RF-7K2")).toBe(false)
    expect(isValidReference(42)).toBe(false)
  })
})
