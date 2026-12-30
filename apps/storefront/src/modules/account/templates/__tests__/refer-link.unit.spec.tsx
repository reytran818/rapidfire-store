import type { HttpTypes } from "@medusajs/types"
import { Navigation } from "../account-layout"

const invites = jest.fn()
const fullRead = jest.fn()
// Outside a server render React's cache() would keep the first answer for every test.
jest.mock("react", () => ({ ...jest.requireActual("react"), cache: (work: unknown) => work }))
jest.mock("@lib/data/friends", () => ({ acceptsInvites: () => invites(), readFriends: () => fullRead() }))
jest.mock("@lib/data/affiliate", () => ({ retrieveAffiliate: async () => null }))
jest.mock("@modules/common/components/localized-client-link", () => () => null)
jest.mock("../../components/account-nav", () => ({ __esModule: true, default: () => null, AccountBackLink: () => null }))

const canRefer = async () => {
  const linked = Navigation({ customer: { id: "cus_1" } as HttpTypes.StoreCustomer }).props.children
  return (await linked.type(linked.props)).props.canRefer
}

it.each([[true, true], [false, false]])("shows the link when the light check says %s, never through the full read", async (answer, shown) => {
  invites.mockResolvedValue(answer)
  expect(await canRefer()).toBe(shown)
  // The full read takes the shop-wide data lock that cart writes wait for.
  expect(fullRead).not.toHaveBeenCalled()
})

it("hides the link when the check fails", async () => {
  invites.mockRejectedValue(new Error("down"))
  expect(await canRefer()).toBe(false)
})
