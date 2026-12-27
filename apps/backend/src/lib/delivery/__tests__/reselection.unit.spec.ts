import { EventEmitter } from "node:events"
import { withDeliveryPayment } from "../routes"
import { bindDeliveryPaymentWorkflow } from "../../../workflows/delivery/mutate"
import { reselectDeliveryWindow } from "../reselection"
import { deletePaymentSessionsWorkflow } from "@medusajs/core-flows"

jest.mock("@medusajs/core-flows", () => ({
  deletePaymentSessionsWorkflow: jest.fn(),
}))

function fixture(sessions: any[] = []) {
  const events: string[] = []
  let live = sessions
  const mutate = jest.fn(async (input) => {
    events.push(input.action)
    return null
  })
  const ledger = { listCryptoSessionStates: jest.fn(async () => []) }
  const services = {
    cryptoLedger: ledger,
    delivery: { mutate, paymentBinding: async () => null },
    locking: { execute: async (_key, job) => job() },
    query: {
      graph: async ({ entity }) => ({
        data:
          entity === "payment_session"
            ? [{ payment_collection: { cart: { id: "cart_a" } } }]
            : [
                {
                  id: "cart_a",
                  shipping_address: { postal_code: "90001" },
                  payment_collection: {
                    id: "paycol_a",
                    payment_sessions: live,
                  },
                },
              ],
      }),
    },
  }
  const deleteWorkflow = deletePaymentSessionsWorkflow as unknown as jest.Mock
  deleteWorkflow.mockReturnValue({
    run: async () => {
      events.push("retire")
      live = []
    },
  })
  return {
    container: { resolve: (key) => services[key] } as any,
    mutate,
    ledger,
    events,
  }
}

it.each(
  [
    [],
    [{ id: "ps_a", status: "error" }],
    [{ id: "ps_a", status: "canceled" }],
  ].map((sessions) => [sessions]),
)(
  "retires unsuccessful attempts before resetting and reserving: %j",
  async (sessions) => {
    const f = fixture(sessions)
    await reselectDeliveryWindow(f.container, {
      action: "reserve",
      cart_id: "cart_a",
      start: "2030-01-01T18:00:00Z",
    })
    expect(f.events).toEqual(
      sessions.length ? ["retire", "reset", "reserve"] : ["reset", "reserve"],
    )
    expect(f.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ zip: "90001" }),
    )
  },
)

it.each([
  "pending",
  "requires_more",
  "pending_authorization",
  "authorized",
  "captured",
  "unknown",
])("preserves attempts which can still settle: %s", async (status) => {
  const f = fixture([{ id: "ps_a", status }])
  await expect(
    reselectDeliveryWindow(f.container, {
      action: "reserve",
      cart_id: "cart_a",
    }),
  ).rejects.toThrow(/Payment/)
  expect(f.mutate).not.toHaveBeenCalled()
})

it("preserves a submitted crypto payment even with a terminal session status", async () => {
  const f = fixture([
    {
      id: "ps_a",
      status: "error",
      provider_id: "pp_crypto_default",
      data: { pending_tx: "hash" },
    },
  ])
  await expect(
    reselectDeliveryWindow(f.container, {
      action: "release",
      cart_id: "cart_a",
    }),
  ).rejects.toThrow(/Payment/)
  expect(f.mutate).not.toHaveBeenCalled()
})

it("keeps the binding when provider retirement fails", async () => {
  const f = fixture([{ id: "ps_a", status: "error" }])
  const deleteWorkflow = deletePaymentSessionsWorkflow as unknown as jest.Mock
  deleteWorkflow.mockReturnValue({
    run: async () => {
      throw new Error("Provider unavailable")
    },
  })
  await expect(
    reselectDeliveryWindow(f.container, {
      action: "release",
      cart_id: "cart_a",
    }),
  ).rejects.toThrow(/Provider/)
  expect(f.mutate).not.toHaveBeenCalled()
})

it.each(
  ["success", "failure"].flatMap((outcome) =>
    (["cart", "submission"] as const).map(
      (source) => [outcome, source] as const,
    ),
  ),
)(
  "holds the attempt lock until the handler settles: %s %s",
  async (outcome, source) => {
    const pending = new Map<string, Promise<unknown>>()
    const f = fixture()
    const original = f.container.resolve
    f.container.resolve = (key) =>
      key === "locking"
        ? {
            execute: (key, job) => {
              const result = (pending.get(key) ?? Promise.resolve()).then(job)
              pending.set(
                key,
                result.catch(() => undefined),
              )
              return result
            },
          }
        : original(key)
    let endpointStarted!: () => void
    let finishProvider!: () => void
    const started = new Promise<void>((done) => {
      endpointStarted = done
    })
    const provider = new Promise<void>((done) => {
      finishProvider = done
    })
    const response = new EventEmitter()
    const req = {
      scope: f.container,
      params: { id: "ps_a" },
      body: { cart_id: "cart_a" },
    } as any
    const bindWorkflow = bindDeliveryPaymentWorkflow as unknown as jest.Mock
    bindWorkflow.mockReturnValue({ run: async () => undefined })
    const initiation = withDeliveryPayment(req, source, async () => {
      endpointStarted()
      await provider
      if (outcome === "failure") throw new Error("Initiation failed")
    })
    const settled = Promise.allSettled([initiation])
    await started
    const selection = reselectDeliveryWindow(f.container, {
      action: "release",
      cart_id: "cart_a",
    })
    response.emit("close")
    await new Promise((done) => setImmediate(done))
    expect(f.mutate).not.toHaveBeenCalled()
    finishProvider()
    expect((await settled)[0].status).toBe(
      outcome === "success" ? "fulfilled" : "rejected",
    )
    await selection
    expect(f.events).toEqual(["reset", "release"])
  },
)

jest.mock("../../../workflows/delivery/mutate", () => ({
  bindDeliveryPaymentWorkflow: jest.fn(),
}))

it.each(["future", "missing", "expired"])(
  "retires a failed crypto quote only after its stored deadline: %s",
  async (deadline) => {
    const clock = jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-03-09T16:00:00Z"))
    try {
      const f = fixture([
        {
          id: "ps_a",
          status: "error",
          provider_id: "pp_crypto_default",
          data: {
            chain: "ethereum",
            quoted_at: "2026-03-09T15:00:00Z",
            not_after:
              deadline === "missing"
                ? null
                : deadline === "future"
                  ? "2026-03-09T16:01:00Z"
                  : "2026-03-09T15:59:00Z",
          },
        },
      ])
      const operation = reselectDeliveryWindow(f.container, {
        action: "release",
        cart_id: "cart_a",
      })
      if (deadline === "expired") {
        await expect(operation).resolves.toBeNull()
        expect(f.events).toEqual(["retire", "reset", "release"])
      } else {
        await expect(operation).rejects.toThrow(/Payment/)
        expect(f.mutate).not.toHaveBeenCalled()
      }
    } finally {
      clock.mockRestore()
    }
  },
)

it.each(["pending", "error", "canceled"])(
  "retires an expired unsubmitted crypto attempt regardless of unsuccessful status: %s",
  async (status) => {
    const f = fixture([
      {
        id: "ps_a",
        status,
        provider_id: "pp_crypto_default",
        data: {
          chain: "ethereum",
          quoted_at: "2020-01-01T00:00:00Z",
          not_after: "2020-01-01T01:00:00Z",
        },
      },
    ])
    await reselectDeliveryWindow(f.container, {
      action: "reserve",
      cart_id: "cart_a",
      start: "2030-01-01T18:00:00Z",
    })
    expect(f.events).toEqual(["retire", "reset", "reserve"])
  },
)

it("renews the identical bound promise without retiring a pending quote", async () => {
  const f = fixture([
    { id: "ps_a", status: "pending", provider_id: "pp_crypto_default" },
  ])
  const original = f.container.resolve
  f.container.resolve = (key) =>
    key === "delivery"
      ? {
          mutate: f.mutate,
          paymentBinding: async () => ({
            enabled: true,
            start: "2030-01-01T18:00:00Z",
            zip: "90001",
          }),
        }
      : original(key)
  await reselectDeliveryWindow(f.container, {
    action: "reserve",
    cart_id: "cart_a",
    start: "2030-01-01T18:00:00Z",
  })
  expect(f.events).toEqual(["reserve"])
})

it.each([
  { provider_id: "pp_crypto_default", data: {} },
  {
    provider_id: "pp_crypto_default",
    data: {
      chain: "ethereum",
      quoted_at: "2020-01-01T00:00:00Z",
      not_after: "bad",
    },
  },
  {
    provider_id: "pp_crypto_default",
    data: {
      chain: "ethereum",
      quoted_at: "2020-01-01T00:00:00Z",
      not_after: "2099-01-01T00:00:00Z",
    },
  },
  ...["pending_tx", "tx", "verification"].map((key) => ({
    provider_id: "pp_crypto_default",
    data: {
      chain: "ethereum",
      quoted_at: "2020-01-01T00:00:00Z",
      not_after: "2020-01-01T01:00:00Z",
      [key]: { hash: "hash" },
    },
  })),
  {
    provider_id: "pp_octopay_native",
    data: { not_after: "2020-01-01T01:00:00Z" },
  },
])("preserves potentially settling pending attempts: %j", async (session) => {
  const f = fixture([{ id: "ps_a", status: "pending", ...session }])
  await expect(
    reselectDeliveryWindow(f.container, {
      action: "release",
      cart_id: "cart_a",
    }),
  ).rejects.toThrow(/Payment/)
  expect(f.events).toEqual([])
})

it.each([
  "idle",
  "awaiting",
  "confirming",
  "verified",
  "expired",
  "unavailable",
])(
  "preserves ledger-only crypto submissions during retirement: %s",
  async (status) => {
    const f = fixture([
      {
        id: "ps_a",
        status: "pending",
        provider_id: "pp_crypto_default",
        data: {
          chain: "ethereum",
          quoted_at: "2020-01-01T00:00:00Z",
          not_after: "2020-01-01T01:00:00Z",
        },
      },
    ])
    f.ledger.listCryptoSessionStates.mockImplementation(async () => {
      if (status === "unavailable") throw new Error("Ledger unavailable")
      return [
        { payment_session_id: "ps_a", status, submitted_hashes: ["hash"] },
      ] as any
    })
    await expect(
      reselectDeliveryWindow(f.container, {
        action: "release",
        cart_id: "cart_a",
      }),
    ).rejects.toThrow(/Payment/)
    expect(f.events).toEqual([])
  },
)

it.each(["pending", "error"])("tags payment locks before and after retirement (%s)", async (status) => {
  const f = fixture([{ id: "ps_a", status }])
  // Even if retirement returned successfully, the second read may still see a session.
  jest.mocked(deletePaymentSessionsWorkflow).mockReturnValue({ run: async () => {} } as never)
  await expect(reselectDeliveryWindow(f.container, {
    action: "release",
    cart_id: "cart_a",
  })).rejects.toMatchObject({
    code: "shopper_refusal",
    message: expect.stringContaining(status === "pending" ? "being processed" : "Payment changed"),
  })
  expect(f.mutate).not.toHaveBeenCalled()
})
