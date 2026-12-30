import { renderToStaticMarkup } from "react-dom/server"
import { ReferCard } from "../index"
import AccountNav from "../../account-nav"
import { History } from "../../overview"

jest.mock("../../refer/refer.css", () => ({}))
const retrieve = jest.fn()
jest.mock("@lib/data/friends-read", () => ({ friendsRead: () => retrieve() }))
jest.mock("@lib/data/customer", () => ({ signout: jest.fn() }))
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }), usePathname: () => "/us/account", unstable_rethrow: jest.fn(),
}))
jest.mock("@modules/common/components/localized-client-link", () =>
  function Link({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return <a href={href} {...rest}>{children}</a>
  })

const terms = { sender: 1000, friend: 1000, minimum: 5000, hold: 14, window: 30, monthly: 10, lifetime: 50 }

it("shows nothing at all when the store answers no account (referrals or rewards off)", async () => {
  retrieve.mockResolvedValue({ status: "off" })
  expect(await ReferCard()).toBeNull()
})

it("shows nothing, and never throws, when the read failed", async () => {
  retrieve.mockResolvedValue({ status: "error" })
  expect(await ReferCard()).toBeNull()
  retrieve.mockRejectedValue(new Error("down"))
  expect(await ReferCard()).toBeNull()
})

it("leads with the offer from the saved terms and links to the page", async () => {
  retrieve.mockResolvedValue({ status: "ok", account: { code: "ABC", terms, balance: 0, available: 0, events: [] } })
  const html = renderToStaticMarkup(await ReferCard())
  expect(html).toContain("Give $10, get $10")
  expect(html).toContain('href="/account/refer"')
})

it("the menu link exists only when it is allowed", () => {
  const nav = (canRefer?: boolean) => renderToStaticMarkup(<AccountNav canRefer={canRefer} />)
  expect(nav(true)).toContain('data-testid="refer-link"')
  expect(nav(false)).not.toContain("refer-link")
  expect(nav()).not.toContain("Refer a friend")
})

it("the dashboard places the card after the credit block and omits it when none is passed", () => {
  const html = renderToStaticMarkup(<History history={null} credit={<i>CREDIT</i>} refer={<b>REFER</b>} />)
  expect(html.indexOf("CREDIT")).toBeLessThan(html.indexOf("REFER"))
  expect(renderToStaticMarkup(<History history={null} />)).not.toContain("REFER")
})
