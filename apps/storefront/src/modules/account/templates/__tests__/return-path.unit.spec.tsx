import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import LoginTemplate from "../login-template"

let pathname = "/us/account/orders"
jest.mock("next/navigation", () => ({ usePathname: () => pathname, useSearchParams: () => new URLSearchParams() }))
jest.mock("@modules/account/components/login", () => ({ __esModule: true, default: ({ social }: { social: { returnTo: string } }) => <span data-return-to={social.returnTo} /> }))
jest.mock("@modules/account/components/register", () => () => null)
jest.mock("@modules/account/components/claim-account", () => () => null)

it.each(["orders", "profile", "addresses", "email-preferences", "affiliate", "orders/details/unavailable"])("returns social sign-in to the requested %s screen", (route) => {
  pathname = `/us/account/${route}`
  const html = renderToStaticMarkup(<LoginTemplate countryCode="us" providers={{ google: false, apple: false }} pendingLink={null} socialError={null} returnTo="/us/account" />)
  expect(html).toContain(`data-return-to="${pathname}"`)
})
it("refuses an off-site return destination on the account entry", () => {
  pathname = "/us/account"
  const html = renderToStaticMarkup(<LoginTemplate countryCode="us" providers={{ google: false, apple: false }} pendingLink={null} socialError={null} returnTo="//example.com" />)
  expect(html).toContain('data-return-to="/us/account"')
})
