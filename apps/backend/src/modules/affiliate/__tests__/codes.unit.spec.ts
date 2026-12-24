import { cleanCode, codeKey, randomCode } from "../lib/codes"
import { normaliseEmail } from "../lib/emails"

describe("referral codes", () => {
  it("accepts URL-safe codes and trims them", () => {
    expect(cleanCode("  Spring-2026 ")).toBe("Spring-2026")
    expect(cleanCode("A_b-9")).toBe("A_b-9")
  })

  it("refuses codes that are too short, too long or not URL-safe", () => {
    for (const bad of ["ab", "a".repeat(33), "has space", "semi;colon", "-lead", "émile", "a/b", "q?x=1", "", null, 5]) {
      expect(cleanCode(bad as never)).toBeNull()
    }
  })

  it("is case-insensitive: two spellings share one key", () => {
    expect(codeKey("SPRING")).toBe(codeKey("spring"))
    expect(codeKey("Spring")).toBe("spring")
  })

  it("generates valid codes without look-alike characters", () => {
    const code = randomCode()
    expect(cleanCode(code)).toBe(code)
    expect(code).not.toMatch(/[0O1IL]/)
  })
})

describe("normaliseEmail", () => {
  it("lower-cases and trims", () => {
    expect(normaliseEmail("  Bob@Example.COM ")).toBe("bob@example.com")
  })
  it("drops +tags and ignores Gmail dots", () => {
    expect(normaliseEmail("b.o.b+shop@gmail.com")).toBe("bob@gmail.com")
    expect(normaliseEmail("bob@googlemail.com")).toBe("bob@gmail.com")
    expect(normaliseEmail("b.ob+x@example.com")).toBe("b.ob@example.com")
  })
  it("returns null for junk", () => {
    expect(normaliseEmail("nope")).toBeNull()
    expect(normaliseEmail("@x.com")).toBeNull()
    expect(normaliseEmail(undefined)).toBeNull()
  })
})
