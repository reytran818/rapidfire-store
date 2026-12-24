import "server-only"

import { getRequestShopperIp } from "@lib/util/shopper-ip"
import {
  smartSearch,
  type SmartSearchMode,
  type SmartSearchResponse,
} from "./smart-search"

/**
 * Smart search from the Next server (server components, server actions).
 *
 * Browser calls (the search panel) reach the backend directly, so it sees the
 * shopper's own address. A call made from here comes from the storefront box,
 * which the backend treats as loopback; without a forwarded address it would
 * skip the per-IP limit or share one bucket for every shopper (tech-debt 8).
 * So the shopper IP from our reverse proxy is forwarded as `x-forwarded-for`.
 */
export async function smartSearchServer(
  q: string,
  options: { limit?: number; offset?: number; mode?: SmartSearchMode } = {}
): Promise<SmartSearchResponse> {
  return smartSearch(q, { ...options, forwardedFor: await getRequestShopperIp() })
}

