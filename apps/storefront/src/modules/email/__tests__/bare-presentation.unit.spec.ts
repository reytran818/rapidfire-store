import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import BareLayout from "../../../app/[countryCode]/(bare)/layout"
import ConfirmPanel from "../confirm-panel"
import StockAlertConfirmPanel from "../stock-alert-confirm-panel"
import UnsubscribePanel from "../unsubscribe-panel"

jest.mock("@lib/data/email-preferences", () => ({
  submitConfirmSubscription: jest.fn(),
  submitUnsubscribe: jest.fn(),
}))
jest.mock("@lib/data/stock-alerts", () => ({ submitStockAlertConfirm: jest.fn() }))
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ children, ...props }: React.ComponentProps<"a">) => React.createElement("a", props, children),
}))
jest.mock("next/image", () => ({
  __esModule: true,
  default: (props: React.ComponentProps<"img">) => React.createElement("img", props),
}))

describe("email pages stay bare and require an explicit confirmation", () => {
  it.each([
    [ConfirmPanel, { token: "test-token" }, "Confirm"],
    [StockAlertConfirmPanel, { token: "test-token" }, "Confirm"],
    [UnsubscribePanel, { token: "test-token", email: "this address", alreadyUnsubscribed: false }, "Unsubscribe"],
  ] as const)("keeps its heading and action without a store shell", (Component, props, action) => {
    const html = renderToStaticMarkup(
      React.createElement(BareLayout, null, React.createElement(Component as React.ElementType, props))
    )
    expect(html).toContain("<h1")
    expect(html).toContain(`<main id="main-content"`)
    expect(html).toContain(`>${action}</button>`)
    expect(html).toContain("data-no-tabbar")
    expect(html).not.toMatch(/<nav|age-gate|bag-provider|cart-button|tracking-script/)
    expect(html).not.toContain("test-token")
  })
})
