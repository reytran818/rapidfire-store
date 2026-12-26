import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import LoginTemplate from "../login-template"

let pathname = "/us/account/orders"
jest.mock("next/navigation", () => ({ usePathname: () => pathname, useSearchParams: () => new URLSearchParams() }))
jest.mock("@modules/account/components/login", () => ({ __esModule: true, default: ({ social, from }: { social: { returnTo: string }; from?: string }) => <span data-return-to={social.returnTo} data-from={from} /> }))
jest.mock("@modules/account/components/register", () => () => null)
jest.mock("@modules/account/components/claim-account", () => () => null)

it.each(["orders", "profile", "addresses", "email-preferences", "affiliate", "orders/details/unavailable"])("returns social sign-in to the requested %s screen", (route) => {
  pathname = `/us/account/${route}`
  const html = renderToStaticMarkup(<LoginTemplate countryCode="us" providers={{ google: false, apple: false }} pendingLink={null} socialError={null} returnTo="/us/account" />)
  expect(html).toContain(`data-return-to="${pathname}"`)
})
const entry = (returnTo: string) => {
  pathname = "/us/account"
  return renderToStaticMarkup(<LoginTemplate countryCode="us" providers={{ google: false, apple: false }} pendingLink={null} socialError={null} returnTo={returnTo} />)
}
it.each(["//example.com", "https://example.com/us/", "/us/..//example.com", "/us/%2e%2e%2f%2fexample.com", "/\\example.com"])("refuses the off-site return destination %s on the account entry", (returnTo) => {
  expect(entry(returnTo)).toContain('data-return-to="/us/account"')
})
it("tells the sign-in form which page asked for the sign-in, unless it is this one", () => {
  expect(entry("/us/checkout")).toContain('data-from="/us/checkout"')
  expect(entry("/us/account")).not.toContain("data-from")
})
