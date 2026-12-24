import { WorkflowManager, type WorkflowDefinition, type WorkflowStepHandlerArguments } from "@medusajs/framework/orchestration"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import { assertCryptoCheckoutAllowed, CRYPTO_PAYMENT_PROVIDER_ID, isCryptoPaymentsEnabled } from "./crypto-payments"

const STEP = "validate-cart-payments"
const installed = Symbol.for("rapidfire.crypto.completion-region-v1")
type Cart = Parameters<typeof assertCryptoCheckoutAllowed>[0] & { region_id?: string | null }
type Region = { payment_providers?: Array<{ id: string }> }
type Query = { graph(input: Record<string, unknown>, ...options: unknown[]): Promise<{ data: Region[] }> }

/**
 * The pinned native step checks region membership BEFORE the validate hook.
 * Keep that step and its session order, with a completion-only read exception
 * for existing crypto sessions admitted by our money-held guard. Region rows
 * and every other query remain unchanged. Recheck this boundary on upgrades.
 */
export function installCryptoCompletionGuard(): void {
  const definition = WorkflowManager.getWorkflow(completeCartWorkflow.getName()) as WorkflowDefinition
  const handler = definition.handlers_.get(STEP)
  if (!handler || !definition.handlers_.has("cart-query")) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Crypto completion guard does not match the installed workflow.")
  }
  if (Reflect.get(handler.invoke, installed)) return
  const original = handler.invoke
  const invoke = async (args: WorkflowStepHandlerArguments) => {
    if (isCryptoPaymentsEnabled()) return original(args)
    const result = args.invoke["cart-query"] as { output?: { output?: { data?: Cart } } } | undefined
    const cart = result?.output?.output?.data
    if (!cart) return original(args)
    assertCryptoCheckoutAllowed(cart)
    if (!cart.region_id || !cart.payment_collection?.payment_sessions?.some((s) => s?.provider_id === CRYPTO_PAYMENT_PROVIDER_ID)) {
      return original(args)
    }
    // A fresh selected crypto session was refused above. Held payments and an
    // unused crypto session behind another selected provider keep native handling.
    // Scope the exception to this invocation, including when workers run concurrently.
    const container = new Proxy(args.container, {
      get(target, property, receiver) {
        if (property !== "resolve") return Reflect.get(target, property, receiver)
        return (key: string, ...options: unknown[]) => {
          const resolved = Reflect.apply(target.resolve, target, [key, ...options])
          if (key !== ContainerRegistrationKeys.QUERY) return resolved
          return completionQuery(resolved as Query, cart.region_id!)
        }
      },
    })
    return original({ ...args, container })
  }
  Reflect.set(invoke, installed, true)
  handler.invoke = invoke
}

function completionQuery(query: Query, regionId: string): Query {
  return new Proxy(query, {
    get(target, property, receiver) {
      if (property !== "graph") return Reflect.get(target, property, receiver)
      return async (input: Record<string, unknown>, ...options: unknown[]) => {
        const result = await target.graph(input, ...options)
        const fields = input.fields
        const filters = input.filters as { id?: unknown } | undefined
        if (input.entity !== "region" || filters?.id !== regionId || !Array.isArray(fields) || fields.length !== 1 || fields[0] !== "payment_providers.id") {
          return result
        }
        return {
          ...result,
          data: result.data.map((region) => {
            const providers = region.payment_providers ?? []
            return providers.some((p) => p.id === CRYPTO_PAYMENT_PROVIDER_ID) ? region : {
              ...region, payment_providers: [...providers, { id: CRYPTO_PAYMENT_PROVIDER_ID }],
            }
          }),
        }
      }
    },
  })
}
