import type { IOrderModuleService } from "@medusajs/framework/types"
import type { EmailRuntimeConfig } from "../config"
import type { RawOrder } from "../order-view"

// Test doubles for the Medusa container. Everything here is invented data.

export type SentRow = {
  id?: string
  resource_id?: string
  resource_type?: string
  to: string
  template: string
  idempotency_key: string
  data: Record<string, unknown>
  content: { subject: string; html: string; text: string }
  status: "success" | "failure"
  created_at: Date
}

/** Mimics the notification module's idempotency: a key that already succeeded is not sent again. */
export function fakeNotificationModule(options: { failWith?: string; now?: () => Date } = {}) {
  const rows = new Map<string, SentRow>()
  const delivered: SentRow[] = []
  const now = options.now ?? (() => new Date())
  const module = {
    // Enough of listNotifications for the per-recipient limits (throttle.ts).
    listNotifications: jest.fn(async (filters: Record<string, any>, config: Record<string, any> = {}) => {
      const asArray = (v: any) => (v === undefined ? undefined : Array.isArray(v) ? v : [v])
      const templates = asArray(filters.template)
      const statuses = asArray(filters.status)
      const since: Date | undefined = filters.created_at?.$gte
      const found = [...rows.values()].filter(
        (r) =>
          (filters.idempotency_key === undefined || r.idempotency_key === filters.idempotency_key) &&
          (filters.to === undefined || r.to === filters.to) &&
          (filters.resource_type === undefined || r.resource_type === filters.resource_type) &&
          (!templates || templates.includes(r.template)) &&
          (!statuses || statuses.includes(r.status)) &&
          (!since || r.created_at.getTime() >= since.getTime())
      )
      return found
        .slice(0, config.take ?? found.length)
        .map((r) => ({ id: r.id ?? r.idempotency_key, resource_id: r.resource_id }))
    }),
    // Moves a row to another idempotency key (what the real module's update does for a column change).
    updateNotifications: jest.fn(async (data: Record<string, any>) => {
      const row = [...rows.values()].find((r) => (r.id ?? r.idempotency_key) === data.id)
      if (!row) {
        throw new Error(`Notification with id "${data.id}" not found`)
      }
      rows.delete(row.idempotency_key)
      row.idempotency_key = data.idempotency_key
      rows.set(row.idempotency_key, row)
      return row
    }),
    createNotifications: jest.fn(async (input: Record<string, any>) => {
      const key = input.idempotency_key as string
      const existing = rows.get(key)
      if (existing && existing.status === "success") {
        return []
      }
      const row: SentRow = {
        to: input.to,
        template: input.template,
        idempotency_key: key,
        resource_id: input.resource_id,
        resource_type: input.resource_type,
        data: input.data,
        content: input.content,
        status: "success",
        created_at: now(),
      }
      if (options.failWith) {
        row.status = "failure"
        rows.set(key, row)
        throw new Error(options.failWith)
      }
      rows.set(key, row)
      delivered.push(row)
      return [row]
    }),
  }
  return {
    module,
    delivered,
    rows,
    /** Make later sends fail with this message, or succeed again (undefined). */
    setFailure: (message?: string) => {
      options.failWith = message
    },
  }
}

export type World = {
  orders?: RawOrder[]
  payments?: any[]
  fulfillments?: any[]
  orderChangeActions?: any[]
  customers?: any[]
  identities?: any[]
}

export function fakeContainer(
  world: World = {},
  notificationModule = fakeNotificationModule(),
  extraServices: Record<string, unknown> = {}
) {
  const logs: { level: string; message: string }[] = []
  const logger = {
    info: (m: string) => logs.push({ level: "info", message: m }),
    warn: (m: string) => logs.push({ level: "warn", message: m }),
    error: (m: string) => logs.push({ level: "error", message: m }),
  }
  const auth = { updateAuthIdentities: jest.fn(async () => []) }
  const query = {
    graph: jest.fn(async ({ entity, filters = {} }: { entity: string; filters?: Record<string, any> }) => {
      const list = (rows: any[] = [], pick: (r: any) => boolean) => ({ data: rows.filter(pick) })
      const asArray = (v: any) => (Array.isArray(v) ? v : [v])
      switch (entity) {
        case "order":
          return list(world.orders, (o) => o.id === filters.id)
        case "payment":
          return list(world.payments, (p) => p.id === filters.id)
        case "fulfillment":
          return list(world.fulfillments, (f) => f.id === filters.id)
        case "order_change_action":
          throw new Error("Service with alias \"order_change_action\" was not found.")
        case "customer":
          return list(
            world.customers,
            (c) => (!filters.email || asArray(filters.email).includes(c.email)) && (!filters.id || c.id === filters.id)
          )
        case "provider_identity":
          return list(world.identities, (i) => !filters.entity_id || asArray(filters.entity_id).includes(i.entity_id))
        default:
          return { data: [] }
      }
    }),
  }
  const order = {
    listOrderChangeActions: jest.fn(async (
      filters: Parameters<IOrderModuleService["listOrderChangeActions"]>[0] = {},
      config: Parameters<IOrderModuleService["listOrderChangeActions"]>[1] = {}
    ) => {
      const rows = (world.orderChangeActions ?? []).filter((action) =>
        Object.entries(filters).every(([key, value]) => action[key] === value))
      const skip = config.skip ?? 0
      return rows.slice(skip, config.take === null ? undefined : skip + (config.take ?? 15))
    }),
  } satisfies Pick<IOrderModuleService, "listOrderChangeActions">
  const services: Record<string, unknown> = {
    logger,
    notification: notificationModule.module,
    delivery: { listDeliveryHolds: async () => [] },
    emailLifecycle: { listEmailSuppressions: async () => [] },
    locking: { execute: async (_key: string, job: () => Promise<unknown>) => job() },
    query,
    order,
    auth,
    configModule: { projectConfig: { http: { jwtSecret: "test-secret" } } },
    ...extraServices,
  }
  const container = {
    resolve: (key: string) => {
      if (!(key in services)) {
        throw new Error(`not registered: ${key}`)
      }
      return services[key]
    },
  }
  return { container, logs, query, order, auth, ...notificationModule }
}

export function config(overrides: Partial<EmailRuntimeConfig> = {}): EmailRuntimeConfig {
  return {
    provider: "sendgrid",
    production: true,
    storefrontUrl: "https://shop.example.test",
    backendUrl: "https://api.example.test",
    supportEmail: "help@example.test",
    staffRecipients: ["ops@example.test", "owner@example.test"],
    devAllowlist: [],
    complianceFooter: "[21+ COMPLIANCE PLACEHOLDER]",
    postalAddress: "1 Example Street, Example City, CA 90000",
    ...overrides,
  }
}

export function rawOrder(overrides: Partial<RawOrder> = {}): RawOrder {
  return {
    id: "order_01TEST",
    display_id: 1042,
    custom_display_id: null,
    status: "pending",
    created_at: "2026-10-11T03:00:00.000Z",
    email: "buyer@example.test",
    currency_code: "usd",
    metadata: { age_verification: { attested_at: "2026-10-11T20:00:00.000Z" } },
    customer: { first_name: "Sam", has_account: true },
    total: { numeric_: 56.99 },
    item_subtotal: { numeric_: 44 },
    shipping_total: { numeric_: 12.99 },
    discount_total: { numeric_: 0 },
    tax_total: { numeric_: 0 },
    items: [
      { title: "Pre-roll", product_title: "Blue Dream Pre-roll", variant_title: "1 g", quantity: { numeric_: 2 }, unit_price: { numeric_: 12 }, total: { numeric_: 24 } },
      { title: "Gummies", product_title: "Gummies", variant_title: "Default", quantity: { numeric_: 1 }, unit_price: { numeric_: 20 }, total: { numeric_: 20 } },
    ],
    shipping_address: { first_name: "Sam", last_name: "Example", address_1: "1 Test Street", city: "Testville", province: "CA", postal_code: "90000" },
    shipping_methods: [{ name: "Standard Shipping" }],
    payment_collections: [
      {
        status: "authorized",
        payments: [],
        payment_sessions: [],
      },
    ],
    ...overrides,
  }
}

export const CASHAPP_SESSION = {
  provider_id: "pp_cashapp_default",
  status: "authorized",
  data: {
    provider: "cashapp",
    session_id: "payses_INTERNAL_ID",
    cashtag: "RapidFireTest",
    amount: "56.99",
    amount_cents: 5699,
    reference: "RF-7K2Q",
    pay_url: "https://cash.app/$RapidFireTest/56.99",
    expires_at: "2026-10-12T03:00:00.000Z",
  },
}

export const CRYPTO_SESSION = {
  provider_id: "pp_crypto_default",
  status: "authorized",
  data: {
    session_id: "payses_CRYPTO_INTERNAL",
    chain: "polygon",
    token: "usdc",
    symbol: "USDC",
    address: "0xTESTADDRESS000000000000000000000000dead",
    amount: "56994217",
    amount_display: "56.994217",
    dust: "4217",
    expires_at: "2026-10-11T03:30:00.000Z",
    payment_notes: ["Send exactly the amount shown."],
    tx: { hash: "0xSECRETTXHASH", status: "confirmed", confirmations: 70 },
    verification: { signature: "SIGNATURE_MUST_NOT_LEAK", verified_at: "2026-10-11T03:01:00.000Z" },
  },
}
