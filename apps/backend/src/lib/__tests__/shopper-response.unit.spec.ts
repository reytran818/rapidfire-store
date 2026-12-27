import { getHttpResponseFromError } from "@medusajs/framework/http"
import { CART_LOCKED_MESSAGE, cryptoCartLock, cryptoPaymentCollectionLock } from "../../modules/crypto-payment/lib/cart-lock"
import { shopperResponse } from "../shopper-response"

const token = "00000000-0000-4000-8000-000000000000"
function transmit(statusCode: number, body: object, marker?: string) {
  const res = { statusCode, json: (value: object) => value }
  shopperResponse({ headers: { "x-rf-refusal": marker } } as never, res as never, jest.fn())
  return res.json(body)
}

it("marks only deliberate shopper refusals for the requesting SDK call", () => {
  const body = { code: "shopper_refusal", message: "Pick a size" }
  expect(transmit(400, body, token)).toEqual({ ...body, message: token + body.message })
  expect(transmit(400, body)).toEqual(body)
  expect(transmit(500, body, token)).toEqual(body)
  const other = { code: "unknown", message: "private" }
  expect(transmit(400, other, token)).toEqual(other)
})

it.each([cryptoCartLock, cryptoPaymentCollectionLock])("marks the real %p refusal after HTTP conversion", async (lock) => {
  const payment_sessions = [{ provider_id: "pp_crypto_default", data: { pending_tx: "submitted" } }]
  const row = lock === cryptoCartLock ? { payment_collection: { payment_sessions } } : { payment_sessions }
  const req = { params: { id: "test" }, scope: { resolve: () => ({ graph: async () => ({ data: [row] }) }) } }
  const next = jest.fn()
  await lock(req as never, {} as never, next)
  const { statusCode, body } = getHttpResponseFromError(next.mock.calls[0][0])
  expect(statusCode).toBe(400)
  expect(body).toMatchObject({ code: "shopper_refusal", message: CART_LOCKED_MESSAGE })
  expect(transmit(statusCode, body, token)).toMatchObject({ message: token + CART_LOCKED_MESSAGE })
})
