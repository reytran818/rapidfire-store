// The real validation hook and workflow SDK, with a small downstream step that can fail.
// Persistence and unrelated checkout guards are synthetic; no provider is enabled.
jest.mock("@medusajs/medusa/core-flows", () => {
  const { createWorkflow, createHook, createStep, StepResponse, WorkflowResponse } = require("@medusajs/framework/workflows-sdk")
  const downstream = createStep("admission-downstream", async ({ fail }: { fail: boolean }) => {
    if (fail) throw new Error("downstream completion failed")
    return new StepResponse(true)
  })
  const completeCartWorkflow = createWorkflow("cashapp-admission-hook-test", (input: any) => {
    const validate = createHook("validate", { cart: input.cart })
    const result = downstream({ fail: input.fail, validation: validate.getResult() })
    return new WorkflowResponse(result, { hooks: [validate] })
  })
  return { completeCartWorkflow }
})
jest.mock("../../../lib/delivery/guard", () => ({ assertDeliveryWindow: jest.fn(async () => undefined) }))

import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import { createMedusaContainer } from "@medusajs/framework/utils"
import { createAgeVerification } from "../../../lib/age-verification"
import { DEFAULT_DEALS_FEES_SETTINGS } from "../../../lib/pricing-rules/settings"
import { memoryCashAppLedger } from "./fake-ledger"
import "../../../workflows/hooks/validate-age"

const savedEnv = { ...process.env }
beforeEach(() => {
  process.env.AGE_VERIFICATION_SECRET = "admission-test-secret"
  process.env.CASHAPP_MAX_OPEN_UNPAID = "2"
})
afterAll(() => { process.env = savedEnv })

async function fixture() {
  const { ledger, rows } = memoryCashAppLedger()
  await ledger.createCashAppPayments({ reference: "RF-HOOK", payment_session_id: "ps_hook", status: "pending" })
  const container = createMedusaContainer()
  const services = {
    cashAppLedger: ledger,
    query: { graph: async () => ({ data: [] }) },
    payment: { listPayments: async () => [] },
    logger: { warn: () => undefined },
    deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS },
  }
  for (const [key, value] of Object.entries(services)) container.register(key, { resolve: () => value } as never)
  const cart = {
    id: "cart_hook", email: "buyer@example.com",
    metadata: { age_verification: createAgeVerification("cart_hook", "1990-05-17", new Date(), "admission-test-secret") },
    payment_collection: { payment_sessions: [{ id: "ps_hook", provider_id: "pp_cashapp_default", status: "pending" }] },
  }
  return { container, cart, rows }
}

it("the registered validate hook releases admission when a later native step rolls back", async () => {
  const f = await fixture()
  const failed = await completeCartWorkflow(f.container).run({ input: { cart: f.cart, fail: true } as never, throwOnError: false })
  expect(failed.errors).toEqual([expect.objectContaining({ error: expect.objectContaining({ message: "downstream completion failed" }) })])
  expect(f.rows[0].checkout_admission).toBeNull()
})

it("successful validation keeps a durable slot after its hook returns", async () => {
  const f = await fixture()
  await completeCartWorkflow(f.container).run({ input: { cart: f.cart, fail: false } as never })
  expect(f.rows[0].checkout_admission).toMatchObject({ cart_id: "cart_hook", workflow_id: "cashapp-admission-hook-test" })
  expect(f.rows[0].checkout_admission?.transaction_id).toBeTruthy()
})
