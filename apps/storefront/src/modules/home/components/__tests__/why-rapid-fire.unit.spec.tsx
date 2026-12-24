/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 */
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

jest.mock("@modules/common/components/localized-client-link", () => {
  return function Link({ children, href, ...props }: React.PropsWithChildren<React.AnchorHTMLAttributes<HTMLAnchorElement>>) {
    return <a href={href} {...props}>{children}</a>
  }
})

import WhyRapidFire from "../why-rapid-fire"

// Approved live-store Section A, transcribed verbatim on 2026-12-03.
// Keep independent of the component so copy changes cannot silently update this contract.
const paragraphs = [
  "For over 10 years, we've done one thing really well: finding incredible cannabis.",
  "With only organic growth and zero marketing spend to date, our selective curation has earned us a 90% customer retention rate in one of the toughest markets in the country.",
  "Now we're bringing that same legendary menu straight to your doorstep.",
  "Rapid Fire is a members-only club built by growers, curators, product testers, and unapologetic quality snobs. We partner with elite farms, including Cannabis Cup and Zalympix winners, but only the best batches make the menu.",
  "From cultivation to delivery, every process has been dialed in to ensure true farm-freshness.",
  "Our goal is simple:",
  "Premium cannabis. Fair prices. Zero compromises.",
  "Welcome to Rapid Fire, your plug's worst nightmare.",
]

it("renders only the exact approved Section A in reading order, without client rendering", () => {
  document.body.innerHTML = renderToStaticMarkup(<WhyRapidFire />)
  const section = document.querySelector("section")!
  expect(section.getAttribute("data-rf-accent")).toBe("section")
  expect(section.querySelector("h2")?.textContent).toBe("The standard behind the menu.")
  expect(document.getElementById(section.getAttribute("aria-labelledby")!)?.tagName).toBe("H2")
  expect(Array.from(section.querySelectorAll("p"), p => p.textContent)).toEqual([
    "Why Rapid Fire",
    ...paragraphs,
  ])
  const links = section.querySelectorAll("a")
  expect(links).toHaveLength(1)
  expect(links[0].textContent).toBe("Shop now")
  expect(links[0].getAttribute("href")).toBe("/store")
  expect(section.textContent).not.toContain("Why It Lands")
  expect(section.querySelectorAll("script, img, video, canvas")).toHaveLength(0)
})
