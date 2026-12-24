import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import DeliveryStatus from "../index"

jest.mock("@lib/data/delivery", () => ({ getOrderDelivery: jest.fn() }))

// The visual timeline must never promote an unpaid or unshipped order.
const render = (paid: boolean, out: boolean, delivered: boolean) =>
  renderToStaticMarkup(
    React.createElement(DeliveryStatus, {
      orderId: "order_presentation",
      initialData: {
        delivery: {
          start: "2030-01-01T18:00:00Z",
          end: "2030-01-01T19:00:00Z",
          day: "2030-01-01",
          label: "Recorded window",
        },
        timeline: { placed: "2030-01-01", paid, out, delivered },
      },
    })
  )

describe("order timeline presentation preserves recorded status", () => {
  it.each([
    [false, false, false, 1],
    [true, false, false, 2],
    [true, true, false, 3],
    [true, true, true, 4],
  ])("renders paid=%s, out=%s, delivered=%s honestly", (paid, out, delivered, completed) => {
    const html = render(paid, out, delivered)
    expect(html.match(/original-step-complete/g)).toHaveLength(completed)
    expect(html).toContain(`Paid: ${paid ? "Complete" : "Pending"}`)
    expect(html).toContain(`Out for delivery: ${out ? "Complete" : "Pending"}`)
    expect(html).toContain(`Delivered: ${delivered ? "Complete" : "Pending"}`)
    expect(html).toContain('aria-label="Order progress"')
  })
})
