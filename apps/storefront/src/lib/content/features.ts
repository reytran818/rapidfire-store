import "server-only"

import { sdk } from "@lib/config"
import { getPublicAffiliateConfig } from "@lib/data/affiliate-config"
import { listPublicPaymentMethods } from "@lib/data/payment-public"
import { getRegion } from "@lib/data/regions"
import { contactFromInfo, getShopInfo, minimumFrom } from "@lib/data/shop-info"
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
  const info = await getShopInfo()
  return {
    payments,
    cryptoOptions: payments.includes("crypto") ? await cryptoOptions() : [],
    affiliateAccepting: !!affiliate?.accept_applications,
    // Follows the Rewards page: on only while the programme is on. The answer stays a placeholder until the owner confirms the rules.
    rewards: info["rewards.on"] === true,
    orderMinimum: minimumFrom(info),
    contact: contactFromInfo(info),
  }
}
