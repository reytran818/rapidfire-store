import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import Logo from ".."

jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: (props: React.ComponentProps<"a">) => createElement("a", props),
}))

test("the shared mark has one named home link and decorative artwork", () => {
  const html = renderToStaticMarkup(createElement(Logo, { link: LocalizedClientLink, "data-testid": "nav-store-link" }))
  expect(html).toContain('href="/"')
  expect(html).toContain('data-testid="nav-store-link"')
  expect(html).toContain('aria-label="Rapid Fire home"')
  expect(html).toContain('aria-hidden="true"')
  expect(html).toContain("rf-logo-mark")
})
