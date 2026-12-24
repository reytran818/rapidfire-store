import { createHash } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { REVIEW_MODULE } from "../../modules/review"
import type ReviewModuleService from "../../modules/review/service"
import { ORDER_FIELDS, type EligibilityOrder } from "./eligibility"

export function reviewService(scope: { resolve: MedusaContainer["resolve"] }): ReviewModuleService {
  return scope.resolve(REVIEW_MODULE)
}

type Query = {
  graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown>; pagination?: Record<string, unknown> }) => Promise<{ data: any[] }>
}

const queryOf = (scope: { resolve: MedusaContainer["resolve"] }) => scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query

/** Orders of one customer with the fields eligibility needs (most recent 500). */
export async function loadCustomerOrders(scope: { resolve: MedusaContainer["resolve"] }, customerId: string): Promise<EligibilityOrder[]> {
  const { data } = await queryOf(scope).graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { customer_id: customerId },
    pagination: { take: 500, order: { created_at: "DESC" } },
  })
  return data as EligibilityOrder[]
}

export async function loadCustomerName(scope: { resolve: MedusaContainer["resolve"] }, customerId: string) {
  const { data } = await queryOf(scope).graph({
    entity: "customer",
    fields: ["id", "first_name", "last_name"],
    filters: { id: customerId },
  })
  return { first: (data[0]?.first_name as string | null) ?? null, last: (data[0]?.last_name as string | null) ?? null }
}

export async function loadProductBrief(scope: { resolve: MedusaContainer["resolve"] }, productId: string) {
  const { data } = await queryOf(scope).graph({
    entity: "product",
    fields: ["id", "title", "handle", "status"],
    filters: { id: productId },
  })
  const p = data[0]
  return p ? { id: p.id as string, title: (p.title as string) ?? null, handle: (p.handle as string) ?? null, status: p.status as string } : null
}

/**
 * Keyed digest of who reported, never the customer id or the address itself. The prefix says how much the report
 * weighs: `v` = signed in AND holds a paid order containing the product (counts toward taking a review down),
 * `c` = signed in without one, `i` = a signed-out reader (by IPv4 / IPv6 /64), `a` = no usable address. Only `v` counts
 * toward the automatic takedown; every kind is shown to staff as a report.
 */
export type ReporterKind = "verified" | "customer" | "ip" | "anon"
const PREFIX: Record<ReporterKind, string> = { verified: "v", customer: "c", ip: "i", anon: "a" }

export function reporterKey(kind: ReporterKind, value: string | null): string {
  const digest = createHash("sha256").update(`rf-review-report:${kind}:${value ?? ""}`).digest("hex").slice(0, 32)
  return `${PREFIX[kind]}:${digest}`
}
