/** @jest-environment jsdom */
import { LEGAL_PAGES } from "@lib/content/legal"
import { act } from "react"
import { createRoot } from "react-dom/client"
import Terms from "../index"

jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }) }))

it("names the button and leads to the shop's own legal pages, each under its name and in a new tab", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement("div")
  const root = createRoot(host)
  await act(async () => root.render(<Terms verb="Place order" />))
  expect(host.textContent).toContain("By clicking Place order, you confirm")
  const links = Array.from(host.querySelectorAll("a"))
  expect(links.map((link) => [link.getAttribute("href"), link.firstChild?.textContent])).toEqual(
    ["terms", "shipping-returns", "privacy"].map((slug) => [`/us/legal/${slug}`, LEGAL_PAGES.find((page) => page.slug === slug)?.label])
  )
  for (const link of links) {
    // A press on it must not cost what was typed.
    expect(link.target).toBe("_blank")
    expect(link.textContent).toMatch(/ \(opens in a new tab\)$/)
  }
  await act(async () => root.unmount())
})
