import type { CheckoutFields } from "@lib/util/checkout-fields"
import type { CheckoutDetails } from "@lib/util/checkout-view"

/** The cart and the account that a form belongs to. No account: a guest. */
type Whose = { cartId: string; owner: string }

/**
 * What a shopper entered before going to another page, the cart for example, and which choices were ticked, by whomever. It is in the
 * memory of this tab only, never in the storage of the browser. It comes back for the same cart only, and never for another account.
 */
let left: (Whose & { entries: Map<string, string | boolean>; ticked: Record<string, string> }) | undefined

/** Whose entries are kept for this cart. A sign-in that ran out does not make somebody else of the shopper. */
export const ownerOf = (cartId: string) => (left?.cartId === cartId ? left.owner : "")

/** What is kept, for this cart and this shopper. A guest who has signed in since is still the same one. */
const keptFor = ({ cartId, owner }: Whose) => (left?.cartId === cartId && (!left.owner || left.owner === owner) ? left : undefined)

/** Every field and choice, also those of a billing address that is hidden. The saved address is told by its fields. A select has the same parts as an input, but for the tick. */
const controls = (form: HTMLFormElement) =>
  (Array.from(form.elements) as HTMLInputElement[]).filter(({ name, type }) => name && name !== "saved_address" && type !== "hidden" && type !== "submit")

/** The parts of an address stay together: half of one and half of another is an address that nobody gave. The phone number is a contact. */
const groupOf = (name: string) => (name === "shipping_address.phone" ? name : name.split(".")[0])

/**
 * Whether the shopper changed a field. What they left alone is up to the page: the account may know an address by now, or a better one.
 * `sent` is everything that went to the cart from this page, beginning with what it held. Nobody knows which of it the cart holds when
 * the shopper is back: the last save can fail after they left, and a press leaves its payment open. So what differs from any of it is theirs.
 */
const changed = (one: HTMLInputElement, details: CheckoutDetails, sent: CheckoutFields[]) => {
  const { name, type, value, checked, defaultChecked } = one
  const now = type === "checkbox" ? (checked ? "on" : "") : value.trim()
  // A billing address that is not asked for was sent as an empty one.
  if (!one.matches(":disabled") && sent.some((fields) => name in fields && fields[name] !== now)) return true
  if (type === "checkbox") return checked !== defaultChecked
  const [, use, part] = /^(shipping|billing)_address\.(.+)$/.exec(name) ?? []
  return value !== (part ? details[use as "shipping" | "billing"][part] : details.email)
}

/**
 * `byHand`: the choices that the shopper ticked. The page ticks some by itself, and those are not theirs. `payWith`: how to pay, also while
 * there is nothing to tick for it, because a code covers the whole order or the method is not offered for a while.
 */
export function leave(form: HTMLFormElement, whose: Whose, details: CheckoutDetails, sent: CheckoutFields[], byHand: Record<string, string>, payWith: string) {
  const all = controls(form)
  const theirs = (one: HTMLInputElement) => (one.type === "radio" ? one.checked && one.value === byHand[one.name] : changed(one, details, sent))
  const groups = new Set(all.filter(theirs).map(({ name }) => groupOf(name)))
  const entries = all
    .filter(({ name, type, checked }) => groups.has(groupOf(name)) && (type !== "radio" || checked))
    .map(({ name, type, checked, value }): [string, string | boolean] => [name, type === "checkbox" ? checked : value])
  const ticked = Object.fromEntries(all.filter(({ type, checked }) => type === "radio" && checked).map(({ name, value }) => [name, value]))
  // It waits for the next visit then, and the page ticks no other one there without a word.
  if (!ticked.provider_id && payWith) {
    ticked.provider_id = payWith
    if (byHand.provider_id === payWith) entries.push(["provider_id", payWith])
  }
  left = { ...whose, entries: new Map(entries), ticked }
}

/**
 * Puts the entries back. The answer is what was ticked and is no longer offered, by the name of the choice: the page has to say so. How to
 * pay is not saved with the cart, so what they picked on an earlier visit goes into `byHand` and still counts.
 */
export function comeBack(form: HTMLFormElement, whose: Whose, byHand: Record<string, string>): Record<string, string> {
  const kept = keptFor(whose)
  if (!kept) return {}
  const all = controls(form)
  for (const one of all) {
    const entry = kept.entries.get(one.name)
    if (entry === undefined) continue
    if (one.type === "checkbox") one.checked = !!entry
    else if (one.type !== "radio") one.value = String(entry)
    else if (one.value === entry && !one.disabled) one.checked = true
  }
  const payWith = kept.entries.get("provider_id")
  if (typeof payWith === "string") byHand.provider_id = payWith
  return Object.fromEntries(Object.entries(kept.ticked).filter(([name, value]) => !all.some((one) => one.name === name && one.value === value && !one.disabled)))
}
