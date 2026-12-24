import { authenticate } from "@medusajs/framework/http"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_VIEWED_IDS,
  PRIVATE_CACHE_CONTROL,
  PUBLIC_CACHE_CONTROL,
} from "./config"

const ID_PATTERN = /^[A-Za-z0-9_-]{3,80}$/

/** Store entrypoints must never substitute the snapshot's default channel for an empty key scope. */
export function requireSalesChannelIds(req: MedusaRequest): string[] {
  const context = (req as MedusaRequest & { publishable_key_context?: { sales_channel_ids?: string[] } }).publishable_key_context
  const channels = [...new Set(context?.sales_channel_ids ?? [])].filter(id => typeof id === "string" && id.trim())
  if (!channels.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A publishable-key sales channel is required")
  }
  return channels
}

export function parseLimit(raw: unknown, fallback = DEFAULT_LIMIT, max = MAX_LIMIT): number {
  const value = Array.isArray(raw) ? raw[0] : raw
  const n = typeof value === "string" ? Number.parseInt(value, 10) : typeof value === "number" ? value : NaN
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(Math.floor(n), max)
}

/** A comma separated string, a repeated query key, or an array: unique, well-formed ids, in order. */
export function parseIdList(raw: unknown, max = MAX_VIEWED_IDS): string[] {
  const parts: unknown[] = Array.isArray(raw) ? raw : [raw]
  const ids: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    if (typeof part !== "string") continue
    for (const piece of part.split(",")) {
      const id = piece.trim()
      if (!ID_PATTERN.test(id) || seen.has(id)) continue
      seen.add(id)
      ids.push(id)
      if (ids.length >= max) return ids
    }
  }
  return ids
}

export function isValidId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value)
}

/** Live public cards stay uncached at the API boundary. */
export function setPublicCache(res: MedusaResponse) {
  res.setHeader("Cache-Control", PUBLIC_CACHE_CONTROL)
  res.setHeader("Vary", "Origin")
}

/** Per-shopper responses: never stored by the browser, the edge or any proxy. */
export function setPrivateNoStore(res: MedusaResponse) {
  res.setHeader("Cache-Control", PRIVATE_CACHE_CONTROL)
  res.setHeader("Vary", "Origin, Authorization, Cookie")
}

export function setServerTiming(res: MedusaResponse, startedAt: number) {
  res.setHeader("Server-Timing", `reco;dur=${(performance.now() - startedAt).toFixed(1)}`)
}

/**
 * The signed-in customer's id, or null for an anonymous request. Runs
 * Medusa's own `authenticate("customer", ["session", "bearer"])` in place, so
 * these routes work without a middlewares.ts entry. Never trusts a customer
 * id sent by the client.
 */
export async function resolveCustomerId(req: MedusaRequest, res: MedusaResponse): Promise<string | null> {
  await new Promise<void>((resolve, reject) => {
    const run = authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true })
    Promise.resolve(run(req as never, res as never, (error?: unknown) => (error ? reject(error) : resolve()))).catch(
      reject
    )
  })
  const auth = (req as MedusaRequest & { auth_context?: { actor_id?: string; actor_type?: string } }).auth_context
  return auth?.actor_id && auth.actor_type === "customer" ? auth.actor_id : null
}

export async function requireCustomerId(req: MedusaRequest, res: MedusaResponse): Promise<string> {
  const id = await resolveCustomerId(req, res)
  if (!id) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Customer authentication required")
  }
  return id
}
