import { NextRequest } from "next/server"
import { GET, HEAD } from "../../../app/api/old-site-redirect/route"

it.each(["GET", "HEAD"])("returns a relative permanent Location for an internally rewritten legacy %s", (method) => {
  const handler = method === "HEAD" ? HEAD : GET
  const response = handler(new NextRequest("http://localhost:12051/api/old-site-redirect", {
    method,
    headers: { host: "evil.example.com", "x-rf-old-site-path": "/lobby?utm_source=test&token=discarded" },
  }))
  expect(response.status).toBe(301)
  expect(response.headers.get("location")).toBe("/us?utm_source=test")
})

it.each(["", "//evil.example.com/lobby", "https://evil.example.com/lobby", "/us/account", "/api/email/unsubscribe?t=test"])("refuses forged nonlegacy source %s", (source) => {
  const response = GET(new NextRequest("http://localhost:12051/api/old-site-redirect", { headers: { "x-rf-old-site-path": source } }))
  expect(response.status).toBe(400)
  expect(response.headers.get("location")).toBeNull()
})

it("emits the country-only redirect on the same site without reflecting Host", () => {
  const response = GET(new NextRequest("http://localhost:12051/api/old-site-redirect", {
    headers: { host: "evil.example.com", "x-rf-old-site-path": "/store?sort=price", "x-rf-old-site-country": "us" },
  }))
  expect(response.status).toBe(307)
  expect(response.headers.get("location")).toBe("/us/store?sort=price")
})

it.each(["evil.example.com", "//evil.example.com", "us/checkout"])("refuses forged country %s", (country) => {
  const response = GET(new NextRequest("http://localhost:12051/api/old-site-redirect", {
    headers: { "x-rf-old-site-path": "/store", "x-rf-old-site-country": country },
  }))
  expect(response.status).toBe(400)
  expect(response.headers.get("location")).toBeNull()
})


it.each([...jest.requireActual("../../seo/site").PRIVATE_SEGMENTS, "orders", "cashapp", "crypto"])("refuses private %s even with a forged country rewrite", (segment: string) => {
  for (const [method, source] of ["GET", "HEAD"].flatMap((method) => ["", "/usa", "/not-a-country"].map((prefix) => [method, `${prefix}/${segment}?token=test`]))) {
    const handler = method === "HEAD" ? HEAD : GET
    const response = handler(new NextRequest("http://localhost:12051/api/old-site-redirect", {
      method, headers: { "x-rf-old-site-path": source, "x-rf-old-site-country": "us" },
    }))
    expect(response.status).toBe(400)
    expect(response.headers.get("location")).toBeNull()
  }
})


it.each(["GET", "HEAD"])("returns the final relative collection fallback for rewritten %s", (method) => {
  for (const source of ["/collections/example", "/us/collections/example"]) {
    const handler = method === "HEAD" ? HEAD : GET
    const response = handler(new NextRequest("http://localhost:12051/api/old-site-redirect", {
      method, headers: { host: "evil.example.com", "x-rf-old-site-path": `${source}?utm_source=test&sort=price`, "x-rf-old-site-country": "us" },
    }))
    expect(response.status).toBe(301)
    expect(response.headers.get("location")).toBe("/us/store?utm_source=test")
  }
})
