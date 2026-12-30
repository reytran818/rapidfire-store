import { FixedWindowLimiter } from "../index"
import { MemoryRateLimitStore } from "../memory-store"
import * as stores from "../store"

jest.mock("../store", () => ({
  ...jest.requireActual("../store"),
  getRateLimitStore: jest.fn(),
}))
jest.mock("../index", () => {
  const actual = jest.requireActual("../index")
  const inventory: Array<{ limiter: unknown; feature: string }> = []
  return {
    ...actual,
    inventory,
    FixedWindowLimiter: class extends actual.FixedWindowLimiter {
      constructor(...args: unknown[]) {
        super(...args)
        inventory.push({ limiter: this, feature: String(args[3]) })
      }
    },
  }
})

const closed = [
  "delivery-hold",
  "affiliate-apply-ip", "affiliate-apply-global", "reviews-write-customer", "reviews-write-ip",
  "reviews-write-global", "reviews-report-ip", "reviews-report-global", "email-unsubscribe-replay", "social-auth",
  "friends-ip-0", "friends-ip-1", "friends-global-0", "friends-global-1",
  "stock-alert-request", "order-lookup-ip", "order-lookup-email-ip", "order-lookup-email", "order-lookup-number",
]
const open = [
  "affiliate-landing-ip", "affiliate-landing-global", "affiliate-cart-ip", "affiliate-cart-global",
  "reviews-read", "reviews-eligibility", "email-unsubscribe-lookup", "email-confirm", "cart-restore", "email-preferences",
  "visitor-ingest-ip", "visitor-ingest-unknown", "visitor-ingest-id", "visitor-link", "visitor-location",
  "visitor-events-minute", "visitor-events-day", "visitor-events-global",
  "loyalty-read", "loyalty-write-ip", "loyalty-write-cart", "deal-quote", "deal-products", "bundle-add", "payment-pricing", "cart-tip", "cart-tip-unknown", "cart-tip-cart",
  "client-errors-ip", "client-errors-global", "client-errors-dedup", "cashapp-report-order", "cashapp-report-ip", "crypto-submit-session",
  "stock-alert-confirm", "forward-checkout-ip",
]
const savedUrl = process.env.REDIS_URL
const store = new MemoryRateLimitStore()
let inventory: Array<{ limiter: FixedWindowLimiter; feature: string }>

beforeAll(() => {
  process.env.REDIS_URL = "redis://example.com"
  const getStore = stores.getRateLimitStore as jest.Mock
  getStore.mockReturnValue(store)
  require("../../../api/middlewares")
  require("../../../api/store/client-errors/route")
  require("../../../api/store/order-lookup/route")
  require("../../../api/store/crypto/payment-sessions/[id]/submit-tx/route")
  inventory = require("../index").inventory
})
afterAll(() => {
  if (savedUrl === undefined) delete process.env.REDIS_URL
  else process.env.REDIS_URL = savedUrl
})
afterEach(() => jest.restoreAllMocks())

it("accounts for every configured shared fixed and weighted limiter", () => {
  expect(inventory.map((entry) => entry.feature).sort()).toEqual([...open, ...closed].sort())
})

it.each([...open, ...closed])("enforces the outage policy and resumes Redis admission for %s", async (feature) => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined)
  const { limiter } = inventory.find((entry) => entry.feature === feature)!
  const take = jest.spyOn(store, "take").mockRejectedValue(new Error("command timeout or restart"))
  expect((await limiter.hit("inventory-test")).allowed).toBe(!closed.includes(feature))
  take.mockResolvedValue({ allowed: false, count: 999, retryAfterMs: 1234 })
  expect(await limiter.hit("inventory-test")).toEqual({ allowed: false, retryAfterMs: 1234 })
  take.mockResolvedValue({ allowed: true, count: 1, retryAfterMs: 0 })
  expect((await limiter.hit("inventory-test")).allowed).toBe(true)
})
