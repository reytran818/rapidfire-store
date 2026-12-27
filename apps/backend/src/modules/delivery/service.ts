import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils"
import {
  areaFor,
  deliverySettingsSchema,
  generateWindows,
  normalizeZip,
  windowLabel,
  windowProblem,
} from "../../lib/delivery/windows"
import { decideDeliveryGuard } from "../../lib/delivery/guard"
import DeliverySetting from "./models/delivery-setting"
import DeliveryHold from "./models/delivery-hold"
import DeliveryNotice from "./models/delivery-notice"
import DeliveryPayment from "./models/delivery-payment"

type Tx = Context<SqlEntityManager>
export type DeliveryHoldRow = {
  id: string
  cart_id: string
  order_id: string | null
  zip: string
  start: string
  end: string
  day: string
  expires_at: Date | null
  released_at: Date | null
  needs_attention: boolean
  attention_reason: string | null
  eta: string | null
}
export type DeliveryMutation = {
  action:
    | "reserve"
    | "release"
    | "reset"
    | "validate"
    | "bind"
    | "commit"
    | "move"
    | "cancel"
  cart_id: string
  zip?: string
  start?: string
  collection_id?: string
  order_id?: string
  attempts_retired?: boolean
  money_moved?: boolean
  payment_started_at?: string | null
  now?: Date
}
function refuse(message: string, code?: string): never {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message, code)
}

class DeliveryModuleService extends MedusaService({
  DeliverySetting,
  DeliveryHold,
  DeliveryPayment,
  DeliveryNotice,
}) {
  async settings(context: Tx = {}) {
    const [row] = await this.listDeliverySettings(
      { scope: "global" },
      { take: 1 },
      context,
    )
    return deliverySettingsSchema.parse(row?.data ?? {})
  }

  @InjectManager()
  async replaceSettings(
    data: unknown,
    actor: string | null,
    @MedusaContext() context: Tx = {},
  ) {
    return this.replaceSettings_(data, actor, context)
  }

  @InjectTransactionManager()
  protected async replaceSettings_(
    data: unknown,
    actor: string | null,
    @MedusaContext() context: Tx = {},
  ) {
    const settings = deliverySettingsSchema.parse(data)
    await context.transactionManager!.execute(
      "select pg_advisory_xact_lock(hashtext(?))",
      ["delivery:settings"],
    )
    const [row] = await this.listDeliverySettings(
      { scope: "global" },
      { take: 1 },
      context,
    )
    if (row) await this.deleteDeliverySettings([row.id], context)
    await this.createDeliverySettings(
      { scope: "global", data: settings, updated_by: actor },
      context,
    )
    return settings
  }

  async hold(
    cartId: string,
    context: Tx = {},
  ): Promise<DeliveryHoldRow | null> {
    const [row] = await this.listDeliveryHolds(
      { cart_id: cartId },
      { take: 1 },
      context,
    )
    return (row as unknown as DeliveryHoldRow) ?? null
  }

  // The installation marker is written once by migration, never by settings edits.
  async installationTime(context: Tx = {}) {
    const [row] = await this.listDeliverySettings(
      { scope: "installation" },
      { take: 1 },
      context,
    )
    const value = row?.data?.installed_at
    const time = typeof value === "string" ? new Date(value) : null
    return time && Number.isFinite(time.getTime()) ? time : null
  }

  async paymentBinding(
    cartId: string,
    collectionId?: string,
    context: Tx = {},
  ) {
    const [byCart] = await this.listDeliveryPayments(
      { cart_id: cartId },
      { take: 1 },
      context,
    )
    const [byCollection] = collectionId
      ? await this.listDeliveryPayments(
          { collection_id: collectionId },
          { take: 1 },
          context,
        )
      : []
    if (byCollection && byCollection.cart_id !== cartId)
      refuse(
        "Delivery window was not recorded for this cart; payment belongs to another cart",
      )
    if (
      byCart &&
      collectionId &&
      byCart.collection_id !== collectionId &&
      byCart.collection_id !== `cart:${cartId}`
    )
      refuse("Delivery payment belongs to another payment collection")
    return byCart ?? byCollection ?? null
  }

  async preFeatureAttempt(startedAt?: string | null, context: Tx = {}) {
    const installed = await this.installationTime(context)
    const started = startedAt ? Date.parse(startedAt) : NaN
    return (
      !!installed && Number.isFinite(started) && started < installed.getTime()
    )
  }

  async occupancy(
    start: string,
    end: string,
    now: Date,
    exceptId?: string,
    context: Tx = {},
  ) {
    // Count overlapping promises, including windows saved under an earlier schedule.
    const rows = await this.listDeliveryHolds(
      { start: { $lt: end }, end: { $gt: start }, released_at: null },
      { take: null },
      context,
    )
    return rows.filter(
      (h) =>
        h.id !== exceptId &&
        (h.order_id || !h.expires_at || new Date(h.expires_at) > now),
    ).length
  }

  @InjectManager()
  async mutate(input: DeliveryMutation, @MedusaContext() context: Tx = {}) {
    return this.mutate_(input, context)
  }

  @InjectTransactionManager()
  protected async mutate_(
    input: DeliveryMutation,
    @MedusaContext() context: Tx = {},
  ): Promise<DeliveryHoldRow | null> {
    const manager = context.transactionManager as SqlEntityManager
    const now = input.now ?? new Date()
    await manager.execute("select pg_advisory_xact_lock(hashtext(?))", [
      `delivery:cart:${input.cart_id}`,
    ])
    await manager.execute("select pg_advisory_xact_lock_shared(hashtext(?))", [
      "delivery:settings",
    ])
    const settings = await this.settings(context)
    let hold = await this.hold(input.cart_id, context)
    // A day lock also serializes overlaps from an earlier window-length setting.
    const days = [
      ...new Set(
        [
          hold?.day,
          input.start
            ? new Intl.DateTimeFormat("en-CA", {
                timeZone: "America/Los_Angeles",
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
              }).format(new Date(input.start))
            : null,
        ].filter(Boolean) as string[],
      ),
    ].sort()
    for (const day of days)
      await manager.execute("select pg_advisory_xact_lock(hashtext(?))", [
        `delivery:day:${day}`,
      ])
    const lockKeys = [
      ...new Set([hold?.start, input.start].filter(Boolean) as string[]),
    ].sort()
    for (const key of lockKeys)
      await manager.execute("select pg_advisory_xact_lock(hashtext(?))", [
        `delivery:window:${key}`,
      ])
    if (input.action === "reset") {
      if (input.money_moved || hold?.order_id)
        refuse("Payment or an order is already recorded", "shopper_refusal")
      if (!input.attempts_retired)
        refuse("Payment attempts must be retired before resetting delivery")
      const bindings = await this.listDeliveryPayments(
        { cart_id: input.cart_id },
        { take: null },
        context,
      )
      if (bindings.length)
        await this.softDeleteDeliveryPayments(
          bindings.map((b) => b.id),
          {},
          context,
        )
      return hold
    }
    if (["cancel", "release"].includes(input.action)) {
      if (input.action === "release") {
        const [binding] = await this.listDeliveryPayments(
          { cart_id: input.cart_id },
          { take: 1 },
          context,
        )
        if (binding?.enabled)
          refuse(
            "Payment has started for this window. Contact the store to change it.",
            "shopper_refusal",
          )
      }
      if (hold && (!hold.order_id || input.action === "cancel")) {
        await this.updateDeliveryHolds(
          { id: hold.id, released_at: now },
          context,
        )
        return this.hold(input.cart_id, context)
      }
      return hold
    }
    if (input.action === "commit") {
      if (!hold) return null
      if (input.order_id && hold.order_id && hold.order_id !== input.order_id)
        refuse("Delivery hold belongs to another order")
      await this.updateDeliveryHolds(
        { id: hold.id, order_id: input.order_id, expires_at: null },
        context,
      )
      return this.hold(input.cart_id, context)
    }
    if (input.action === "reserve" || input.action === "move") {
      if (
        input.action === "move" &&
        (!hold?.order_id || hold.order_id !== input.order_id)
      )
        refuse("Delivery hold belongs to another order")
      if (!settings.enabled) return null
      const zip = normalizeZip(input.zip)
      if (!areaFor(settings, zip))
        refuse(
          settings.outside_message ||
            "This ZIP code is outside the delivery area.",
          "shopper_refusal",
        )
      const window = generateWindows(settings, zip!, now).find(
        (w) => w.start === input.start,
      )
      if (!window)
        refuse(
          "That delivery window is no longer available. Choose another window.",
          "shopper_refusal",
        )
      if (
        (await this.occupancy(
          window.start,
          window.end,
          now,
          hold?.id,
          context,
        )) >= settings.capacity
      )
        refuse("That delivery window is full. Choose another window.", "shopper_refusal")
      const [binding] = await this.listDeliveryPayments(
        { cart_id: input.cart_id },
        { take: 1 },
        context,
      )
      if (
        input.action === "reserve" &&
        binding?.enabled &&
        (binding.start !== window.start ||
          binding.end !== window.end ||
          binding.zip !== zip)
      )
        refuse(
          "Payment has started for this window. Contact the store to change it.",
          "shopper_refusal",
        )
      if (hold?.order_id && input.action !== "move")
        refuse("This cart already has an order", "shopper_refusal")
      const changedOrderId =
        input.action === "move" &&
        hold?.order_id &&
        (hold.start !== window.start || hold.end !== window.end)
          ? hold.order_id
          : null
      const data = {
        cart_id: input.cart_id,
        zip: zip!,
        start: window.start,
        end: window.end,
        day: window.day,
        expires_at:
          input.action === "move"
            ? null
            : new Date(now.getTime() + 15 * 60_000),
        released_at: null,
        needs_attention: false,
        attention_reason: null,
      }
      if (hold)
        await this.updateDeliveryHolds({ id: hold.id, ...data }, context)
      else await this.createDeliveryHolds(data, context)
      if (changedOrderId) {
        await this.createDeliveryNotices(
          { order_id: changedOrderId, start: window.start, end: window.end },
          context,
        )
      }
      return this.hold(input.cart_id, context)
    }
    let binding = await this.paymentBinding(
      input.cart_id,
      input.collection_id,
      context,
    )
    // Review can create the first collection after recording a cart-only
    // promise. Adopt only that cart's provisional binding, never a real foreign
    // collection. The caller supplies the collection from the server cart query.
    if (
      binding &&
      input.collection_id &&
      binding.collection_id === `cart:${input.cart_id}` &&
      input.collection_id !== binding.collection_id
    ) {
      await this.updateDeliveryPayments(
        { id: binding.id, collection_id: input.collection_id },
        context,
      )
      binding = { ...binding, collection_id: input.collection_id }
    }
    if (
      !binding &&
      settings.enabled &&
      input.money_moved &&
      input.collection_id &&
      (await this.preFeatureAttempt(input.payment_started_at, context))
    ) {
      await this.createDeliveryPayments(
        {
          cart_id: input.cart_id,
          collection_id: input.collection_id,
          enabled: false,
          needs_attention: true,
          zip: "",
          start: "",
          end: "",
          day: "",
        },
        context,
      )
      binding = await this.paymentBinding(
        input.cart_id,
        input.collection_id,
        context,
      )
    }
    const bound = !!binding
    if (input.money_moved && binding && !binding.enabled) {
      if (settings.enabled && !binding.needs_attention)
        await this.updateDeliveryPayments(
          { id: binding.id, needs_attention: true },
          context,
        )
      if (!hold) return null
      await this.updateDeliveryHolds(
        {
          id: hold.id,
          needs_attention: true,
          attention_reason:
            "Payment started while delivery windows were off; review the later selection",
          expires_at: hold.order_id
            ? null
            : new Date(now.getTime() + 15 * 60_000),
        },
        context,
      )
      return this.hold(input.cart_id, context)
    }
    if (
      !settings.enabled &&
      !binding &&
      ["bind", "validate"].includes(input.action) &&
      input.collection_id
    ) {
      await this.createDeliveryPayments(
        {
          collection_id: input.collection_id,
          cart_id: input.cart_id,
          enabled: false,
          zip: "",
          start: "",
          end: "",
          day: "",
        },
        context,
      )
      return null
    }
    if (binding && !binding.enabled && !input.money_moved && settings.enabled)
      refuse(
        "Payment started before delivery windows were enabled. Contact the store or start a new cart.",
        "shopper_refusal",
      )
    if (input.money_moved && binding?.enabled) {
      // Restore the immutable payment promise, even if its hold expired or staff closed it.
      if (
        hold &&
        (hold.cart_id !== binding.cart_id ||
          (input.order_id && hold.order_id && hold.order_id !== input.order_id))
      )
        refuse("Delivery payment belongs to another cart or order")
      const data = {
        cart_id: binding.cart_id,
        zip: binding.zip,
        start: binding.start,
        end: binding.end,
        day: binding.day,
        expires_at: hold?.order_id
          ? null
          : new Date(now.getTime() + 15 * 60_000),
        released_at: null,
      }
      if (hold)
        await this.updateDeliveryHolds({ id: hold.id, ...data }, context)
      else await this.createDeliveryHolds(data, context)
      hold = await this.hold(input.cart_id, context)
    }
    // A requote may renew the same promise after its short hold expires.
    // Never rewrite the binding, and count the renewed hold against capacity.
    let renewing = false
    if (
      input.action === "bind" &&
      !input.money_moved &&
      binding?.enabled &&
      hold &&
      !hold.order_id &&
      !hold.released_at &&
      hold.cart_id === binding.cart_id &&
      hold.zip === binding.zip &&
      hold.start === binding.start &&
      hold.end === binding.end &&
      hold.expires_at &&
      new Date(hold.expires_at) <= now
    ) {
      hold = { ...hold, expires_at: new Date(now.getTime() + 15 * 60_000) }
      renewing = true
    }
    const used = hold
      ? (await this.occupancy(
          hold.start,
          hold.end,
          now,
          renewing ? hold.id : undefined,
          context,
        )) + (renewing ? 1 : 0)
      : 0
    const problem =
      (!settings.enabled && input.money_moved && binding?.enabled
        ? "Delivery windows were disabled after payment."
        : null) ??
      windowProblem(
        settings,
        input.cart_id,
        input.zip ?? "",
        hold ? { ...hold, label: windowLabel(hold.start, hold.end) } : null,
        used,
        now,
      )
    const decision = decideDeliveryGuard(
      settings.enabled || (!!input.money_moved && !!binding?.enabled),
      problem,
      !!input.money_moved,
      bound,
    )
    if (decision.refuse) refuse(decision.refuse, "shopper_refusal")
    if (!settings.enabled && !binding?.enabled) return hold
    if (!hold) refuse("Choose a delivery window before payment.", "shopper_refusal")
    if (decision.alert)
      await this.updateDeliveryHolds(
        {
          id: hold.id,
          needs_attention: true,
          attention_reason:
            problem ?? "Delivery settings changed after payment",
        },
        context,
      )
    if (["bind", "validate"].includes(input.action) && !binding) {
      if (!input.collection_id) refuse("No payment collection for this cart")
      await this.createDeliveryPayments(
        {
          collection_id: input.collection_id,
          enabled: true,
          cart_id: hold.cart_id,
          zip: hold.zip,
          start: hold.start,
          end: hold.end,
          day: hold.day,
        },
        context,
      )
    }
    if (!input.money_moved)
      await this.updateDeliveryHolds(
        { id: hold.id, expires_at: new Date(now.getTime() + 15 * 60_000) },
        context,
      )
    return this.hold(input.cart_id, context)
  }
}
export default DeliveryModuleService
