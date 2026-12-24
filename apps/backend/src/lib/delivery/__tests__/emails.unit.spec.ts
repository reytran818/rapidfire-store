import { renderDeliveryUpdate } from "../../../modules/email/templates/delivery-update"
import { deliveryBlocks } from "../../../modules/email/templates/order-parts"
import { buildOrderView } from "../../email/order-view"
import { config, rawOrder } from "../../email/__tests__/fakes"

const brand = {
  storefrontUrl: "https://example.com",
  supportEmail: null,
  complianceFooter: "",
}
describe("delivery emails", () => {
  it("shows the server-recorded window in confirmation delivery blocks", () => {
    const view = buildOrderView(
      { ...rawOrder(), delivery_window: "Monday, 1:00 PM to 2:00 PM PDT" },
      config(),
    )
    expect(JSON.stringify(deliveryBlocks(view))).toContain(
      "Monday, 1:00 PM to 2:00 PM PDT",
    )
  })
  it("escapes staff values and includes ETA only when given", () => {
    const mail = renderDeliveryUpdate(
      { displayId: "123", kind: "out", window: "Monday", eta: "<script>" },
      brand,
    )
    expect(mail.subject).toContain("out for delivery")
    expect(mail.text).toContain("ETA: <script>")
    expect(mail.html).not.toContain("<script>")
    expect(
      renderDeliveryUpdate(
        { displayId: "123", kind: "changed", window: "Tuesday", eta: null },
        brand,
      ).text,
    ).not.toContain("ETA:")
  })
})
