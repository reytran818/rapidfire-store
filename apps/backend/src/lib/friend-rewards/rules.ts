import { z } from "@medusajs/framework/zod"
import { bandCents, remainingReward, type RewardReversalInput } from "../../modules/loyalty/lib/earn"

export const suggestions = { enabled: false, sender: 1000, friend: 1000, minimum: 5000, hold: 14, monthly: 10, lifetime: 50, window: 30 }
export type Terms = typeof suggestions
export const settingsSchema = z.object({
  enabled: z.boolean(),
  sender: z.number().int().min(1).max(10000),
  friend: z.number().int().min(0).max(10000),
  minimum: z.number().int().min(100).max(1000000),
  hold: z.number().int().min(0).max(90),
  monthly: z.number().int().min(1).max(100),
  lifetime: z.number().int().min(1).max(1000),
  window: z.number().int().min(1).max(90),
}).strict().refine(t => t.monthly <= t.lifetime, "The lifetime limit must cover the 30-day limit")

type Address = { address_1?: string | null; postal_code?: string | null; phone?: string | null }
export type Contact = { id: string; email?: string | null; phone?: string | null; addresses: Address[] }

export function emailKey(value?: string | null) {
  const [local, domain] = (value ?? "").trim().toLowerCase().split("@")
  return domain ? local.split("+")[0].replaceAll(".", "") + "@" + domain.replace(/^googlemail\.com$/, "gmail.com") : ""
}

function phones(c: Contact) {
  return [c.phone, ...c.addresses.map(a => a.phone)].map(p => (p ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "")).filter(Boolean)
}

function streets(c: Contact) {
  // Compare at the building level. Different unit spelling must not bypass this check.
  return c.addresses.map(a => {
    const street = a.address_1?.normalize("NFKC").toLowerCase().split(/#|\b(?:apt|apartment|unit|suite|ste|floor|fl|room|rm)\b/)[0]
      .replace(/\bstreet\b/g, "st").replace(/\bavenue\b/g, "ave").replace(/\broad\b/g, "rd")
      .replace(/\bdrive\b/g, "dr").replace(/\bboulevard\b/g, "blvd").replace(/\blane\b/g, "ln")
      .replace(/\bcourt\b/g, "ct").replace(/\bparkway\b/g, "pkwy").replace(/\bplace\b/g, "pl")
      .replace(/\bcircle\b/g, "cir").replace(/\bterrace\b/g, "ter").replace(/\bhighway\b/g, "hwy")
      .replace(/\b(north|south|east|west)\b/g, s => s[0]).replace(/[^a-z0-9]/g, "")
    return street && a.postal_code ? street + "|" + a.postal_code.trim().slice(0, 5) : ""
  }).filter(Boolean)
}

export function conflict(a: Contact, b: Contact) {
  if (a.id === b.id) return "same_account"
  if (emailKey(a.email) && emailKey(a.email) === emailKey(b.email)) return "same_email"
  const numbers = new Set(phones(a))
  if (phones(b).some(p => numbers.has(p))) return "same_phone"
  const buildings = new Set(streets(a))
  return streets(b).some(s => buildings.has(s)) ? "same_address" : null
}

type Money = Pick<RewardReversalInput, "shippingCents" | "taxCents" | "capturedCents" | "returns" | "refunds"> & {
  itemSubtotalCents: number
  discountSubtotalCents: number
  allItemsReturned: boolean
}

export function eligibleItems(money: Money, credit: number) {
  if (money.allItemsReturned) return 0
  const items = bandCents(money.itemSubtotalCents, money.discountSubtotalCents)
  const remaining = remainingReward({ ...money, earnedCents: items, itemValueCents: items, storeCreditCents: credit })
  return Math.max(0, remaining.targetNetCents - credit)
}

export type Facts = {
  eligible: boolean
  // True when `eligible` is false only because a fact was not read, with nothing proven wrong. Never takes back an earned reward.
  unread?: boolean
  // True when the order's items were not loaded: the remaining value is then unknown, never below the minimum.
  itemsUnread?: boolean
  canceled: boolean
  affiliate: boolean
  conflict: string | null
  paidAt: Date | null
  remaining: number
  // False when the original payable (the cart total) could not be read: nothing about payment is proven then.
  readable?: boolean
  // When money was last captured, if it covers the original payable even though owed may have grown since (an edit).
  coveredAt?: Date | null
}

// Use the same purchase test before and after release. Configuration, contacts,
// caps and holds govern new awards only. A missing capture may still arrive.
export function disqualification(f: Facts, terms: Terms) {
  if (!f.eligible) return "ineligible"
  if (f.canceled) return "canceled"
  if (f.paidAt && f.remaining < terms.minimum) return "below_minimum"
  return null
}

export function decision(f: Facts & { active: boolean; monthly: number; total: number }, terms: Terms, now: number) {
  const refuse = (reason: string) => ({ state: "refused", reason, release: null })
  if (!f.active) return refuse("inactive")
  const loss = disqualification(f, terms)
  if (loss) return refuse(loss)
  if (f.affiliate) return refuse("affiliate")
  if (f.conflict) return refuse(f.conflict)
  if (!f.paidAt) return { state: "ordered", reason: null, release: null }
  const release = new Date(f.paidAt.getTime() + terms.hold * 86400000)
  if (now < release.getTime()) return { state: "pending", reason: null, release }
  if (f.total >= terms.lifetime) return refuse("lifetime_limit")
  if (f.monthly >= terms.monthly) return refuse("monthly_limit")
  return { state: "earned", reason: null, release }
}

// Only the step, when that step happened, the release date of a held reward and its points leave the server.
// A taken back or refused row carries no amount, reason or anything about the friend.
export function publicEvent(row: { state: string; joined_at?: Date; ordered_at?: Date; release_at?: Date; earned_at?: Date; amount: number }) {
  const date = row.state === "earned" || row.state === "reversed"
    ? row.earned_at ?? row.ordered_at ?? row.joined_at
    : row.state === "joined" ? row.joined_at : row.ordered_at ?? row.joined_at
  return {
    state: row.state,
    date,
    release: row.state === "pending" ? row.release_at ?? null : null,
    points: row.state === "earned" || row.state === "pending" ? row.amount : 0,
  }
}
