import "server-only"

import { sdk } from "@lib/config"
import { getPublicAffiliateConfig } from "@lib/data/affiliate-config"
import { listPublicPaymentMethods } from "@lib/data/payment-public"
import { getRegion } from "@lib/data/regions"
import { ORDER_MINIMUM } from "@lib/store-config"
import { parseContact } from "./contact"
import { type FaqFeatures } from "./faq"
import { paymentKindOf, type PaymentKind } from "./facts"

/** Coins the crypto checkout accepts right now (public route; no addresses). Testnets are left out. */
async function cryptoOptions(): Promise<string[]> {
  try {
    const { options } = await sdk.client.fetch<{
      options: { symbol: string; chain_label: string; testnet?: boolean }[]
    }>("/store/crypto/options", { method: "GET", next: { revalidate: 300, tags: ["crypto-options"] }, cache: "force-cache" })
    return Array.from(new Set(options.filter((o) => !o.testnet).map((o) => `${o.symbol} on ${o.chain_label}`)))
  } catch {
    return []
  }
}

/** What the running store offers, gathered once for the Help and About pages. Every call degrades to "not offered". */
export async function getFaqFeatures(countryCode: string): Promise<FaqFeatures> {
  const region = await getRegion(countryCode).catch(() => null)
  const providers = region ? await listPublicPaymentMethods(region.id) : null
  const payments = Array.from(
    new Set((providers ?? []).map((p) => paymentKindOf(p.id)).filter((k): k is PaymentKind => !!k))
  )
  const affiliate = await getPublicAffiliateConfig()
  return {
    payments,
    cryptoOptions: payments.includes("crypto") ? await cryptoOptions() : [],
    affiliateAccepting: !!affiliate?.accept_applications,
    // Rewards are lane-owned and display-only until the owner confirms the rules; the answer is a placeholder when on.
    rewards: (process.env.FAQ_REWARDS ?? "").trim().toLowerCase() === "true",
    orderMinimum: ORDER_MINIMUM,
    contact: parseContact(),
  }
}
