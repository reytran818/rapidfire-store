import { withLabCertified } from "../certified-rows"

describe("withLabCertified", () => {
  it("marks a row certified when the AI reader stamped it coa_ai", () => {
    const [row] = withLabCertified([{ id: "sp_1", data_source: "coa_ai" }], {})
    expect(row.lab_certified).toBe(true)
  })

  it("never certifies a hand edit or bulk upload, even with a link and a date", () => {
    const [manual] = withLabCertified([{ id: "sp_1", data_source: "manual", coa_url: "https://lab.example.com/c.pdf", lab_tested_at: "2026-09-01" }], {})
    const [bulk] = withLabCertified([{ id: "sp_2", data_source: "bulk_upload", coa_url: "https://lab.example.com/c.pdf", lab_tested_at: "2026-09-01" }], {})
    expect(manual.lab_certified).toBe(false)
    expect(bulk.lab_certified).toBe(false)
  })

  it("certifies a row with no source only when it has both a link and a test date", () => {
    const [both] = withLabCertified([{ id: "sp_1", data_source: null, coa_url: "https://lab.example.com/c.pdf", lab_tested_at: "2026-09-01" }], {})
    const [linkOnly] = withLabCertified([{ id: "sp_2", data_source: null, coa_url: "https://lab.example.com/c.pdf" }], {})
    expect(both.lab_certified).toBe(true)
    expect(linkOnly.lab_certified).toBe(false)
  })

  it("reads the stored facts for a partial update, so a changed date alone keeps the stored source", () => {
    const existing = { sp_1: { id: "sp_1", data_source: "coa_ai", coa_url: "https://lab.example.com/c.pdf", lab_tested_at: "2026-09-01" } }
    const [row] = withLabCertified([{ id: "sp_1", lab_tested_at: "2026-09-02" }], existing)
    expect(row.lab_certified).toBe(true)
  })

  it("leaves a row alone when it writes no certificate fact", () => {
    const [row] = withLabCertified([{ id: "sp_1", effects: ["relaxed"] }], {})
    expect(row).toEqual({ id: "sp_1", effects: ["relaxed"] })
  })

  it("does not overwrite an explicit lab_certified value", () => {
    const [row] = withLabCertified([{ id: "sp_1", data_source: "manual", lab_certified: true }], {})
    expect(row.lab_certified).toBe(true)
  })

  it("does not mutate its input", () => {
    const input = { id: "sp_1", data_source: "coa_ai" }
    withLabCertified([input], {})
    expect(input).toEqual({ id: "sp_1", data_source: "coa_ai" })
  })
})
