import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import DeliveryWindow from "../index"

jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}))
jest.mock("@lib/data/delivery", () => ({ getDeliveryWindows: jest.fn() }))
jest.mock("@lib/bag/actions", () => ({ selectDeliveryWindow: jest.fn() }))
jest.mock(
  "@modules/common/components/localized-client-link",
  () =>
    function MockLocalizedClientLink(props: React.ComponentProps<"a">) {
      return React.createElement("a", props)
    },
)

it.each([true, false])(
  "shows recorded payment recovery without offering reselection, snapshot: %s",
  (snapshot) => {
    const window = {
      start: "2030-01-01T18:00:00Z",
      end: "2030-01-01T19:00:00Z",
      day: "2030-01-01",
      label: "Recorded test window",
    }
    const html = renderToStaticMarkup(
      React.createElement(DeliveryWindow, {
        stepNumber: 2,
        cartId: "cart_a",
        hasAddress: true,
        availability: {
          enabled: true,
          payment_recovery: true,
          windows: [window],
          selected: snapshot ? window : null,
          message: null,
        },
      }),
    )
    expect(html).toContain("payment status before continuing")
    expect(html).not.toContain("Reserve delivery window")
    expect(html).not.toContain("Held for 15 minutes")
    if (snapshot) expect(html).toContain("Recorded test window")
    else expect(html).toContain("staff review")
  },
)

it.each(["reselection", "renewal"])(
  "keeps safe %s available during payment recovery",
  (mode) => {
    const window = {
      start: "2030-01-01T18:00:00Z",
      end: "2030-01-01T19:00:00Z",
      day: "2030-01-01",
      label: "Recorded test window",
    }
    const html = renderToStaticMarkup(
      React.createElement(DeliveryWindow, {
        stepNumber: 2,
        cartId: "cart_a",
        hasAddress: true,
        availability: {
          enabled: true,
          payment_recovery: true,
          payment_reselection: mode === "reselection",
          payment_renewal: mode === "renewal",
          windows: [
            window,
            { ...window, start: "2030-01-01T19:00:00Z", label: "Other window" },
          ],
          selected: window,
          message: null,
        },
      }),
    )
    expect(html).toContain("Reserve delivery window")
    expect(html).toContain("payment status before continuing")
    expect(html.includes("Other window")).toBe(mode === "reselection")
  },
)

it("requires an available choice when the recorded window has closed", () => {
  const html = renderToStaticMarkup(
    React.createElement(DeliveryWindow, {
      stepNumber: 2,
      cartId: "cart_a",
      hasAddress: true,
      availability: {
        enabled: true,
        payment_recovery: true,
        payment_reselection: true,
        selected: {
          start: "2030-01-01T18:00:00Z",
          end: "2030-01-01T19:00:00Z",
          day: "2030-01-01",
          label: "Closed window",
        },
        windows: [
          {
            start: "2030-01-01T19:00:00Z",
            end: "2030-01-01T20:00:00Z",
            day: "2030-01-01",
            label: "Available window",
          },
        ],
        message: null,
      },
    }),
  )
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reserve delivery window/)
})
