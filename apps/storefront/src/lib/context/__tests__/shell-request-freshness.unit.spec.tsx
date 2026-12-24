/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { ShellProvider, useShell } from "../shell-context"

let countryCode = "us"
let pathname = "/us"
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode }),
  usePathname: () => pathname,
}))
jest.mock("@lib/revalidation/route-refresh", () => ({
  routeRefreshCount: {
    subscribe: () => () => undefined,
    get: () => 0,
    getServer: () => 0,
  },
}))
jest.mock("@lib/revalidation/recommendation-refresh", () => ({
  RecommendationRefreshProvider: ({
    children,
  }: {
    children: React.ReactNode
  }) => children,
}))
const reply = () =>
  ({
    ok: true,
    json: async () => ({
      signedIn: false,
      cart: null,
      shippingOptions: [],
      stock: {},
      customerHasCart: false,
    }),
  }) as Response

it("reloads changed shell inputs, skips ordinary catalog navigation and survives StrictMode replay", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const original = global.fetch
  const fetchMock = jest.fn().mockResolvedValue(reply())
  global.fetch = fetchMock
  countryCode = "us"
  pathname = "/us"
  const host = document.createElement("div")
  const root = createRoot(host)
  function Probe() {
    return <span>{String(useShell().ready)}</span>
  }
  const render = async () => {
    await act(async () =>
      root.render(
        <React.StrictMode>
          <ShellProvider>
            <Probe />
          </ShellProvider>
        </React.StrictMode>,
      ),
    )
  }
  try {
    await render()
    expect(host.textContent).toBe("true")
    expect(fetchMock).toHaveBeenCalledTimes(2)
    pathname = "/us/store"
    await render()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    countryCode = "test"
    pathname = "/test/store"
    await render()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    pathname = "/test/account"
    await render()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    pathname = "/test/store"
    await render()
    expect(fetchMock).toHaveBeenCalledTimes(5)
  } finally {
    act(() => root.unmount())
    global.fetch = original
  }
})
