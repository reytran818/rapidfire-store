import { staffLabel } from "../alerts"

const scopeWith = (data: unknown[] | Error) => ({
  resolve: () => ({ graph: async () => { if (data instanceof Error) throw data; return { data } } }),
}) as never

describe("how a security alert names a staff member", () => {
  it("uses the name and the email", async () => {
    expect(await staffLabel(scopeWith([{ id: "user_1", first_name: "Sam", last_name: "Lee", email: "sam@example.com" }]), "user_1")).toBe("Sam Lee (sam@example.com)")
  })
  it("falls back to the email, then to a plain phrase, never the raw id", async () => {
    expect(await staffLabel(scopeWith([{ id: "user_1", first_name: null, last_name: "", email: "sam@example.com" }]), "user_1")).toBe("sam@example.com")
    expect(await staffLabel(scopeWith([{ id: "user_1" }]), "user_1")).toBe("a staff member")
    expect(await staffLabel(scopeWith([]), "user_1")).toBe("a staff member")
    expect(await staffLabel(scopeWith([{ id: "other", email: "x@example.com" }]), "user_1")).toBe("a staff member")
    expect(await staffLabel(scopeWith(new Error("db down")), "user_1")).toBe("a staff member")
    expect(await staffLabel(scopeWith([]), null)).toBe("a staff member")
  })
})
