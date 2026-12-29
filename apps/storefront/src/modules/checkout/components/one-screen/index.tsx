"use client"

import { saveCheckout, setPaymentMethodPricing } from "@lib/bag/actions"
import type { DeliveryAvailability } from "@lib/data/delivery"
import { tapTick } from "@lib/motion/tap-tick"
import { prefersReducedMotion } from "@lib/motion/tokens"
import type { TrackItem } from "@lib/tracking/types"
import {
  ageErrors,
  detailErrors,
  firstError,
  readFields,
  savableFields,
  withoutError,
  type CheckoutFields,
  type FieldErrors,
} from "@lib/util/checkout-fields"
import { deliveryFor, totalsWith, type AddressValues, type CheckoutDetails, type CheckoutTotals, type DeliveryChoice, type PaymentChoice } from "@lib/util/checkout-view"
import { keepEntries } from "@lib/util/keep-entries"
import { convertToLocale } from "@lib/util/money"
import { isOctoPayProvider, isOrderedFirst } from "@lib/util/payment-provider"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"
import MeasuredBlock from "@modules/layout/components/measured-block"
import { TrackCheckoutProgress } from "@modules/tracking/commerce-trackers"
import { clsx as clx } from "clsx"
import { usePathname, useRouter } from "next/navigation"
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import CheckoutRetry from "../checkout-retry"
import CheckoutStepNumber from "../checkout-step-number"
import DeliveryWindow from "../delivery-window"
import ErrorMessage from "../error-message"
import { isCashAppCap, PlaceOrderFeedback } from "../place-order"
import SignInAgain from "../sign-in-again"
import Terms from "../terms"
import { Choices } from "./choices"
import { comeBack, leave, ownerOf } from "./entries"
import { AddressFields, Field, FieldError, invalid, SelectField } from "./fields"
import Summary from "./summary"
import { useOrderPress } from "./use-order-press"

const FORM = "checkout-form"
/** After a pause of this length the shopper is done with a field or a choice. */
const PAUSE_MS = 600
/** How long a new total may take before the button stops waiting for it. */
const PRICING_MS = 10_000
/** A press longer than this counts as over: a browser can keep the end of one to itself. */
const HOLD_MS = 3000
/** Where the old addresses of the five steps lead. The first step is the top of the page. */
const PARTS: Record<string, string> = { delivery: "delivery", shipping: "delivery", age: "age", payment: "payment", review: "terms" }
/** The heading that takes the focus when a part has nothing to choose from. */
const HEADINGS: Record<string, string> = { shipping_option_id: "checkout-delivery-title", delivery_window: "delivery-window-heading", provider_id: "checkout-payment-title" }
/** The button that Enter presses before the script is there. */
const ENTERED = "entered"

const ANOTHER = "The account changed, so checkout started over. Check your cart and details."
const NO_DELIVERY = "We couldn’t find a delivery option. Check your address."
const NO_PAYMENT = "You can’t pay right now. Refresh the page to try again."
const SLOW = "Still waiting for an answer. If you reload, check your details before trying again. Retrying this cart checks for an existing order first."

const isText = (element: EventTarget | null): element is HTMLInputElement =>
  element instanceof HTMLInputElement && !["radio", "checkbox", "hidden"].includes(element.type)

/** All that stands in the form. A saved address that was picked before this script is there has not filled in its fields yet. */
const standing = (data: FormData) => JSON.stringify([data.get("saved_address"), readFields(data)])

const Part = ({ id, number, title, children }: { id: string; number: number; title: string; children: React.ReactNode }) => (
  <section id={`checkout-${id}`} aria-labelledby={`checkout-${id}-title`} className="rf-checkout-step">
    <h2 id={`checkout-${id}-title`} tabIndex={-1} className="rf-step-title rf-checkout-task-title mb-3 small:mb-4">
      <CheckoutStepNumber number={number} />
      {title}
    </h2>
    {children}
  </section>
)

const tick = "min-h-5 w-5 shrink-0 accent-action"
const tickLabel = "flex min-h-11 cursor-pointer items-center gap-3 text-body text-fg"

export type CheckoutScreenProps = {
  cartId: string
  /** The account that is signed in. Empty for a guest. */
  owner: string
  /** The part of the page that an old address asks for. */
  step?: string
  details: CheckoutDetails
  /** What the cart holds of the form already (`savableFields`). */
  held: CheckoutFields
  /** What is bought (`cartGoods`). */
  goods: string
  totals: CheckoutTotals
  deliveries: DeliveryChoice[]
  windows: DeliveryAvailability
  payments: PaymentChoice[]
  /** Another method may be there: the backend did not say. */
  partial: boolean
  /** The method that is ticked when the page opens. */
  payWith: string
  tracked: TrackItem[]
  count: number
  items: React.ReactNode
  /** Promotion and referral codes and store credit: forms of their own, so they stand beside this one. */
  codes: React.ReactNode
}

/**
 * The whole checkout on one screen: contact, address, delivery, 21+ and payment, with one button. What a shopper typed belongs to
 * the page. It is saved in the background while they go on (`saveCheckout`), and the press sends everything once more and places
 * the order (`submitCheckout`), so a save that got lost costs nothing but time.
 *
 * `whose` is the account that the form belongs to, also when its sign-in ran out. `anew`: the form of another account stood here before.
 */
function Screen(props: CheckoutScreenProps & { whose: string; anew: boolean }) {
  const { cartId, held, totals, deliveries, windows, payments, step } = props
  const form = useRef<HTMLFormElement | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  // Taken once: a cart that is read again, after a promotion code for example, must not touch the fields.
  const [details] = useState(props.details)
  const [address, setAddress] = useState({ id: details.savedId, values: details.shipping, turn: 0 })
  const [same, setSame] = useState(details.same)
  const [wanted, setWanted] = useState(totals.shipping_methods[0]?.shipping_option_id ?? undefined)
  /** Empty until a way to pay has been shown. When the cart has an open payment with one that is gone, that one counts from the start. */
  const [payWith, setPayWith] = useState(payments.some(({ id }) => id === props.payWith) ? "" : props.payWith)
  /** The choices that the shopper ticked, by their name. How to pay also from an earlier visit. */
  const byHand = useRef<Record<string, string>>({})
  const paying = useRef("")
  paying.current = payWith
  const [done, setDone] = useState({ details: !!held.email, age: !!held.attested })
  /** What a screen reader says about a mistake that is not where the focus is. */
  const [said, setSaid] = useState("")
  /** The cart belongs to an account whose sign-in ran out. A press that finds it out takes the shopper to the message. */
  const [signedOut, setSignedOut] = useState<"" | "known" | "press">("")
  const [typing, setTyping] = useState(false)
  const [anew, setAnew] = useState(props.anew)

  const delivery = deliveryFor(deliveries, wanted)
  const shown = totalsWith(totals, delivery)
  const free = shown.total <= 0
  const unavailable = !free && payments.length === 0
  // When the one that counts as chosen is gone, nothing takes its place: paying another way is up to the shopper.
  const method = payments.find(({ id }) => id === (payWith || props.payWith))
  const money = convertToLocale({ amount: shown.total, currency_code: shown.currency_code })

  const router = useRouter()
  const pathname = usePathname()
  const read = () => readFields(new FormData(form.current!))
  /** The same words twice in a row are no news to a screen reader, unless something about them is new. */
  const say = (text: string) => setSaid((old) => (text && old === text ? `${text}\u00a0` : text))

  /** The fields that were saved last, as text. Empty when they have to be saved again. */
  const saved = useRef(JSON.stringify(held))
  /** Everything that went to the cart from this page, beginning with what it held. */
  const sent = useRef<CheckoutFields[]>([held])
  const owner = useRef("")
  owner.current = props.whose
  // Before anybody sees the form without it.
  useLayoutEffect(() => {
    const node = form.current!
    const all = sent.current
    const ticks = byHand.current
    const gone = comeBack(node, { cartId, owner: owner.current }, ticks)
    // The page has ticked something else in its place. It must not look as if the shopper had wanted that.
    if (gone.shipping_option_id) setWanted(gone.shipping_option_id)
    if (gone.provider_id) setPayWith(gone.provider_id)
    return () => leave(node, { cartId, owner: owner.current }, details, all, ticks, paying.current)
  }, [cartId, details])

  /** An address that was edited is no longer the saved one. */
  const edited = () => {
    const select = form.current!.querySelector<HTMLSelectElement>('[name="saved_address"]')
    if (select) select.value = ""
    setAddress((old) => (old.id ? { ...old, id: "" } : old))
  }
  /** The phone number that came with an address. */
  const filled = useRef(details.shipping.phone)
  /** Fills in a saved address. "Enter another address" starts with an empty one. */
  const fillIn = (id: string) => {
    const values = details.saved.find((one) => one.id === id)?.values ?? details.blank
    setAddress((old) => ({ id, values, turn: old.turn + 1 }))
    setErrors((old) => Object.fromEntries(Object.entries(old).filter(([name]) => !name.startsWith("shipping_address."))))
    const phone = form.current!.querySelector<HTMLInputElement>('[name="shipping_address.phone"]')!
    // One that was typed stays.
    if (id && (!phone.value || phone.value === filled.current)) phone.value = filled.current = values.phone
  }

  /** Shows what is wrong and takes the shopper to the first of it, within the tap itself: an iPhone opens its keyboard only then. */
  const show = (wrong: FieldErrors) => {
    tapTick()
    const name = firstError(wrong) ?? ""
    const field = form.current?.querySelector<HTMLElement>(`[name="${name}"]:enabled:not([type="hidden"])`)
    flushSync(() => {
      setErrors(wrong)
      // A field is read out with its message when it takes the focus. A heading is not.
      say(field ? "" : (wrong[name] ?? ""))
    })
    const target = field ?? document.getElementById(HEADINGS[name])
    target?.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" })
    target?.focus({ preventScroll: true })
  }

  const order = useOrderPress({
    page: props,
    onFieldErrors: show,
    onSignedOut: () => setSignedOut("press"),
    onPaymentStep: () => {
      const query = new URLSearchParams({ step: "review", ...(isOctoPayProvider(method?.id) ? { pm: method!.id } : {}) })
      router.push(`${pathname}?${query}`)
    },
  })

  // Saved in the background: what is complete, once the shopper pauses, and only when the cart does not hold it.
  const timer = useRef<number>(undefined)
  const away = useRef<number>(undefined)
  const save = (fields: CheckoutFields) => {
    const text = JSON.stringify(fields)
    if (text === saved.current) return
    saved.current = text
    sent.current.push(fields)
    saveCheckout({ cartId, fields }, (result) => {
      if (result.ok) return setSignedOut("")
      // The press saves again and says why it cannot. Worth showing now: that only a sign-in helps, and what is wrong with a field
      // that still holds what was sent.
      saved.current = ""
      if (result.signIn) setSignedOut("known")
      const now = form.current ? read() : {}
      const wrong = Object.fromEntries(Object.entries(result.errors ?? {}).filter(([name]) => now[name] === fields[name]))
      const first = firstError(wrong)
      if (!first) return
      setErrors((old) => ({ ...old, ...wrong }))
      say(wrong[first])
    }).catch(() => { saved.current = "" })
  }
  const pause = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const fields = savableFields(read())
      setDone({ details: !!fields.email, age: !!fields.attested })
      const focus = document.activeElement
      if (!isText(focus) || focus.form !== form.current) save(fields)
    }, PAUSE_MS)
  }

  // A fee or a discount of the method is a line of the cart, so the total is only true once the server has put it there. An order that a
  // code covers has none, so the server is asked as soon as there is something to pay again.
  const line = totals.credit_lines.find((one) => one?.reference?.startsWith("payment_method_"))?.reference ?? null
  const repriced = !!method && !free && method.line !== line
  const [tried, setTried] = useState("")
  const updating = repriced && tried !== method.id
  useEffect(() => {
    if (!repriced) return
    setTried("")
    let current = true
    const settle = () => { if (current) setTried(method.id) }
    // When this fails or takes too long, the press does it again and says that the total changed.
    const patience = setTimeout(settle, PRICING_MS)
    setPaymentMethodPricing(cartId, method.line && method.id).catch(() => undefined).finally(settle)
    return () => {
      current = false
      clearTimeout(patience)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method?.id, line, cartId, repriced])

  const presses = useRef(0)
  const press = () => {
    if (updating) return
    if (unavailable) return show({ provider_id: NO_PAYMENT })
    presses.current += 1
    const data = new FormData(form.current!)
    const fields = readFields(data)
    const wrong: FieldErrors = {
      ...detailErrors(fields),
      ...(fields.shipping_option_id ? {} : { shipping_option_id: delivery ? "Choose a delivery method." : NO_DELIVERY }),
      // Null when this order needs no window.
      ...(data.get("delivery_window") === "" ? { delivery_window: "Reserve a delivery window first." } : {}),
      ...ageErrors(fields),
      ...(fields.provider_id || free ? {} : { provider_id: payments.length ? "Choose how to pay." : NO_PAYMENT }),
    }
    if (firstError(wrong)) return show(wrong)
    clearTimeout(timer.current)
    setErrors({})
    say("")
    setSignedOut("")
    setAnew(false)
    setDone({ details: true, age: true })
    tapTick()
    sent.current.push(fields)
    void order.place({ cartId, fields, shownTotal: shown.total, shownGoods: props.goods, shownWindow: data.get("delivery_window")?.toString() })
  }
  const latest = useRef(press)
  latest.current = press

  /** When the finger or the mouse button went down. */
  const down = useRef(0)
  /** What appears or moves under a tap takes it away from what it was on, so this waits until the tap is over. */
  const afterTap = (run: () => void, ms: number, handle: { current?: number } = {}) => {
    handle.current = window.setTimeout(() => (Date.now() - down.current < HOLD_MS ? afterTap(run, 100, handle) : run()), ms)
  }
  useEffect(() => {
    const hold = (event: PointerEvent) => { if (event.button === 0) down.current = Date.now() }
    const release = () => { down.current = 0 }
    window.addEventListener("pointerdown", hold, true)
    window.addEventListener("pointerup", release, true)
    window.addEventListener("pointercancel", release, true)
    return () => {
      window.removeEventListener("pointerdown", hold, true)
      window.removeEventListener("pointerup", release, true)
      window.removeEventListener("pointercancel", release, true)
    }
  }, [])

  /** How the form stood when this script took over. */
  const taken = useRef("")
  // What was chosen and typed before this script was there, or before the shopper left this page and came back. Done before anything
  // else can happen, a press from before the script (`action`) included.
  useLayoutEffect(() => {
    const data = new FormData(form.current!)
    taken.current = standing(data)
    const fields = readFields(data)
    // The tick of the page itself is no choice of the shopper: what was chosen before can be gone, and that is told below.
    const take = (name: string, shown: string | undefined, set: (id: string) => void) => {
      const id = fields[name]
      if (!id || id === shown) return
      byHand.current[name] = id
      set(id)
    }
    take("shipping_option_id", delivery?.id, setWanted)
    take("provider_id", method?.id, setPayWith)
    setSame(!!fields.same_as_billing)
    const holds = (values: AddressValues) => Object.entries(values).every(([part, value]) => part === "phone" || fields[`shipping_address.${part}`] === value.trim())
    const picked = String(data.get("saved_address") ?? details.savedId)
    const known = details.saved.find(({ values }) => holds(values))
    if (holds(details.shipping)) {
      if (picked !== details.savedId) fillIn(picked)
    } else if (known) {
      filled.current = known.values.phone
      setAddress((old) => ({ ...old, id: known.id }))
    } else edited()
    // Somebody types already, so the bar makes room.
    if (isText(document.activeElement)) setTyping(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const part = PARTS[step ?? ""]
    if (part) {
      document.getElementById(`checkout-${part}`)?.scrollIntoView()
      document.getElementById(`checkout-${part}-title`)?.focus({ preventScroll: true })
    }
    return () => [timer, away].forEach(({ current }) => clearTimeout(current))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Another tab can put another cart in this browser. What stands on this page belongs to that one then.
  useEffect(() => {
    saved.current = JSON.stringify(held)
    sent.current.push(held)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartId])
  // On open, for another cart, and when another address takes the chosen delivery away and the next one is ticked.
  useEffect(() => {
    // The one that the page ticked counts as chosen from now on, so a change of it is told below. What was wrong with the last one is
    // not wrong with this one.
    setWanted((old) => old ?? delivery?.id)
    setErrors((old) => withoutError(old, "shipping_option_id"))
    pause()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartId, delivery?.id])
  const shownMethod = free ? undefined : method?.id
  // The way to pay that the page ticked counts as chosen as well, once it was shown.
  useEffect(() => {
    if (shownMethod) setPayWith((old) => old || shownMethod)
  }, [shownMethod])

  // The answer to a press stands above the button, which can be far below what a shopper looks at.
  const feedback = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (order.errorMessage || order.unconfirmed || order.slow || signedOut === "press" || anew) feedback.current?.scrollIntoView({ block: "center" })
  }, [order.errorMessage, order.unconfirmed, order.slow, signedOut, anew])

  const onChange = ({ target }: React.ChangeEvent<HTMLFormElement>) => {
    const { name } = target
    setErrors((old) => withoutError(old, name))
    say("")
    if (name.startsWith("shipping_address.") && name !== "shipping_address.phone") edited()
    pause()
  }
  const onBlur = ({ target }: React.FocusEvent<HTMLFormElement>) => {
    pause()
    if (!isText(target) || !target.value.trim()) return
    const turn = presses.current
    afterTap(() => {
      // A press on the button looks at every field itself.
      const text = turn === presses.current && form.current && detailErrors(read())[target.name]
      if (!text) return
      setErrors((old) => ({ ...old, [target.name]: text }))
      say(text)
    }, 200)
  }
  /** The bar with the button makes room while somebody types, and stays away until the tap that left the field is over. */
  const onTaskFocus = ({ target }: React.FocusEvent) => {
    if (!isText(target)) return
    clearTimeout(away.current)
    setTyping(true)
  }
  const onTaskBlur = ({ target }: React.FocusEvent) => {
    if (isText(target)) afterTap(() => setTyping(false), 300, away)
  }
  /** Enter goes to the next field. It never places an order. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return
    event.preventDefault()
    if (!isText(event.target)) return
    const fields = Array.from(form.current!.querySelectorAll<HTMLElement>("input:enabled, select:enabled")).filter((one) => isText(one) || one.matches("select"))
    const next = fields[fields.indexOf(event.target) + 1]
    if (next) next.focus()
    else event.target.blur()
  }
  const setForm = useCallback((node: HTMLFormElement | null) => {
    form.current = node
    keepEntries(node)
  }, [])

  const choose = (name: string, set: (id: string) => void) => (id: string) => {
    byHand.current[name] = id
    tapTick()
    set(id)
  }

  const verb = free || !method || isOrderedFirst(method.id) ? "Place order" : "Continue to payment"
  const busy = order.submitting ? (verb === "Place order" ? "Placing your order…" : "Opening payment…") : updating ? "Updating total…" : null
  let number = 0

  return (
    <>
      <TrackCheckoutProgress
        cartId={cartId}
        items={props.tracked}
        value={shown.total}
        currency={shown.currency_code}
        step={order.submitting ? "review" : !done.details ? "address" : !done.age ? "age" : "payment"}
        shippingOption={(done.details && delivery?.id) || null}
        paymentProvider={(done.details && done.age && !free && method?.id) || null}
      />
      <Summary totals={shown} count={props.count}>
        {props.items}
      </Summary>

      <div className="rf-checkout-task grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" onFocus={onTaskFocus} onBlur={onTaskBlur}>
        <form
          id={FORM}
          ref={setForm}
          className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("name") !== ENTERED) press()
          }}
          // For a press that came before this script. React repeats it here, inside a transition that would hold back every message.
          // When something was changed after it, that was not part of it, so the shopper presses again.
          action={(data) => {
            if (!data.get(ENTERED) && standing(data) === taken.current) setTimeout(() => latest.current())
          }}
          onChange={onChange}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          data-testid="checkout-form"
        >
          {/* Enter in a field presses the first button of a form. Until `onKeyDown` is there that is this one, so it orders nothing.
              It is drawn, because Safari passes over a button that is not. */}
          <button type="submit" name={ENTERED} value="1" tabIndex={-1} aria-hidden className="sr-only" />
          <Part id="contact" number={++number} title="How to reach you">
            <div className="flex flex-wrap gap-3">
              <Field
                name="email"
                type="email"
                label="Email"
                required
                className="flex-[3_1_14rem]"
                // Together with the address: a browser fills in only what names the same address.
                autoComplete="shipping email"
                defaultValue={details.email}
                errors={errors}
                data-testid="shipping-email-input"
              />
              <Field
                name="shipping_address.phone"
                type="tel"
                label="Phone (optional)"
                className="flex-[2_1_12rem]"
                autoComplete="shipping tel"
                defaultValue={details.shipping.phone}
                errors={errors}
                data-testid="shipping-phone-input"
              />
            </div>
          </Part>

          <Part id="address" number={++number} title="Shipping address">
            <div className="grid gap-3">
              {details.saved.length > 0 && (
                <SelectField
                  name="saved_address"
                  label="Use a saved address"
                  value={address.id}
                  onChange={(event) => fillIn(event.target.value)}
                  errors={errors}
                  data-testid="shipping-address-select"
                >
                  <option value="">Enter another address</option>
                  {details.saved.map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </SelectField>
              )}
              <AddressFields
                key={address.turn}
                prefix="shipping_address"
                use="shipping"
                values={address.values}
                countries={details.countries}
                errors={errors}
              />
              <label className={tickLabel}>
                <input
                  type="checkbox"
                  name="same_as_billing"
                  defaultChecked={details.same}
                  onChange={(event) => setSame(event.target.checked)}
                  className={tick}
                  data-testid="billing-address-checkbox"
                />
                Use shipping address for billing
              </label>
              {/* Hidden, not removed: a billing address that was typed is still there when the tick comes off again. */}
              <fieldset hidden={same} disabled={same} className="min-w-0">
                <legend className="mb-3 text-body font-medium text-fg">Billing address</legend>
                <div className="grid gap-3">
                  <AddressFields prefix="billing_address" use="billing" values={details.billing} countries={details.countries} errors={errors} />
                  <Field
                    name="billing_address.phone"
                    type="tel"
                    label="Phone (optional)"
                    autoComplete="billing tel"
                    defaultValue={details.billing.phone}
                    errors={errors}
                    data-testid="billing-phone-input"
                  />
                </div>
              </fieldset>
            </div>
          </Part>

          <Part id="delivery" number={++number} title="Delivery options">
            {deliveries.length > 0 ? (
              <Choices
                name="shipping_option_id"
                labelledBy="checkout-delivery-title"
                testId="delivery-option"
                chosen={delivery?.id}
                onChoose={choose("shipping_option_id", setWanted)}
                errors={errors}
                options={deliveries.map(({ id, name, amount, place, available }) => ({
                  id,
                  title: name,
                  disabled: !available,
                  side: amount === null ? "Not available" : amount === 0 ? "Free" : convertToLocale({ amount, currency_code: totals.currency_code }),
                  note: place === null ? null : place ? `Pick up at ${place}` : "Pick up your order",
                }))}
              />
            ) : (
              <p className={clx("text-body", errors.shipping_option_id ? "text-danger" : "text-fg-muted")} data-testid="no-delivery-methods">
                {NO_DELIVERY}
              </p>
            )}
            {/* There from the start, and no margin while it is empty: only a change of it is read out. */}
            <p role="status" className="mt-3 text-body text-fg empty:mt-0" data-testid="delivery-changed">
              {wanted && delivery && delivery.id !== wanted
                ? "The previous delivery option isn’t available. We picked another. Check it before you order."
                : null}
            </p>
          </Part>

          {windows.enabled && (
            <DeliveryWindow stepNumber={++number} cartId={cartId} hasAddress={!!held.email} availability={windows} errors={errors} />
          )}

          <Part id="age" number={++number} title="Age check">
            <label className={tickLabel}>
              <input
                id="age-attested"
                type="checkbox"
                name="attested"
                required
                defaultChecked={!!held.attested}
                onChange={() => tapTick()}
                className={tick}
                {...invalid("attested", errors)}
                data-testid="age-attest-checkbox"
              />
              I am 21 or older
            </label>
            <FieldError name="attested" errors={errors} />
          </Part>

          <Part id="payment" number={++number} title="How you’ll pay">
            {free ? (
              <p className="text-body text-fg-muted" data-testid="payment-not-needed">
                Your order is covered. No payment needed.
              </p>
            ) : payments.length > 0 ? (
              <Choices
                name="provider_id"
                labelledBy="checkout-payment-title"
                testId="payment-option"
                chosen={method?.id}
                onChoose={choose("provider_id", setPayWith)}
                errors={errors}
                options={payments.map(({ id, name, mark, note }) => ({ id, title: name, side: mark, note: id === method?.id && note }))}
              />
            ) : (
              <p className={clx("text-body", errors.provider_id ? "text-danger" : "text-fg-muted")} data-testid="no-payment-methods">
                {NO_PAYMENT}
              </p>
            )}
            {props.partial && !free && (
              <div className="mt-3 grid gap-2" data-testid="payment-methods-partial">
                <p className="text-body text-fg-muted">We couldn’t load every payment option.</p>
                <CheckoutRetry />
              </div>
            )}
          </Part>
        </form>

        <div className="rf-cart-summary grid gap-1 !py-3 [&_button]:my-0 [&_form:has(input)]:mb-4 [&_form]:mb-0">{props.codes}</div>

        <div ref={feedback} className="grid grid-cols-[minmax(0,1fr)] gap-3 empty:hidden [&>*]:mt-0">
          {anew && <ErrorMessage error={ANOTHER} data-testid="checkout-anew" />}
          {order.slow && (
            <div className="grid justify-items-start gap-3" data-testid="checkout-slow">
              <p className="text-body text-fg">{SLOW}</p>
              <button type="button" className={actionButtonClasses({ variant: "outline" })} onClick={() => window.location.reload()} data-testid="checkout-reload">
                Reload page
              </button>
            </div>
          )}
          {signedOut && (
            <div role="alert" className="grid justify-items-start gap-3" data-testid="checkout-signed-out">
              <p className="text-body text-fg">
                <strong className="block text-danger">You were signed out.</strong>
                Sign in again to use this cart.
              </p>
              <SignInAgain />
            </div>
          )}
          {order.unconfirmed && <ErrorMessage error={order.errorMessage} data-testid="checkout-error" />}
          <PlaceOrderFeedback order={{ ...order, submit: async () => press() }} guest={!props.owner} others={payments.length > 1} data-testid="place-order-error" />
          {order.errorMessage && !isCashAppCap(order.errorMessage) && (
            <LocalizedClientLink href="/cart" className="inline-flex min-h-11 items-center justify-self-start text-body underline underline-offset-4" data-testid="order-error-cart-link">
              Edit cart
            </LocalizedClientLink>
          )}
        </div>

        <Terms verb={verb} />

        <MeasuredBlock name="--rf-pay-bar-measured" className="rf-pay-bar" data-away={typing || undefined}>
          <p className="mb-2 text-note text-fg-muted desktop:hidden">
            By ordering you accept our{" "}
            <a href="#checkout-terms" className="underline underline-offset-2">
              terms and policies
            </a>
            .
          </p>
          <button
            type="submit"
            form={FORM}
            aria-disabled={busy || unavailable ? true : undefined}
            className={actionButtonClasses({ size: "lg", fullWidth: true, className: "!whitespace-normal tabular-nums aria-disabled:!opacity-80" })}
            data-testid="submit-order-button"
          >
            {busy ?? (unavailable ? "Payment unavailable" : `${verb} · ${money}`)}
          </button>
          <p role="status" className="sr-only">
            {order.slow ? SLOW : (busy ?? `Total ${money}`)}
          </p>
          <p role="status" className="sr-only">
            {said}
          </p>
        </MeasuredBlock>
      </div>
    </>
  )
}

/**
 * What stands in the form belongs to who filled it in. When that is somebody else by now, because of another tab for example, a new form
 * takes its place: when one account follows another, and when both the account and the cart are other ones (a customer signed out, and a
 * guest began). A guest who signs in and a customer whose sign-in ran out keep their cart, and they are the same shopper.
 */
export default function CheckoutScreen(props: CheckoutScreenProps) {
  const { cartId, owner } = props
  const [who, setWho] = useState(() => ({ cartId, owner: owner || ownerOf(cartId), turn: 0 }))
  if (cartId !== who.cartId || (owner && owner !== who.owner)) {
    const another = owner !== who.owner && (cartId !== who.cartId || !!who.owner)
    setWho({ cartId, owner, turn: who.turn + (another ? 1 : 0) })
  }
  return <Screen key={who.turn} {...props} whose={who.owner} anew={who.turn > 0} />
}
