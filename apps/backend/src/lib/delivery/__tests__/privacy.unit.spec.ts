import { deletionBlockers } from "../../data-requests/engine"
import { exportBundle } from "../../data-requests/privacy"
import { installErasureWriteGuards } from "../../data-requests/writer-guard"
import { recordKey } from "../../data-requests/erasure-state"

describe("delivery data privacy", () => {
  it.each(["delivery_holds", "delivery_payments", "delivery_notices"])(
    "keeps %s behind the existing delivery retention blocker",
    (section) => {
      expect(
        deletionBlockers({ [section]: [{ id: "delivery_a" }] }).some(
          (message) => message.includes("Delivery windows"),
        ),
      ).toBe(true)
    },
  )
  it("discloses owned window fields without staff diagnostics or private references", () => {
    const bundle = exportBundle({
      delivery_holds: [
        {
          id: "hold_a",
          cart_id: "cart_a",
          zip: "90001",
          start: "2030-01-01T18:00:00Z",
          attention_reason: "private triage",
          needs_attention: true,
        },
      ],
      delivery_payments: [
        {
          id: "promise_a",
          cart_id: "cart_a",
          start: "2030-01-01T18:00:00Z",
          collection_id: "private_collection",
        },
      ],
      delivery_notices: [
        {
          id: "notice_a",
          order_id: "order_a",
          kind: "out",
          source_key: "private_source",
        },
      ],
    })
    expect(bundle.data.delivery_holds[0].zip).toBe("90001")
    expect(JSON.stringify(bundle)).not.toContain("private_")
    expect(JSON.stringify(bundle)).not.toContain("private triage")
    expect(bundle.data.delivery_holds[0]).not.toHaveProperty("needs_attention")
  })
  it("guards the custom mutation before acquiring reservation locks or writing erased cart data", async () => {
    const mutate = jest.fn(async (input) => input)
    const services = {
      delivery: { mutate },
      locking: {
        execute: async (_key: string, job: () => Promise<unknown>) => job(),
      },
      emailLifecycle: {
        listEmailSuppressions: async (filter: { email: string[] }) =>
          filter.email.includes(recordKey("cart_erased"))
            ? [{ id: "marker" }]
            : [],
      },
    }
    installErasureWriteGuards(
      { resolve: (key) => services[key as keyof typeof services] },
      ["delivery"],
    )
    await expect(
      services.delivery.mutate({ action: "reserve", cart_id: "cart_erased" }),
    ).rejects.toThrow("removed")
    expect(mutate).not.toHaveBeenCalled()
    await expect(
      services.delivery.mutate({ action: "reserve", cart_id: "cart_new" }),
    ).resolves.toEqual({ action: "reserve", cart_id: "cart_new" })
  })
})
