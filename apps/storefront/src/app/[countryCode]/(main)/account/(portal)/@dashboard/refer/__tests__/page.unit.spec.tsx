import { renderToStaticMarkup } from "react-dom/server"
import ReferPage from "../page"

const read = jest.fn()
const notFound = jest.fn(() => { throw new Error("NEXT_NOT_FOUND") })
jest.mock("@lib/data/friends-read", () => ({ friendsRead: () => read() }))
jest.mock("@lib/data/customer", () => ({ retrieveCustomer: async () => ({ id: "cus_1" }) }))
jest.mock("next/navigation", () => ({ notFound: () => notFound() }))
jest.mock("@modules/account/components/refer", () => function Refer() { return <p>REFER</p> })

it("is a 404 only when referrals are off", async () => {
  read.mockResolvedValue({ status: "off" })
  await expect(ReferPage()).rejects.toThrow("NEXT_NOT_FOUND")
})

it("tells a failed read apart from off with a retry message, never a 404", async () => {
  for (const failure of [() => Promise.resolve({ status: "error" }), () => Promise.reject(new Error("down"))]) {
    read.mockImplementationOnce(failure)
    notFound.mockClear()
    const html = renderToStaticMarkup(await ReferPage() as never)
    expect(html).toContain("reload to try again")
    expect(notFound).not.toHaveBeenCalled()
  }
})

it("shows the page when the read worked", async () => {
  read.mockResolvedValue({ status: "ok", account: {} })
  expect(renderToStaticMarkup(await ReferPage() as never)).toContain("REFER")
})
