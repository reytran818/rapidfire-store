import { getOptions, getSession, selectOption, submitTx } from "../api"
import { cartSettlement } from "@lib/bag/actions"
jest.mock("@lib/bag/actions", () => ({ cartSettlement: { mutate: jest.fn((action: () => Promise<unknown>) => action()) } }))

it("guards direct payment writes but leaves read-only polling outside the writer queue", async () => {
  const fetch = jest.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response)
  await selectOption("session_test", { chain: "example", token: "example" })
  await submitTx("session_test", "example", "transaction_test")
  expect(cartSettlement.mutate).toHaveBeenCalledTimes(2)
  await getOptions()
  await getSession("session_test")
  expect(cartSettlement.mutate).toHaveBeenCalledTimes(2)
  fetch.mockRestore()
})
