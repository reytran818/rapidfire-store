import { summariseCspReport } from "../csp-report"

describe("summariseCspReport", () => {
  it("keeps the directive, the blocked ORIGIN and the page PATH only", () => {
    const out = summariseCspReport({
      "csp-report": {
        "document-uri": "https://shop.example.com/us/checkout?cart=abc&email=a@b.com#x",
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://evil.example.net/steal.js?token=secret",
        disposition: "report",
      },
    })
    expect(out).toEqual([{ directive: "script-src-elem", blocked: "https://evil.example.net", page: "/us/checkout", disposition: "report" }])
    expect(JSON.stringify(out)).not.toMatch(/secret|a@b\.com|cart=/)
  })

  it("keeps the code of an order transfer and the id of an order out of the log", () => {
    const page = (path: string) => summariseCspReport({ "csp-report": { "effective-directive": "img-src", "document-uri": `https://x.test${path}` } })[0].page
    expect(page("/us/order/order_01ABCDEFGH/transfer/f3b9-secret_code/accept")).toBe("/us/order/:id/transfer/:code/accept")
    expect(page("/us/order/order_01ABCDEFGH/transfer/order_01SECRETCODE")).toBe("/us/order/:id/transfer/:code")
    expect(page("/us/order/order_01ABCDEFGH/confirmed")).toBe("/us/order/:id/confirmed")
    expect(page(`/us/order/order_01ABCDEFGH/transfer/${"s".repeat(400)}`)).toBe("/us/order/:id/transfer/:code")
    expect(page("/us/products/blue-dream")).toBe("/us/products/blue-dream")
  })

  it("reads the Reporting API shape and special blocked values", () => {
    const out = summariseCspReport([
      { type: "csp-violation", body: { documentURL: "https://x.test/us", effectiveDirective: "script-src", blockedURL: "inline", disposition: "enforce" } },
    ])
    expect(out[0]).toMatchObject({ directive: "script-src", blocked: "inline", page: "/us", disposition: "enforce" })
  })

  it("ignores garbage and caps the number of reports", () => {
    expect(summariseCspReport(null)).toEqual([])
    expect(summariseCspReport("x")).toEqual([])
    expect(summariseCspReport({})).toEqual([])
    const many = Array.from({ length: 20 }, () => ({ "csp-report": { "effective-directive": "img-src", "blocked-uri": "data" } }))
    expect(summariseCspReport(many)).toHaveLength(5)
  })

  it("accepts only real directive names and strips control characters", () => {
    const bad = ["Script-Src", "script src", "script-src\nINJECT", "<script>", "x".repeat(80), "script_src", ""]
    for (const directive of bad) {
      expect(summariseCspReport({ "csp-report": { "effective-directive": directive, "blocked-uri": "inline" } })).toEqual([])
    }
    const [v] = summariseCspReport({ "csp-report": { "effective-directive": "img-src", "blocked-uri": "https://x.test/a\u0007b", "document-uri": "https://x.test/us\u0000", disposition: "weird\nvalue" } })
    expect(v.directive).toBe("img-src")
    expect(v.disposition).toBe("unknown")
    // eslint-disable-next-line no-control-regex
    expect(JSON.stringify(v)).not.toMatch(/[\u0000-\u001f]/)
  })
})
