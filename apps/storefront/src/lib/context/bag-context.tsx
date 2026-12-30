"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { useRouteRefresh } from "@lib/revalidation/route-refresh"

import type { CatalogItem } from "@lib/data/catalog"
import { CartWriteCancelled, cartSettlement, setBagQuantity } from "@lib/bag/queue"
import { LOST_ADD_MESSAGE, askBeforeLeaving, setFirstAddNote, takeLostFirstAdd } from "@lib/bag/unsaved-add"
import type { BuyAgainCard } from "@lib/data/recommendations"
import { HttpTypes } from "@medusajs/types"
import { createLiveContext } from "@lib/context/live-context"
import { BAG_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import { useAgeOk } from "@lib/hooks/use-age-ok"
import { useToast } from "@lib/context/toast-context"
import {
  BagSnapshot,
  clearBagSnapshot,
  isNewer,
  readBagSnapshot,
  writeBagSnapshot,
} from "@lib/bag/snapshot"
import { haptic } from "@lib/motion/tokens"
import { useAddTracking } from "@lib/tracking/use-add-tracking"
import { useParams } from "next/navigation"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

/**
 * A deal-bundle line (priced by the server as part of a mix-and-match bundle, see modules/deals). The bag's
 * quantity logic is keyed by variant, so bundle lines stay out of it: they are never changed with a stepper,
 * only removed as a whole bundle.
 */
export const isBundleLine = (l: { metadata?: Record<string, unknown> | null }) =>
  !!(l.metadata as { bundle?: { instance_id?: string } } | null | undefined)?.bundle?.instance_id

/** What the add animation needs: the element the photo leaves and its URL. */
export type AddOptions = {
  /** Catalog fallback until the shell supplies this size. */
  stock?: number | null
  source?: Element | null
  thumbnail?: string | null
  /** Display name for the toast text. */
  title?: string
}

type BagContextValue = {
  cart: HttpTypes.StoreCart | null
  /** Items with the quantities the shopper currently expects (optimistic). */
  lines: HttpTypes.StoreCartLineItem[]
  count: number
  /**
   * What the cart counts show (phone Cart tab, desktop header): the server cart with this session's pending quantities
   * applied, so an add shows the moment it is made and a refusal rolls it back (owner direction 2026-12-04, amending
   * question 57). Null until the shell has answered: a restored local copy is never counted here.
   */
  liveCount: number | null
  /** Sum of unit price x quantity in major units (no fees: subtotal only). */
  subtotal: number
  /** True when a minimum is configured, the bag is not empty and the subtotal is below it. */
  belowMinimum: boolean
  isOpen: boolean
  openBag: () => void
  closeBag: () => void
  /** Quantity of a variant in the bag, including pending changes. */
  quantityOf: (variantId: string) => number
  /** Units of a product (all sizes) in the bag. */
  quantityOfProduct: (variantIds: string[]) => number
  /** Sets the bag quantity of a variant. 0 removes it (with an Undo toast). */
  setQuantity: (variantId: string, quantity: number, options?: AddOptions) => Promise<void>
  /**
   * So many more, or fewer below 0, than the page says at the moment of the press. For every "+", "-" and "Add": the number a
   * button was drawn with can be a moment old.
   */
  add: (variantId: string, quantity: number, options?: AddOptions) => Promise<void>
  /** True while a change to this variant is being saved. */
  isBusy: (variantId: string) => boolean
  busy: boolean
  /** Server money agrees with the displayed quantities; saving alone does not settle it. */
  totalsSettled: boolean
  /** Increments each time an add lands (after the thumbnail flew in); the count badges bump on it. */
  bump: number
  orderMinimum: number
  upsellFeatured: CatalogItem[]
  upsellCheap: CatalogItem[]
  /** The signed-in customer's "Buy again" cards (empty for guests). */
  buyAgain: BuyAgainCard[]
  /** Units left for a variant in the bag; null = not tracked, undefined = unknown. */
  stockOf: (variantId: string) => number | null | undefined
  /** Maximum ordinary quantity after accounting for bundles of the same size. */
  ordinaryLimit: (id: string, catalogStock?: number | null) => number
  /** True when some line asks for more than is available. */
  overStock: boolean
}

const [BagLive, useBagValue] = createLiveContext<BagContextValue | null>(null)

/** The bag when a provider is above, else null (for parts that also render without one, such as the cart tip). */
export const useOptionalBag = () => useBagValue()

export const useBag = () => {
  const ctx = useBagValue()
  if (!ctx) throw new Error("useBag must be used within a BagProvider")
  return ctx
}

type BagProviderProps = {
  cart: HttpTypes.StoreCart | null
  orderMinimum: number
  upsellFeatured: CatalogItem[]
  upsellCheap: CatalogItem[]
  buyAgain?: BuyAgainCard[]
  /** Units left per variant, for the variants in the bag. */
  stock?: Record<string, number | null>
  /**
   * False while the personal shell state is still loading (the catalog HTML is static and carries no bag): the copy kept
   * in localStorage is shown meanwhile and nothing is dropped as "the server has no cart" until the answer is in.
   */
  ready?: boolean
  /** The shell could not be read again: do not keep showing the local copy (a shared device may have changed hands). */
  unverified?: boolean
  children: React.ReactNode
}

/**
 * The write-side state of ONE cart: what the shopper wants, what our writes confirmed, writes whose outcome is unknown,
 * lines we deleted and the per-variant writer locks. It is replaced as a whole on a confirmed cart replacement, so no
 * quantity of one cart can ever be restored into, sent to or counted in another.
 */
type CartScope = {
  /** Wanted quantity per variant (what the shopper last asked for), in flight or not. */
  desired: Map<string, { quantity: number; stock?: number | null }>
  /**
   * What the server last confirmed for a variant through OUR requests. The cart prop can lag a moment behind them (or be
   * an older cached page), so "is there anything left to send" must not trust it alone. Cleared when a read settles.
   */
  confirmed: Map<string, number>
  /**
   * The quantity of a write whose outcome is unknown (its answer was lost and no successful read has decided since). A
   * later refusal proves only that ITS action changed nothing, so it goes back to this quantity. Cleared only by a
   * successful write answer or an authoritative successful read of this cart.
   */
  unresolvedSent: Map<string, number>
  /**
   * Variants whose wanted quantity is counted from 0, because nothing said yet how many the cart holds. Their writer reads
   * the cart first and puts the wanted quantity on top of what it holds; from then on it is a whole number like any other.
   */
  onTop: Set<string>
  /** Lines this cart's writes deleted; the cart prop can still list them for a moment (Undo right after a remove). */
  deletedLines: Set<string>
  /** The writer lock per variant: the request token of the write in flight. A stale token no longer holds the lock. */
  running: Map<string, () => boolean>
}
const newCartScope = (): CartScope => ({
  desired: new Map(),
  confirmed: new Map(),
  unresolvedSent: new Map(),
  onTop: new Set(),
  deletedLines: new Set(),
  running: new Map(),
})

const GENERIC_ERROR = "We couldn’t confirm the change. Check your cart before trying again."

/** Units of one variant in ordinary (non-bundle) lines. */
const qtyIn = (lines: HttpTypes.StoreCartLineItem[] | null | undefined, variantId: string) =>
  (lines ?? []).filter((l) => l.variant_id === variantId && !isBundleLine(l)).reduce((sum, l) => sum + l.quantity, 0)

/** What our own changes last said about a variant. Undefined: nothing, the cart decides. */
const ownQty = (store: CartScope, variantId: string) =>
  store.desired.get(variantId)?.quantity ?? store.unresolvedSent.get(variantId) ?? store.confirmed.get(variantId)

/** A copy of `record` without `key`. */
const omit = <T,>(record: Record<string, T>, key: string) => {
  const { [key]: _drop, ...rest } = record
  return rest
}

/**
 * A quantity write that did not succeed. `refused`: the server answered no (stock, a locked cart) and nothing was
 * applied. `unknown`: the change may have committed (a lost backend answer, a 5xx), only a later read can say what the
 * cart holds. Its message is for the shopper; a thrown error's message never is.
 */
type BagFailure = { ok: false; outcome: "refused" | "unknown"; message: string }
/** Longest wait for the server's cart to catch up with a change we made. */
const CART_WAIT_MS = 2500

/**
 * Client view of the cart for tiles, the product sheet and the bag.
 *
 * Optimistic: a change shows at once (`pending`) and is sent in the
 * background. Taps on the same variant while a request is in flight are
 * coalesced (only the latest wanted quantity is sent next), so a shopper can
 * tap "+" five times quickly and the server sees one update. If the server
 * refuses, the quantity rolls back and a toast says why. Removing a line shows
 * an Undo toast.
 *
 * The server cart arrives as a prop (the layout re-renders after every cart
 * server action). The last server cart is also kept in localStorage; when the
 * page we are on is older than that copy (a cached or restored page) the bag
 * renders the copy at once and asks Next to refresh, then reconciles. The copy
 * is only ever shown for the SAME cart: when the server reports no cart it is
 * not shown and is dropped (also cleared on sign-out and on the order
 * confirmation page).
 */
export function BagProvider({
  cart: incomingCart,
  orderMinimum,
  upsellFeatured,
  upsellCheap,
  buyAgain = [],
  stock = {},
  ready = true,
  unverified = false,
  children,
}: BagProviderProps) {
  const { countryCode } = useParams() as { countryCode: string }
  const requests = useRequestGeneration([countryCode])
  const settlement = useSyncExternalStore(cartSettlement.subscribe, cartSettlement.getSnapshot, cartSettlement.getServerSnapshot)
  // A remount starts from its server prop until a new read reconciles the prior session view.
  const mountedRevision = useRef(cartSettlement.getSnapshot().revision)
  const priorCart = useRef(cartSettlement.getSnapshot().cart !== undefined)
  const cart = settlement.cart === undefined || settlement.revision === mountedRevision.current
    ? incomingCart
    : settlement.cart
  const refreshRoute = useRouteRefresh()
  const search = useSearchParams()
  const overlay = useUrlOverlay()
  const ageOk = useAgeOk()
  const toast = useToast()
  // The bag is open while the URL says so (?bag=1): Back closes it.
  const isOpen = search.get(BAG_PARAM) === "1" && ageOk
  const [pending, setPending] = useState<Record<string, number>>({})
  const [busyIds, setBusyIds] = useState<Record<string, true>>({})
  const [bump, setBump] = useState(0)
  const [totalsPending, setTotalsPending] = useState<Record<string, number>>({})
  const [restored, setRestored] = useState<BagSnapshot | null>(null)
  const cartRef = useRef(cart)
  const noteAdded = useAddTracking(cart)

  useEffect(() => {
    if (!settlement.unresolved || settlement.active > 0) return
    const timer = window.setInterval(() => {
      void cartSettlement.reconcile()
      refreshRoute()
    }, CART_WAIT_MS + 500)
    return () => window.clearInterval(timer)
  }, [settlement.unresolved, settlement.active, refreshRoute])

  // ---- instant render from the local copy, then reconcile -----------------
  useEffect(() => {
    const snapshot = readBagSnapshot()
    if (settlement.cart !== undefined) void cartSettlement.refresh()
    if (!snapshot || snapshot.lines.length === 0) return
    if (!ready) {
      // Static page: the bag arrives from /api/shell a moment after hydration. Show the local copy meanwhile; the
      // effect below drops it if the answer says there is no bag (or another one).
      setRestored(snapshot)
      return
    }
    if (!cart) {
      // The server says this browser has no cart (an order was just placed,
      // someone signed out, the cart cookie is gone): never show the copy, it
      // could be an ordered bag or another person's on a shared device. Ask the
      // server once more in case this page itself is an old copy, and drop the
      // copy if there is still no cart.
      refreshRoute()
      const timer = window.setTimeout(() => {
        if (!cartRef.current) clearBagSnapshot()
      }, 4000)
      return () => window.clearTimeout(timer)
    }
    const stale =
      cart.id === snapshot.cartId &&
      isNewer(snapshot.updatedAt, String(cart.updated_at ?? ""))
    if (!stale) return
    setRestored(snapshot)
    refreshRoute()
    // Keep the newer snapshot until the server catches up; a timeout cannot certify an older total.
    const timer = window.setTimeout(() => refreshRoute(), 4000)
    return () => window.clearTimeout(timer)
    // Mount only: a later cart change is handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The shell failed to answer after the page was already open (or twice): the copy may not be this browser's bag any more.
  useEffect(() => {
    if (unverified && !ready) setRestored(null)
  }, [unverified, ready])

  // The shell answered: a copy with no matching server bag is an ordered, signed-out or foreign bag. Never show it.
  const wasReady = useRef(ready)
  useEffect(() => {
    if (ready && !wasReady.current && !cart) {
      clearBagSnapshot()
      setRestored(null)
    }
    wasReady.current = ready
  }, [ready, cart])

  useEffect(() => {
    const had = cartRef.current
    cartRef.current = cart
    if (!cart && had) {
      // The cart went away (order placed, signed out): so does its copy.
      clearBagSnapshot()
      setRestored(null)
    }
    if (cart) {
      writeBagSnapshot(cart)
      // The server cart is at least as new as the local copy: drop the copy.
      setRestored((r) => {
        if (!r) return r
        if (cart.id !== r.cartId) return null
        return isNewer(r.updatedAt, String(cart.updated_at ?? "")) ? r : null
      })
    }
  }, [cart])

  // Back/forward cache restore and returning to a long-hidden tab: reconcile.
  useEffect(() => {
    let hiddenAt = 0
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void cartSettlement.refresh()
        refreshRoute()
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now()
      else if (hiddenAt && Date.now() - hiddenAt > 30_000) {
        hiddenAt = 0
        void cartSettlement.refresh()
        refreshRoute()
      }
    }
    window.addEventListener("pageshow", onShow)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.removeEventListener("pageshow", onShow)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [refreshRoute])

  const serverLines = useMemo<HttpTypes.StoreCartLineItem[]>(
    () =>
      (restored
        ? (restored.lines as unknown as HttpTypes.StoreCartLineItem[])
        : cart?.items) ?? [],
    [cart, restored]
  )
  const linesRef = useRef(serverLines)
  linesRef.current = serverLines
  const cartKnown = useRef(false)
  cartKnown.current = ready || restored !== null || settlement.cart !== undefined

  // Every write-side fact of the bag belongs to ONE cart (see CartScope). A confirmed replacement of the cart swaps in a
  // fresh scope; callbacks of the old cart keep writing into the scope they captured, which nothing reads any more.
  const scope = useRef<CartScope>(newCartScope())
  const cartWaiters = useRef<(() => void)[]>([])
  const settleTimers = useRef(new Map<string, number>())
  /** Stops every settle timer and releases every writer waiting for the cart (unmount, cart replacement). */
  const releaseWaits = () => {
    settleTimers.current.forEach((timer) => window.clearTimeout(timer))
    settleTimers.current.clear()
    cartWaiters.current.splice(0).forEach((resolve) => resolve())
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => releaseWaits, [])

  // ---- cart identity ---------------------------------------------------------
  // The cart this bag's state belongs to: the shell's cart (incoming prop) or a settled read, whichever changed last.
  // null = this browser has no cart. No cart -> a cart (the first add creates it, or the shell finds it) is the SAME
  // bag: its pending first add is kept. Any other change (A -> B, A -> no cart) is a confirmed replacement: every
  // optimistic, pending, confirmed and unresolved quantity of the old cart is discarded, its in-flight callbacks are
  // invalidated, and when the shell (not a read) brought the new cart, the settlement forgets the old cart too.
  const identity = useRef<string | null>(cart?.id ?? null)
  const lastIncomingId = useRef<string | null>(incomingCart?.id ?? null)
  const lastSettledId = useRef<string | null | undefined>(settlement.cart === undefined ? undefined : settlement.cart?.id ?? null)
  useLayoutEffect(() => {
    const incomingNow = incomingCart?.id ?? null
    const settledNow = settlement.cart === undefined ? undefined : settlement.cart?.id ?? null
    const move = (to: string | null, fromShell: boolean) => {
      if (to === identity.current) return
      const adopt = identity.current === null
      identity.current = to
      if (adopt) return
      requests.invalidate()
      scope.current = newCartScope()
      releaseWaits()
      if (fromShell && settledNow !== to) cartSettlement.reset()
      setPending({})
      setTotalsPending({})
      setBusyIds({})
    }
    if (settledNow !== lastSettledId.current && settledNow !== undefined) move(settledNow, false)
    if (incomingNow !== lastIncomingId.current) move(incomingNow, true)
    lastSettledId.current = settledNow
    lastIncomingId.current = incomingNow
    // releaseWaits only touches refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingCart?.id, settlement.cart, requests])

  const serverQty = useCallback((variantId: string) => qtyIn(serverLines, variantId), [serverLines])
  /** Same, but always from the latest cart (for callbacks that outlive a render, like Undo). */
  const serverQtyNow = useCallback((variantId: string) => qtyIn(linesRef.current, variantId), [])

  // A server cart settles an optimistic quantity only after it confirms that quantity. A replaced cart's quantities were
  // already discarded with its scope (cart identity above); this only settles the current cart's own.
  useEffect(() => {
    const store = scope.current
    cartWaiters.current.splice(0).forEach((resolve) => resolve())
    if (!settlement.unresolved) {
      store.confirmed.clear()
      store.unresolvedSent.clear()
    }
    const open = (id: string) => store.running.has(id) || settlement.unresolved
    setTotalsPending((p) => {
      const keep: Record<string, number> = {}
      for (const [id, qty] of Object.entries(p)) {
        // The cart may have ended on another number than was asked for (another tab): then its total is the right one.
        if (cart && open(id) && qtyIn(cart.items, id) !== qty) keep[id] = qty
      }
      return keep
    })
    setPending((p) => {
      const keep: Record<string, number> = {}
      for (const [id, qty] of Object.entries(p)) {
        if (open(id)) keep[id] = qty
        else store.desired.delete(id)
      }
      return Object.keys(keep).length === Object.keys(p).length ? p : keep
    })
  }, [cart, serverQty, settlement.unresolved, busyIds])

  // The first add of a visit makes the cart, and this browser learns it only from the answer: a page left before that answer
  // loses the add silently (QA F8). While it is saved the browser is asked before the page is left and a note stays in the tab's
  // memory; the page that follows says plainly that the add could not be confirmed if its cart is empty (lib/bag/unsaved-add.ts).
  // Before the shell has answered nobody knows whether there is a cart already, so nothing is asked yet.
  const savingFirstAdd = ready && cart === null && Object.keys(busyIds).length > 0
  useEffect(() => {
    if (savingFirstAdd) {
      setFirstAddNote(true)
      window.addEventListener("beforeunload", askBeforeLeaving)
      return () => {
        window.removeEventListener("beforeunload", askBeforeLeaving)
        setFirstAddNote(false)
      }
    }
    // Judged when the shell has answered, never while a first add of this very page is on its way (its cleanup removed the note).
    // The toast context can still be a no-op (show answers 0) while the page hydrates: keep the note until a real one shows it.
    if (ready && takeLostFirstAdd({ hasLines: incomingCart?.items?.length }) && !toast.show({ message: LOST_ADD_MESSAGE, tone: "error" })) setFirstAddNote(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, savingFirstAdd, toast])

  const quantityOf = useCallback(
    (variantId: string) => pending[variantId] ?? serverQty(variantId),
    [pending, serverQty]
  )

  const quantityOfProduct = useCallback(
    (variantIds: string[]) =>
      variantIds.reduce((sum, id) => sum + quantityOf(id), 0),
    [quantityOf]
  )

  const lines = useMemo(
    () =>
      [...serverLines]
        .sort((a, b) => ((a.created_at ?? "") > (b.created_at ?? "") ? -1 : 1))
        .map((l) =>
          l.variant_id && pending[l.variant_id] !== undefined && !isBundleLine(l)
            ? { ...l, quantity: pending[l.variant_id] }
            : l
        )
        .filter((l) => l.quantity > 0),
    [serverLines, pending]
  )

  const count = useMemo(
    () => lines.reduce((sum, l) => sum + l.quantity, 0),
    [lines]
  )

  // Server lines, except that a variant with a pending quantity counts that quantity instead of its plain lines.
  const liveCount = useMemo(
    () =>
      ready
        ? (cart?.items ?? []).reduce(
            (sum, l) => sum + (l.variant_id! in pending && !isBundleLine(l) ? 0 : l.quantity),
            Object.values(pending).reduce((sum, wanted) => sum + wanted, 0)
          )
        : null,
    [ready, cart, pending]
  )

  const subtotal = useMemo(
    () => lines.reduce((sum, l) => sum + l.unit_price * l.quantity, 0),
    [lines]
  )
  const stockOf = useCallback(
    (id: string, fallback?: number | null) => stock[id] === undefined ? fallback : stock[id],
    [stock]
  )
  const ordinaryLimit = useCallback((id: string, catalogStock?: number | null) => {
    const units = stockOf(id, catalogStock)
    if (units == null) return Infinity
    const bundled = linesRef.current.reduce((sum, line) =>
      line.variant_id === id && isBundleLine(line) ? sum + line.quantity : sum, 0)
    return Math.max(0, units - bundled)
  }, [stockOf])
  // Per size: the lines of one size are summed (a bundle line beside an ordinary one) before comparing with that size's
  // units left (audit 8, finding 2). Two sizes of one shared pool are judged together only by the pool guard at payment.
  const overStock = useMemo(() => {
    const wanted = new Map<string, number>()
    for (const l of lines) if (l.variant_id) wanted.set(l.variant_id, (wanted.get(l.variant_id) ?? 0) + l.quantity)
    return Array.from(wanted).some(([variantId, quantity]) => {
      const left = stock[variantId]
      return typeof left === "number" && quantity > left
    })
  }, [lines, stock])
  const belowMinimum =
    orderMinimum > 0 && lines.length > 0 && subtotal < orderMinimum

  // Spec 3.8: removing the last item closes the bag.
  const hadLines = useRef(false)
  useEffect(() => {
    if (lines.length > 0) {
      hadLines.current = true
    } else if (hadLines.current) {
      hadLines.current = false
      if (new URL(window.location.href).searchParams.has(BAG_PARAM)) {
        overlay.close(BAG_PARAM)
      }
    }
  }, [lines.length, overlay])

  const waitForCart = useCallback(
    () =>
      new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, CART_WAIT_MS)
        cartWaiters.current.push(() => {
          window.clearTimeout(timer)
          resolve()
        })
      }),
    []
  )

  const clearOptimistic = useCallback((store: CartScope, variantId: string) => {
    store.desired.delete(variantId)
    store.onTop.delete(variantId)
    setPending((p) => (variantId in p ? omit(p, variantId) : p))
  }, [])

  /** Sends the wanted quantity of one variant, one request at a time. */
  const pump = useCallback(
    async (variantId: string) => {
      // The cart this write belongs to, captured once: a replacement swaps scope.current and invalidates `current`.
      const store = scope.current
      if (store.running.get(variantId)?.()) return
      const current = requests.begin(variantId)
      store.running.set(variantId, current)
      setBusyIds((b) => ({ ...b, [variantId]: true }))
      // The quantity of the write in flight (or last sent): what an unknown outcome may have committed.
      let sentTarget: number | undefined
      // What the cart held before that write.
      let from = 0
      /**
       * Stop resending. A refusal (`refused`), or a write queued for a cart replaced before it started
       * (CartWriteCancelled: never sent, nothing to say), goes back to an earlier unresolved write, else the last
       * confirmed quantity, else the server cart. An unknown outcome (`unknown`, or a thrown action whose answer was lost)
       * may hide a committed change: show the quantity that was sent (not a newer tap that never left) until a
       * successful read decides. A definite refusal also comes here from the write queue's `onResult`, i.e. BEFORE the
       * reconciliation read is awaited, so the shown quantity (and the cart counts and their announcement) go back at
       * once even when that read is slow, hangs or fails; money stays unresolved until a real read lands, and a tap made
       * after the refusal is sent next by the loop below, still one write at a time.
       */
      const stop = (e: unknown) => {
        // A thrown error (a network failure, a crashed action) says nothing a shopper can use.
        const failure = e instanceof Error ? null : (e as BagFailure)
        const refused = failure?.outcome === "refused" || e instanceof CartWriteCancelled
        const shown = refused ? store.unresolvedSent.get(variantId) ?? store.confirmed.get(variantId) : sentTarget
        if (!refused && shown !== undefined) store.unresolvedSent.set(variantId, shown)
        store.desired.delete(variantId)
        if (shown !== undefined) setPending((p) => ({ ...p, [variantId]: shown }))
        else if (refused) clearOptimistic(store, variantId)
        if (e instanceof CartWriteCancelled) return
        setTotalsPending((p) => omit(p, variantId))
        toast.show({ message: failure?.message || GENERIC_ERROR, tone: "error" })
      }
      try {
        for (;;) {
          const desired = store.desired.get(variantId)
          if (!desired) break
          const target = desired.quantity
          const onTop = store.onTop.has(variantId)
          const snapshot = cartSettlement.getSnapshot()
          const source = snapshot.cart === undefined ? linesRef.current : snapshot.cart?.items ?? []
          const lines = source.filter(
            (l) => l.variant_id === variantId && !isBundleLine(l) && !store.deletedLines.has(l.id)
          )
          const confirmedQty = store.confirmed.get(variantId)
          const have = onTop ? 0 : confirmedQty ?? lines.reduce((sum, l) => sum + l.quantity, 0)
          const lineId = lines[0]?.id ?? null
          // Our confirmed change is still being reconciled, or we added this variant a moment ago and the cart (with
          // the new line's id) has not reached the page yet: wait for it before changing it.
          if ((confirmedQty !== undefined && snapshot.unresolved) || (target !== have && (confirmedQty ?? 0) > 0 && !lineId)) {
            await waitForCart()
            if (!current()) return
            continue
          }
          if (onTop && target === 0) {
            // Taken back before it was sent: the cart alone says how many there are.
            clearOptimistic(store, variantId)
            setTotalsPending((p) => omit(p, variantId))
            break
          }
          // After a write whose answer was lost the cart may hold something else than the page has read.
          if (target === have && !store.unresolvedSent.has(variantId)) break
          let rolledBack = false
          sentTarget = target
          // Not the whole cart after an early add whose answer was lost: what it sent is all the page knows then.
          from = cartKnown.current ? have : store.unresolvedSent.get(variantId) ?? have
          const input = { variantId, countryCode, lineId, cartId: identity.current, ...desired }
          const count = (known: HttpTypes.StoreCart | null) => {
            from = qtyIn(known && known.items, variantId)
            // Early taps coalesce during the first read. Send the stock for that same quantity.
            const latest = store.desired.get(variantId) ?? desired
            const wanted = from + latest.quantity
            input.stock = latest.stock
            sentTarget = wanted
            store.onTop.delete(variantId)
            store.desired.set(variantId, { ...latest, quantity: wanted })
            if (current()) {
              setPending((p) => ({ ...p, [variantId]: wanted }))
              setTotalsPending((p) => ({ ...p, [variantId]: wanted }))
            }
            return wanted === from ? null : wanted
          }
          // The write names the cart it belongs to; the action refuses it if the browser's cart cookie names another.
          const result = await setBagQuantity(
            input,
            (answer) => {
              if (!answer.ok && answer.outcome === "refused" && current()) {
                rolledBack = true
                stop(answer)
              }
            },
            onTop ? count : undefined
          )
          if (!current()) return
          if (!result.ok) {
            // Already rolled back from onResult: send a newer tap if there is one, else stop.
            if (rolledBack) continue
            throw result
          }
          const sent = sentTarget
          store.confirmed.set(variantId, sent)
          store.unresolvedSent.delete(variantId)
          if (sent !== from) noteAdded(variantId, sent - from)
          if (lineId && sent === 0) store.deletedLines.add(lineId)
          if (store.desired.get(variantId)?.quantity === sent) break
          // The uncached reconciliation supplies current line ids before sending the latest target.
        }
      } catch (e) {
        if (current()) stop(e)
      } finally {
        // Release only our own writer lock: an obsolete write (country change) may already have been taken over by a newer
        // one, and a replaced cart's busy flags were discarded with it and belong to nobody.
        if (store.running.get(variantId) === current) {
          store.running.delete(variantId)
          if (scope.current === store) setBusyIds((b) => omit(b, variantId))
        }
        if (current()) {
          // If the server's cart already caught up, drop the optimistic value now;
          // otherwise keep it unresolved until a refreshed server cart confirms it.
          window.clearTimeout(settleTimers.current.get(variantId))
          if (store.desired.has(variantId)) {
            if (serverQtyNow(variantId) === store.desired.get(variantId)?.quantity) {
              clearOptimistic(store, variantId)
            } else {
              settleTimers.current.set(
                variantId,
                window.setTimeout(() => {
                  if (!store.running.has(variantId)) {
                    refreshRoute()
                  }
                }, CART_WAIT_MS + 500)
              )
            }
          }
        }
      }
    },
    [countryCode, waitForCart, clearOptimistic, serverQtyNow, toast, refreshRoute, noteAdded, requests]
  )

  const setQuantity = useCallback(
    async (variantId: string, quantity: number, options?: AddOptions) => {
      const store = scope.current
      const next = Math.max(0, quantity)
      const own = ownQty(store, variantId)
      const before = own ?? serverQtyNow(variantId)
      if (next === before) return
      // A minus can leave part of an early add. Keep its stock until the write is sent.
      const fallback = options?.stock === undefined ? store.desired.get(variantId)?.stock : options.stock
      if (next > before && next > ordinaryLimit(variantId, fallback)) return
      if (own === undefined && !cartKnown.current) store.onTop.add(variantId)
      store.desired.set(variantId, { quantity: next, stock: stockOf(variantId, fallback) })
      setPending((p) => ({ ...p, [variantId]: next }))
      setTotalsPending((p) => ({ ...p, [variantId]: next }))
      haptic()

      // Taking back an add the cart has not heard of removes nothing from it, so there is nothing to undo.
      if (next === 0 && before > 0 && !store.onTop.has(variantId)) {
        const line = linesRef.current.find((l) => l.variant_id === variantId && !isBundleLine(l))
        const name = options?.title ?? line?.product_title ?? line?.title ?? "Item"
        toast.show({
          message: `Removed ${name}`,
          action: before > ordinaryLimit(variantId, fallback) ? undefined : {
            label: "Undo",
            onClick: () => {
              // `before` is a quantity of THIS cart: an Undo after the cart was replaced must not write it into another.
              if (scope.current !== store) return
              void setQuantity(variantId, before)
            },
          },
        })
      }

      // The badge bump belongs to this cart: an animation that lands after a replacement does not bump the new cart.
      const landed = () => {
        if (scope.current === store) setBump((n) => n + 1)
      }
      if (next > before && options?.source && options.thumbnail) {
        // Lazy: the animation code only loads on the first add.
        void import("@lib/motion/fly-to-bag")
          .then((m) => m.flyToBag(options.source, options.thumbnail))
          .catch(() => {})
          .finally(landed)
      } else if (next > before) {
        landed()
      }

      await pump(variantId)
    },
    [serverQtyNow, pump, toast, ordinaryLimit, stockOf]
  )

  const totalsSettled = !restored && Object.keys(totalsPending).length === 0 && Object.keys(pending).length === 0 && Object.keys(busyIds).length === 0

  const value = useMemo<BagContextValue>(
    () => ({
      cart,
      lines,
      count,
      liveCount,
      subtotal,
      belowMinimum,
      isOpen,
      openBag: () => overlay.open(BAG_PARAM, "1"),
      closeBag: () => {
        if (new URL(window.location.href).searchParams.has(BAG_PARAM))
          overlay.close(BAG_PARAM)
      },
      quantityOf,
      quantityOfProduct,
      setQuantity,
      add: (variantId, quantity, options) =>
        setQuantity(variantId, (ownQty(scope.current, variantId) ?? serverQtyNow(variantId)) + quantity, options),
      isBusy: (variantId: string) => !!busyIds[variantId],
      busy: settlement.active > 0 || Object.keys(busyIds).length > 0,
      totalsSettled: totalsSettled && !!cart && !(priorCart.current && settlement.revision === mountedRevision.current) && !settlement.unresolved,
      bump,
      orderMinimum,
      upsellFeatured,
      upsellCheap,
      buyAgain,
      stockOf,
      ordinaryLimit,
      overStock,
    }),
    [
      cart,
      lines,
      count,
      liveCount,
      subtotal,
      belowMinimum,
      isOpen,
      overlay,
      quantityOf,
      quantityOfProduct,
      setQuantity,
      serverQtyNow,
      busyIds,
      totalsSettled,
      pending,
      restored,
      settlement,
      bump,
      orderMinimum,
      upsellFeatured,
      upsellCheap,
      buyAgain,
      stockOf,
      ordinaryLimit,
      overStock,
    ]
  )

  return <BagLive value={value}>{children}</BagLive>
}
