import { parseAccountInput, SECRET_REFUSAL } from "../account-input"

const ok = { title: "UPS main", carrier: "UPS" }

describe("shipping account input", () => {
  it("accepts a title, carrier, nickname, last 4 and notes", () => {
    const parsed = parseAccountInput({ ...ok, nickname: "Daily pickups", reference: "1234", notes: "Used for LA orders", status: "active" }, "create")
    expect(parsed).toEqual({ ok: true, value: { title: "UPS main", carrier: "UPS", nickname: "Daily pickups", reference: "1234", notes: "Used for LA orders", status: "active" } })
  })

  it("requires a title and a carrier on create, trims and defaults the status", () => {
    expect(parseAccountInput({ carrier: "UPS" }, "create")).toMatchObject({ ok: false })
    expect(parseAccountInput({ title: "  ", carrier: "UPS" }, "create")).toMatchObject({ ok: false })
    expect(parseAccountInput({ title: "x" }, "create")).toMatchObject({ ok: false })
    expect(parseAccountInput({ title: "  UPS main ", carrier: " UPS " }, "create")).toEqual({ ok: true, value: { title: "UPS main", carrier: "UPS", nickname: null, reference: null, notes: null, status: "active" } })
  })

  it("allows a partial update", () => {
    expect(parseAccountInput({ status: "paused" }, "update")).toEqual({ ok: true, value: { status: "paused" } })
    expect(parseAccountInput({ status: "gone" }, "update")).toMatchObject({ ok: false })
  })

  it("refuses unknown fields such as a password or API key field", () => {
    for (const key of ["password", "api_key", "account_number", "secret"]) {
      const result = parseAccountInput({ ...ok, [key]: "x" }, "create")
      expect(result).toMatchObject({ ok: false })
    }
  })

  it("refuses full account numbers, keys and passwords in any text field", () => {
    const bad = [
      { reference: "123456789" },
      { reference: "1234 5678 9012" },
      { reference: "ACCT-0045-6789" },
      { notes: "password: hunter2hunter" },
      { notes: "pw is abc" },
      { nickname: "api key sk_live_abcdefghijklmnop" },
      { notes: "token AKIAABCDEFGHIJKLMNOP1234" },
      { title: "UPS 987654321" },
      { notes: "login: shipping / Secr3tPass!" },
      { reference: "a".repeat(41) },
    ]
    for (const patch of bad) {
      const result = parseAccountInput({ ...ok, ...patch }, "create")
      expect(result).toEqual({ ok: false, message: SECRET_REFUSAL })
    }
  })

  it("allows an internal label as the reference", () => {
    expect(parseAccountInput({ ...ok, reference: "LA shop label" }, "create")).toMatchObject({ ok: true })
    expect(parseAccountInput({ ...ok, reference: "...1234" }, "create")).toMatchObject({ ok: true, value: { reference: "1234" } })
  })
})
