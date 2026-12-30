/** @jest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"

jest.mock("@lib/data/customer", () => ({ signup: jest.fn(), resetCustomerPassword: jest.fn() }))
jest.mock("@lib/revalidation/route-refresh", () => ({ reloadShellAfter: (fn: unknown) => fn }))
jest.mock("@modules/account/components/social-buttons", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/account/components/social-buttons/or-divider", () => ({ __esModule: true, default: () => null }))
jest.mock("../../refer/code-field", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: ({ children }: { children: unknown }) => <a>{children as never}</a> }))
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }), useRouter: () => ({}), usePathname: () => "/" }))

import Register from "../index"
import ResetPassword from "../../reset-password"

function mount(node: React.ReactNode) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement("div")
  document.body.appendChild(host)
  act(() => createRoot(host).render(node))
  return host
}

describe.each([
  ["sign-up", () => <Register setCurrentView={jest.fn()} social={{ providers: {}, countryCode: "us", returnTo: "/" } as never} />, "password-input"],
  ["reset and claim", () => <ResetPassword token="t" email="a@example.com" />, "reset-password-input"],
])("%s form", (_name, render, id) => {
  it("shows the rule under the field and sets the browser limits", () => {
    const host = mount(render())
    const input = host.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!
    expect(input.minLength).toBe(8)
    expect(input.maxLength).toBe(128)
    expect(input.autocomplete).toBe("new-password")
    const hint = host.querySelector(`#${input.getAttribute("aria-describedby")}`)!
    expect(hint.textContent).toBe("Use at least 8 characters.")
  })
})
