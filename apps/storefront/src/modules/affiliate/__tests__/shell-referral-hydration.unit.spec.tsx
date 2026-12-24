/** @jest-environment jsdom */
// React error 418 with a populated cart: the server renders the shell with no cart (the catalog HTML holds no bag), but
// the bag can arrive from /api/shell before this component's Suspense boundary hydrates. Its first client render must
// still be the server's output (nothing); the capture mounts right after hydration.
import React, { act, Suspense } from "react"
import { renderToString } from "react-dom/server"
jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))
import { hydrateRoot } from "react-dom/client"

let cart: { id: string } | null = null
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({ cart }) }))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams() }))
jest.mock("next/dynamic", () => () =>
  function CaptureStub(props: { cartId: string | null }) {
    return <span data-capture={props.cartId ?? ""} />
  }
)

import ShellReferralCapture from "../shell-referral-capture"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it("hydrates as the server rendered it even when the cart is already known, then mounts the capture", async () => {
  const tree = (
    <div id="shell">
      <Suspense fallback={null}>
        <ShellReferralCapture />
      </Suspense>
    </div>
  )
  cart = null
  const html = renderToString(tree)
  const host = document.createElement("div")
  host.innerHTML = html
  document.body.appendChild(host)

  cart = { id: "cart_1" }
  const errors: unknown[] = []
  await act(async () => {
    hydrateRoot(host, tree, { onRecoverableError: (e) => errors.push(e) })
  })
  expect(errors).toEqual([])
  expect(host.querySelector("[data-capture]")?.getAttribute("data-capture")).toBe("cart_1")
})
