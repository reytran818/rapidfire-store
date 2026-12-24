import { deliveryPaymentRecovery } from "../guard"
import DeliveryModuleService from "../../../modules/delivery/service"
import { availableWindows } from "../availability"
import { deliverySettingsSchema } from "../windows"

const now = new Date("2026-03-09T18:00:00Z")
const binding = {
  id: "binding_a",
  cart_id: "cart_a",
  collection_id: "paycol_a",
  enabled: true,
  zip: "90001",
  start: "2026-03-09T16:00:00Z",
  end: "2026-03-09T17:00:00Z",
  day: "2026-03-09",
}

it.each([
  "expiry",
  "cutoff",
  "closure",
  "removed-area",
  "removed-hours",
  "disabled",
  "removed-hold",
])("preserves server-verified payment recovery after %s", async (change) => {
  const settings = deliverySettingsSchema.parse({
    enabled: change !== "disabled",
    areas: [
      { name: "Test", zips: [change === "removed-area" ? "90002" : "90001"] },
    ],
    hours: {
      "1": {
        open: "09:00",
        close: change === "removed-hours" ? "09:30" : "17:00",
      },
    },
    cutoff: change === "cutoff" ? "10:00" : "16:00",
    closed_dates: change === "closure" ? ["2026-03-09"] : [],
  })
  const services = {
    delivery: {
      settings: async () => settings,
      hold: async () =>
        change === "removed-hold"
          ? null
          : {
              ...binding,
              id: "hold_a",
              expires_at: new Date("2026-03-09T15:15:00Z"),
              released_at: null,
            },
      paymentBinding: async () => binding,
      listDeliveryHolds: async () => [],
      installationTime: async () => new Date("2026-03-09T14:00:00Z"),
    },
    query: {
      graph: async () => ({
        data: [
          {
            id: "cart_a",
            payment_collection: {
              id: "paycol_a",
              payment_sessions: [
                {
                  provider_id: "pp_crypto_default",
                  status: "pending",
                  data: { pending_tx: "hash" },
                },
              ],
            },
          },
        ],
      }),
    },
  }
  const result = await availableWindows(
    { resolve: (key) => services[key] },
    "90001",
    "cart_a",
    now,
  )
  expect(result.payment_recovery).toBe(true)
  expect(result.selected?.start).toBe(binding.start)
})

it("does not grant recovery from shopper metadata on an unbound pending payment", async () => {
  const services = {
    delivery: {
      settings: async () =>
        deliverySettingsSchema.parse({
          enabled: true,
          areas: [{ name: "Test", zips: ["90001"] }],
          hours: { "1": { open: "09:00", close: "17:00" } },
        }),
      hold: async () => null,
      paymentBinding: async () => null,
      listDeliveryHolds: async () => [],
    },
    query: {
      graph: async () => ({
        data: [
          {
            id: "cart_a",
            metadata: { payment_recovery: true },
            payment_collection: {
              id: "paycol_a",
              payment_sessions: [{ status: "pending" }],
            },
          },
        ],
      }),
    },
  }
  const result = await availableWindows(
    { resolve: (key) => services[key] },
    "90001",
    "cart_a",
    now,
  )
  expect(result.payment_recovery).toBe(false)
  expect(result.selected).toBeNull()
})

it.each(["pending", "requires_more", "pending_authorization"])(
  "keeps a bound attempt's status controls available before settlement is observed: %s",
  async (status) => {
    const services = {
      delivery: {
        settings: async () =>
          deliverySettingsSchema.parse({
            enabled: true,
            areas: [{ name: "Test", zips: ["90001"] }],
            hours: { "1": { open: "09:00", close: "17:00" } },
            closed_dates: ["2026-03-09"],
          }),
        hold: async () => null,
        paymentBinding: async () => binding,
        listDeliveryHolds: async () => [],
      },
      query: {
        graph: async () => ({
          data: [
            {
              id: "cart_a",
              payment_collection: {
                id: "paycol_a",
                payment_sessions: [{ id: "ps_a", status }],
              },
            },
          ],
        }),
      },
    }
    const result = await availableWindows(
      { resolve: (key) => services[key] },
      "90001",
      "cart_a",
      now,
    )
    expect(result.payment_recovery).toBe(true)
    expect(result.selected?.start).toBe(binding.start)
  },
)

it.each(
  ["pending", "requires_more", "pending_authorization"].flatMap((status) =>
    ["historical", "new", "missing", "invalid", "mixed"].map((kind) => [
      status,
      kind,
    ]),
  ),
)(
  "uses only server timestamps for unbound recovery: %s %s",
  async (status, kind) => {
    const service = Object.create(DeliveryModuleService.prototype)
    service.installationTime = async () => new Date("2026-03-09T14:00:00Z")
    service.paymentBinding = async () => null
    const old = {
      status,
      provider_id: "pp_crypto_default",
      created_at: "2026-03-09T13:00:00Z",
      data: {},
    }
    const sessions =
      kind === "mixed"
        ? [old, { ...old, created_at: "2026-03-09T15:00:00Z" }]
        : [
            {
              ...old,
              created_at:
                kind === "historical"
                  ? old.created_at
                  : kind === "new"
                    ? "2026-03-09T15:00:00Z"
                    : kind === "invalid"
                      ? "bad"
                      : null,
            },
          ]
    const services = {
      delivery: service,
      query: {
        graph: async () => ({
          data: [
            {
              id: "cart_a",
              metadata: { payment_recovery: true },
              payment_collection: {
                id: "paycol_a",
                payment_sessions: sessions,
              },
            },
          ],
        }),
      },
    }
    const result = await deliveryPaymentRecovery(
      { resolve: (key) => services[key] },
      "cart_a",
    )
    expect(result.eligible).toBe(kind === "historical")
    expect(result.binding).toBeNull()
  },
)

it.each(["live", "expired", "submitted", "historical"])(
  "publishes separate status, renewal and reselection capabilities: %s",
  async (kind) => {
    const service = Object.create(DeliveryModuleService.prototype)
    service.installationTime = async () => new Date("2026-03-09T14:00:00Z")
    service.paymentBinding = async () =>
      kind === "historical" ? null : (binding as any)
    const services = {
      delivery: service,
      cryptoLedger: { listCryptoSessionStates: async () => [] },
      query: {
        graph: async () => ({
          data: [
            {
              id: "cart_a",
              payment_collection: {
                id: "paycol_a",
                payment_sessions: [
                  {
                    id: "ps_a",
                    provider_id: "pp_crypto_default",
                    status: "pending",
                    created_at: "2026-03-09T13:00:00Z",
                    data: {
                      chain: "ethereum",
                      quoted_at: "2026-03-09T12:00:00Z",
                      not_after:
                        kind === "expired"
                          ? "2026-03-09T13:00:00Z"
                          : "2099-01-01T00:00:00Z",
                      ...(kind === "submitted"
                        ? { pending_tx: { hash: "hash" } }
                        : {}),
                    },
                  },
                ],
              },
            },
          ],
        }),
      },
    }
    const result = await deliveryPaymentRecovery(
      { resolve: (key) => services[key] },
      "cart_a",
    )
    expect(result.eligible).toBe(true)
    expect(result.reselection).toBe(kind === "expired")
    expect(result.renewal).toBe(kind === "live" || kind === "expired")
  },
)
