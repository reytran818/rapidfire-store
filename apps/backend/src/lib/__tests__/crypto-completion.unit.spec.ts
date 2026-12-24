import { WorkflowManager, type WorkflowDefinition, type WorkflowStepHandlerArguments } from "@medusajs/framework/orchestration"
import { ContainerRegistrationKeys, createMedusaContainer } from "@medusajs/framework/utils"
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { completeCartWorkflow } from "@medusajs/medusa/core-flows"

const STEP = "validate-cart-payments"
const workflow = () => WorkflowManager.getWorkflow(completeCartWorkflow.getName()) as WorkflowDefinition
const nativeInvoke = workflow().handlers_.get(STEP)!.invoke
beforeAll(() => { require("../../workflows/hooks/crypto-completion") })
const saved = process.env.CRYPTO_PAYMENTS_ENABLED
beforeEach(() => { delete process.env.CRYPTO_PAYMENTS_ENABLED })
afterAll(() => {
  if (saved === undefined) delete process.env.CRYPTO_PAYMENTS_ENABLED
  else process.env.CRYPTO_PAYMENTS_ENABLED = saved
})

const session = (data: Record<string, unknown> = {}, status = "pending", provider_id = "pp_crypto_default") => ({ id: `session_${provider_id}`, provider_id, status, data, amount: 100 })
function world(sessions: ReturnType<typeof session>[], enabled: string[] = []) {
  const region = Object.freeze({ payment_providers: Object.freeze(enabled.map((id) => Object.freeze({ id }))) })
  const response = Object.freeze({ data: Object.freeze([region]) })
  const query = { graph: async (input: Record<string, unknown>) => {
    expect(input).toEqual({ entity: "region", fields: ["payment_providers.id"], filters: { id: "reg_us" } })
    return response
  } }
  const container = createMedusaContainer()
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => query })
  const cart = { id: "cart_crypto", region_id: "reg_us", total: 100, credit_line_total: 0, payment_collection: { payment_sessions: sessions } }
  const temporary = new Map<string, unknown>()
  const args = {
    container,
    payload: { id: cart.id },
    invoke: { "cart-query": { output: new StepResponse({ data: cart }).toJSON() } },
    compensate: {},
    metadata: { model_id: completeCartWorkflow.getName(), action: STEP, attempt: 1, idempotency_key: "crypto-completion-test" },
    context: {},
    transaction: {
      getFlow: () => ({ metadata: {}, runId: "crypto-completion-test" }),
      hasTemporaryData: (key: string) => temporary.has(key),
      getTemporaryData: (key: string) => temporary.get(key),
      setTemporaryData: (key: string, value: unknown) => temporary.set(key, value),
    },
    step: { definition: {} },
  } as unknown as WorkflowStepHandlerArguments
  return { args, region, response }
}
const run = (w: ReturnType<typeof world>) => workflow().handlers_.get(STEP)!.invoke(w.args) as Promise<{ output: { output: unknown[] } }>

it.each([{ pending_tx: "submitted" }, { tx: { hash: "mined" } }, { verification: { sig: "verified" } }])("the installed completion validator accepts held crypto after region removal: %j", async (data) => {
  const s = session(data)
  const w = world([s])
  expect((await run(w)).output.output).toEqual([s])
  expect(w.region.payment_providers).toEqual([])
})
it.each(["authorized", "captured"])("the installed completion validator accepts %s crypto after region removal", async (status) => {
  const s = session({}, status)
  expect((await run(world([s]))).output.output).toEqual([s])
})
it("refuses an unpaid crypto cart with the shopper message before native region validation", async () => {
  await expect(run(world([session()]))).rejects.toThrow("Crypto payments are not available. Please choose another payment method.")
})
it("refuses unpaid crypto even when a stale region still lists it", async () => {
  await expect(run(world([session()], ["pp_crypto_default"]))).rejects.toThrow("Crypto payments are not available")
})
it("keeps native session order when an unused crypto session follows the selected card", async () => {
  const sessions = [session({}, "pending", "pp_octopay_native"), session()]
  expect((await run(world(sessions, ["pp_octopay_native"]))).output.output).toEqual(sessions)
})
it("still refuses another provider that the region does not enable", async () => {
  await expect(run(world([session({ pending_tx: "submitted" }), session({}, "pending", "pp_octopay_native")]))).rejects.toThrow("pp_octopay_native")
})
it("retains native region validation when crypto is explicitly enabled", async () => {
  process.env.CRYPTO_PAYMENTS_ENABLED = "true"
  await expect(run(world([session()]))).rejects.toThrow("not enabled")
  const s = session()
  expect((await run(world([s], ["pp_crypto_default"]))).output.output).toEqual([s])
})
it("does not change the region seen by simultaneous native callers", async () => {
  const w = world([session({ pending_tx: "submitted" })])
  const [paid, direct] = await Promise.allSettled([run(w), nativeInvoke(w.args)])
  expect(paid.status).toBe("fulfilled")
  expect(direct.status).toBe("rejected")
  expect(w.response.data[0].payment_providers).toEqual([])
})
