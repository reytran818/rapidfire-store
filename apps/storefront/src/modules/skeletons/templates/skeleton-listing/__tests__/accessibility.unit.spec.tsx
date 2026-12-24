/** @jest-environment jsdom */
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import axe from "axe-core"
import SkeletonListing from ".."

jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))

it("exposes the named loading state without prohibited ARIA attributes", async () => {
  const host = document.createElement("div")
  host.innerHTML = renderToStaticMarkup(<SkeletonListing tiles={2} />)
  document.body.appendChild(host)
  try {
    const result = await axe.run(host, {
      runOnly: { type: "rule", values: ["aria-prohibited-attr"] },
    })
    expect(result.violations).toEqual([])
  } finally {
    host.remove()
  }
})
