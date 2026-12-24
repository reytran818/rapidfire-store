import "server-only"

import { AsyncLocalStorage } from "node:async_hooks"
import { isIP } from "node:net"
import { headers } from "next/headers"

const store = new AsyncLocalStorage<string>()

/** The shopper IP set by `withShopperIp`, if the current call is inside one. */
export const getShopperIp = () => store.getStore()

/**
 * The shopper's address as our own reverse proxy reports it, or undefined
 * (outside a request, or an invalid value). Server only.
 */
export async function getRequestShopperIp(): Promise<string | undefined> {
  try {
    const incoming = await headers()
    const real = incoming.get("x-real-ip")?.trim()
    const forwarded = incoming
      .get("x-forwarded-for")
      ?.split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .pop()
    const candidate = real || forwarded
    return candidate && isIP(candidate) ? candidate : undefined
  } catch {
    return undefined
  }
}

/**
 * Production nginx rate-limits Medusa's auth routes by X-Forwarded-For. Calls
 * made from this storefront would all look like one client (the Next server),
 * so the SDK fetch wrapper in lib/config.ts adds `x-forwarded-for` with the
 * shopper's address to EVERY uncached backend call made in a request context
 * (deals, payment pricing, store credit, auth, `placeOrder` ...). This wrapper
 * stays as the explicit form and pins the address for a whole callback; calls
 * through Next's data cache never carry an address.
 *
 * The address comes from `x-real-ip` (set by our own reverse proxy) or, failing
 * that, the LAST x-forwarded-for entry (appended by our proxy; earlier entries
 * can be forged by the client). Invalid values are dropped.
 */
export async function withShopperIp<T>(fn: () => Promise<T>): Promise<T> {
  const ip = await getRequestShopperIp()
  return ip ? store.run(ip, fn) : fn()
}
