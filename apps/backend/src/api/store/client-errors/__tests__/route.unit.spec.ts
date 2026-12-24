import { POST } from "../route"

const run = async (body: unknown) => {
  const warnings: string[] = []
  const calls: string[] = []
  const res = {
    status: (code: number) => {
      calls.push(`status:${code}`)
      return res
    },
    end: () => calls.push("end"),
  }
  const req = { body, scope: { resolve: () => ({ warn: (m: string) => warnings.push(m) }) } }
  await POST(req as never, res as never)
  return { warnings, calls }
}

describe("POST /store/client-errors", () => {
  const original = process.env.CLIENT_ERROR_REPORTING
  afterEach(() => {
    if (original === undefined) delete process.env.CLIENT_ERROR_REPORTING
    else process.env.CLIENT_ERROR_REPORTING = original
  })

  it("is off by default: 204 and nothing logged", async () => {
    delete process.env.CLIENT_ERROR_REPORTING
    const { warnings, calls } = await run({ message: "boom" })
    expect(calls).toEqual(["status:204", "end"])
    expect(warnings).toEqual([])
  })

  it("when on, logs ONE scrubbed line and drops the same bug seen again within a minute", async () => {
    process.env.CLIENT_ERROR_REPORTING = "true"
    const payload = {
      message: "Failed for a@b.com order 123456789",
      page: "https://shop.example/us/checkout?cart=secret&email=a@b.com",
      source: "/_next/static/chunks/dup-test.js",
      line: 7,
      kind: "error",
    }
    const first = await run(payload)
    expect(first.warnings).toHaveLength(1)
    expect(first.warnings[0]).toContain("[client-error]")
    expect(first.warnings[0]).not.toMatch(/a@b\.com|123456789|secret|cart=/)
    expect(first.warnings[0]).toContain('"page":"/us/checkout"')
    const again = await run(payload)
    expect(again.warnings).toHaveLength(0)
    expect(again.calls).toEqual(["status:204", "end"])
  })

  it("answers 204 for junk when on, and logs nothing", async () => {
    process.env.CLIENT_ERROR_REPORTING = "true"
    for (const body of [null, "x", {}, { message: "" }, [1, 2]]) {
      const { warnings, calls } = await run(body)
      expect(warnings).toEqual([])
      expect(calls).toEqual(["status:204", "end"])
    }
  })
})
