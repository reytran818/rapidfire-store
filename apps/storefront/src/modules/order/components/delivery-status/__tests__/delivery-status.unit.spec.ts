import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import DeliveryStatus from "../index"

jest.mock("@lib/data/delivery", () => ({ getOrderDelivery: jest.fn() }))

describe("delivery status server rendering", () => {
  it("shows the recorded window and honest payment state before hydration", () => {
    const html = renderToStaticMarkup(
      React.createElement(DeliveryStatus, {
        orderId: "order_a",
        initialData: {
          delivery: {
            start: "2030-01-01T18:00:00Z",
            end: "2030-01-01T19:00:00Z",
            day: "2030-01-01",
            label: "Test window",
          },
          timeline: {
            placed: "2030-01-01",
            paid: false,
            out: false,
            delivered: false,
          },
        },
      }),
    )
    expect(html).toContain("Test window")
    expect(html).toContain("Paid: Pending")
  })
  it("renders no new surface for an order without delivery settings", () => {
    expect(
      renderToStaticMarkup(
        React.createElement(DeliveryStatus, {
          orderId: "order_a",
          initialData: { delivery: null, timeline: null },
        }),
      ),
    ).toBe("")
  })
})
