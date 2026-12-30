jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("@lib/data/affiliate-config", () => ({ getPublicAffiliateConfig: async () => null }))
jest.mock("@lib/data/payment-public", () => ({ listPublicPaymentMethods: jest.fn() }))
jest.mock("@lib/data/regions", () => ({ getRegion: async () => ({ id: "reg_us" }) }))

import { sdk } from "@lib/config"
import { listPublicPaymentMethods } from "@lib/data/payment-public"
import { getFaqFeatures } from "../features"
import { buildFaq } from "../faq"
import { buildAbout } from "../about"
import { legalSections } from "../legal"

beforeEach(() => jest.clearAllMocks())

it("shows no crypto claims on Help, About or Terms when the region does not offer crypto", async () => {
  jest.mocked(listPublicPaymentMethods).mockResolvedValue([{ id: "pp_cashapp_default" }])
  // Coin configuration alone cannot make the store claim it accepts crypto.
  jest.mocked(sdk.client.fetch).mockResolvedValue({ options: [{ symbol: "BTC", chain_label: "Bitcoin" }] })
  const features = await getFaqFeatures("us")
  expect(features.payments).toEqual(["cashapp"])
  expect(features.cryptoOptions).toEqual([])
  // The shop settings read is fine; the crypto coin list must never be asked for.
  expect(jest.mocked(sdk.client.fetch).mock.calls.map((c) => c[0])).not.toContain("/store/crypto/options")
  const text = JSON.stringify({
    help: buildFaq(features),
    about: buildAbout({ categories: [], payments: features.payments, contact: features.contact }),
    terms: legalSections("terms"),
  })
  expect(text).not.toMatch(/crypto|bitcoin|usdc|usdt|crypto discount/i)
})

it("describes crypto only when the region offers its provider", async () => {
  jest.mocked(listPublicPaymentMethods).mockResolvedValue([{ id: "pp_crypto_default" }])
  jest.mocked(sdk.client.fetch).mockResolvedValue({ options: [{ symbol: "BTC", chain_label: "Bitcoin" }] })
  const features = await getFaqFeatures("us")
  expect(features.payments).toEqual(["crypto"])
  expect(JSON.stringify(buildFaq(features))).toContain("BTC on Bitcoin")
})
