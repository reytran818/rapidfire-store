/** @jest-environment jsdom */
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import AboutLoading from "../../../../app/[countryCode]/(main)/about/loading"
import AccountLoading from "../../../../app/[countryCode]/(main)/account/(portal)/loading"
import DashboardLoading from "../../../../app/[countryCode]/(main)/account/(portal)/@dashboard/loading"
import HelpLoading from "../../../../app/[countryCode]/(main)/help/loading"
import LegalLoading from "../../../../app/[countryCode]/(main)/legal/[slug]/loading"
import MainLoading from "../../../../app/[countryCode]/(main)/loading"
import SkeletonCartPage from "../skeleton-cart-page"
import SkeletonOrderConfirmed from "../skeleton-order-confirmed"

jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))

it.each([
  [AccountLoading, "Loading your account"],
  [DashboardLoading, "Loading your account"],
  [SkeletonCartPage, "Loading your cart"],
  [MainLoading, "Loading page"],
  [AboutLoading, "Loading About"],
  [HelpLoading, "Loading Help and FAQ"],
  [LegalLoading, "Loading policy"],
  [SkeletonOrderConfirmed, "Loading your order"],
] as const)("announces one named status and hides the skeleton", (Loading, label) => {
  const host = document.createElement("div")
  host.innerHTML = renderToStaticMarkup(<Loading />)
  const statuses = host.querySelectorAll('[role="status"]')
  expect(statuses).toHaveLength(1)
  expect(statuses[0].textContent).toBe(label)
  expect(statuses[0].closest('[aria-hidden="true"]')).toBeNull()
  expect(host.querySelector('[aria-hidden="true"]')).not.toBeNull()
})

it.each([MainLoading, AboutLoading, HelpLoading, LegalLoading])("keeps reading fallbacks free of catalog rails, hero media and controls", (Loading) => {
  const host = document.createElement("div")
  host.innerHTML = renderToStaticMarkup(<Loading />)

  expect(host.querySelector("ul, img, video, .aspect-video, a, button, summary")).toBeNull()
})

// While a page streams, the footer must not paint inside the first view and then jump when the content swaps in
// (measured CLS 0.68 on home and brand pages with a short fallback).
it("reserves at least one viewport of height in the shared main fallback, so the footer stays below the fold", () => {
  const host = document.createElement("div")
  host.innerHTML = renderToStaticMarkup(<MainLoading />)
  expect((host.firstElementChild as HTMLElement).className).toMatch(/(^|\s)min-h-screen(\s|$)/)
})
