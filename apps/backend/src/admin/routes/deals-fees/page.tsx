import { DealImpactPanel } from "../../lib/lifecycle-results"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Tag } from "@medusajs/icons"
import { Badge, Button, Container, Heading, Input, Label, Switch, Table, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { useStaffMe } from "../../lib/staff-api"
import {
  dollars,
  getSettings,
  getComparison,
  saveComparison,
  getCartTipSettings,
  saveCartTipSettings,
  parseHandles,
  type CartTipSettings,
  type ComparisonSettings,
  listDeals,
  saveSettings,
  updateDeal,
  variationLabel,
  type AdminDeal,
  type DealsFeesSettings,
} from "./deals-fees-api"

type Draft = {
  first_order_free_shipping_enabled: boolean
  first_order_min_subtotal: string
  crypto_discount_enabled: boolean
  crypto_discount_percent: string
  cashapp_fee_enabled: boolean
  cashapp_fee_percent: string
  promotion_caps_enabled: boolean
  promotion_caps: Array<{ code: string; max: string }>
  deal_max_saving_percent: string
}

const toDraft = (s: DealsFeesSettings): Draft => ({
  first_order_free_shipping_enabled: s.first_order_free_shipping_enabled,
  first_order_min_subtotal: String(s.first_order_min_subtotal_cents / 100),
  crypto_discount_enabled: s.crypto_discount_enabled,
  crypto_discount_percent: String(s.crypto_discount_percent),
  cashapp_fee_enabled: s.cashapp_fee_enabled,
  cashapp_fee_percent: String(s.cashapp_fee_percent),
  promotion_caps_enabled: s.promotion_caps_enabled,
  promotion_caps: s.promotion_caps.map((c) => ({ code: c.code, max: String(c.max_discount_cents / 100) })),
  deal_max_saving_percent: String(s.deal_max_saving_percent),
})

const Rule = ({
  id,
  title,
  description,
  enabled,
  onToggle,
  disabled,
  children,
}: {
  id: string
  title: string
  description: string
  enabled: boolean
  onToggle: (value: boolean) => void
  disabled?: boolean
  children?: React.ReactNode
}) => (
  <div className="flex flex-col gap-y-3 px-6 py-4">
    <div className="flex items-center gap-x-3">
      <Switch id={id} checked={enabled} onCheckedChange={onToggle} disabled={disabled} aria-label={`${title} on`} />
      <Label htmlFor={id} weight="plus">
        {title}: {enabled ? "on" : "off"}
      </Label>
    </div>
    <Text size="small" className="text-ui-fg-subtle max-w-3xl">
      {description}
    </Text>
    {children}
  </div>
)

const SettingsPanel = ({ settings }: { settings: DealsFeesSettings }) => {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<Draft>(toDraft(settings))
  useEffect(() => setDraft(toDraft(settings)), [settings])

  const save = useMutation({
    mutationFn: () =>
      saveSettings({
        first_order_free_shipping_enabled: draft.first_order_free_shipping_enabled,
        first_order_min_subtotal_cents: Math.round(Number(draft.first_order_min_subtotal) * 100),
        crypto_discount_enabled: draft.crypto_discount_enabled,
        crypto_discount_percent: Number(draft.crypto_discount_percent),
        cashapp_fee_enabled: draft.cashapp_fee_enabled,
        cashapp_fee_percent: Number(draft.cashapp_fee_percent),
        promotion_caps_enabled: draft.promotion_caps_enabled,
        promotion_caps: draft.promotion_caps
          .filter((c) => c.code.trim())
          .map((c) => ({ code: c.code.trim().toUpperCase(), max_discount_cents: Math.round(Number(c.max) * 100) })),
        deal_max_saving_percent: Number(draft.deal_max_saving_percent),
      }),
    onSuccess: () => {
      toast.success("Deals & fees saved")
      queryClient.invalidateQueries({ queryKey: ["deals-fees-settings"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const field = (key: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, [key]: e.target.value })
  const setCap = (i: number, patch: Partial<{ code: string; max: string }>) =>
    setDraft({ ...draft, promotion_caps: draft.promotion_caps.map((c, j) => (j === i ? { ...c, ...patch } : c)) })

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Rules</Heading>
        <Text size="small" className="text-ui-fg-subtle max-w-3xl">
          The values are the old app's and are UNCONFIRMED. The three customer-facing rules stay OFF until the owner approves them
          (docs/owner-decisions.md). The server applies and re-checks every rule at checkout; nothing here trusts the browser.
        </Text>
      </div>

      <Rule
        id="first-order"
        title="First-order free shipping"
        description="A customer's (or, for guests, an email address's) first non-cancelled order gets free Standard Shipping when the items add up to at least the amount below. Cancelled orders do not count. Plus-tags and Gmail dots are ignored when matching emails."
        enabled={draft.first_order_free_shipping_enabled}
        onToggle={(v) => setDraft({ ...draft, first_order_free_shipping_enabled: v })}
      >
        <div className="flex max-w-xs flex-col gap-y-1">
          <Label size="small" weight="plus" htmlFor="first-order-min">
            Minimum item subtotal ($)
          </Label>
          <Input id="first-order-min" size="small" inputMode="decimal" value={draft.first_order_min_subtotal} onChange={field("first_order_min_subtotal")} />
          <Text size="xsmall" className="text-ui-fg-subtle">
            Old app: $49 in the code, $2 in the production setting. Confirm which is intended.
          </Text>
        </div>
      </Rule>

      <Rule
        id="crypto-discount"
        title="Crypto discount"
        description="Percent off the item total (after promotions, shipping excluded) when the customer pays with crypto. The crypto quote is fixed on the discounted total; it shows as 'Crypto discount' in checkout, the confirmation, emails and the order."
        enabled={draft.crypto_discount_enabled}
        onToggle={(v) => setDraft({ ...draft, crypto_discount_enabled: v })}
      >
        <div className="flex max-w-xs flex-col gap-y-1">
          <Label size="small" weight="plus" htmlFor="crypto-pct">
            Discount (%)
          </Label>
          <Input id="crypto-pct" size="small" inputMode="decimal" value={draft.crypto_discount_percent} onChange={field("crypto_discount_percent")} />
        </div>
      </Rule>

      <Rule
        id="cashapp-fee"
        title="Cash App processing fee"
        description="Percent added to the item total (after promotions) plus shipping when the customer pays with Cash App. The Cash App instructions show the fee-inclusive amount; it shows as 'Cash App fee' everywhere."
        enabled={draft.cashapp_fee_enabled}
        onToggle={(v) => setDraft({ ...draft, cashapp_fee_enabled: v })}
      >
        <div className="flex max-w-xs flex-col gap-y-1">
          <Label size="small" weight="plus" htmlFor="cashapp-pct">
            Fee (%)
          </Label>
          <Input id="cashapp-pct" size="small" inputMode="decimal" value={draft.cashapp_fee_percent} onChange={field("cashapp_fee_percent")} />
        </div>
      </Rule>

      <Rule
        id="promo-caps"
        title="Maximum discount on percentage codes"
        description="A code listed here can never discount more than its maximum in one cart (FIRE20: 20% off, up to $100). On by default: a cap only lowers a discount. The code itself stays a draft until the owner activates it in Promotions."
        enabled={draft.promotion_caps_enabled}
        onToggle={(v) => setDraft({ ...draft, promotion_caps_enabled: v })}
      >
        <div className="flex flex-col gap-y-2">
          {draft.promotion_caps.map((cap, i) => (
            <div key={i} className="flex items-end gap-x-2">
              <div className="flex flex-col gap-y-1">
                <Label size="small" weight="plus" htmlFor={`cap-code-${i}`}>
                  Promotion code
                </Label>
                <Input id={`cap-code-${i}`} size="small" value={cap.code} onChange={(e) => setCap(i, { code: e.target.value })} />
              </div>
              <div className="flex flex-col gap-y-1">
                <Label size="small" weight="plus" htmlFor={`cap-max-${i}`}>
                  Maximum discount ($)
                </Label>
                <Input id={`cap-max-${i}`} size="small" inputMode="decimal" value={cap.max} onChange={(e) => setCap(i, { max: e.target.value })} />
              </div>
              <Button size="small" variant="secondary" onClick={() => setDraft({ ...draft, promotion_caps: draft.promotion_caps.filter((_, j) => j !== i) })}>
                Remove
              </Button>
            </div>
          ))}
          <div>
            <Button size="small" variant="secondary" onClick={() => setDraft({ ...draft, promotion_caps: [...draft.promotion_caps, { code: "", max: "100" }] })}>
              Add a code
            </Button>
          </div>
        </div>
      </Rule>

      <div className="flex flex-col gap-y-2 px-6 py-4">
        <Label htmlFor="deal-max-saving" weight="plus">
          Warn when a fixed-price deal saves more than (%)
        </Label>
        <Text size="small" className="text-ui-fg-subtle max-w-3xl">
          A mix-and-match deal with a fixed price is refused when the price is $0 or at or above the regular total. A saving above this percent is
          allowed but shown as a warning when you save or switch on the deal. 0 turns the warning off.
        </Text>
        <div className="max-w-40">
          <Input id="deal-max-saving" size="small" inputMode="decimal" value={draft.deal_max_saving_percent} onChange={field("deal_max_saving_percent")} />
        </div>
      </div>

      <div className="flex items-center justify-end gap-x-2 px-6 py-4">
        <Button size="small" variant="secondary" onClick={() => setDraft(toDraft(settings))}>
          Reset
        </Button>
        <Button size="small" onClick={() => save.mutate()} isLoading={save.isPending}>
          Save
        </Button>
      </div>
    </Container>
  )
}

const DealsPanel = ({ deals }: { deals: AdminDeal[] }) => {
  const queryClient = useQueryClient()
  const toggle = useMutation({
    mutationFn: (deal: AdminDeal) => updateDeal(deal.id, { status: deal.status === "active" ? "draft" : "active" }),
    onSuccess: (result, deal) => {
      toast.success(`${deal.title} is now ${deal.status === "active" ? "a draft" : "live"}`)
      for (const warning of result.warnings ?? []) toast.warning(warning)
      queryClient.invalidateQueries({ queryKey: ["deals-fees-deals"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Mix-and-match deals</Heading>
        <Text size="small" className="text-ui-fg-subtle max-w-3xl">
          Imported from the old app as DRAFTS. A live deal appears on the storefront Deals page and can be added to a bag. The price is set by the
          server: the average, over the distinct products picked, of each product's price for the whole bundle amount (its real bundle-size price when it
          has one), rounded up to the next $5, and never above the units' regular prices.
        </Text>
      </div>
      <Table>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Deal</Table.HeaderCell>
            <Table.HeaderCell>Sizes</Table.HeaderCell>
            <Table.HeaderCell>Categories</Table.HeaderCell>
            <Table.HeaderCell>Max per strain</Table.HeaderCell>
            <Table.HeaderCell>Status</Table.HeaderCell>
            <Table.HeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {deals.map((deal) => (
            <Table.Row key={deal.id}>
              <Table.Cell>
                <div className="flex flex-col">
                  <Text size="small" weight="plus">
                    {deal.title}
                  </Text>
                  <Text size="xsmall" className="text-ui-fg-subtle">
                    {deal.description}
                  </Text>
                </div>
              </Table.Cell>
              <Table.Cell>
                {deal.variations.map((v, i) => (
                  <div key={i}>
                    {variationLabel(v)}
                    {v.fixed_price_cents ? ` at ${dollars(v.fixed_price_cents)}` : ""}
                  </div>
                ))}
              </Table.Cell>
              <Table.Cell>{deal.category_handles.join(", ")}</Table.Cell>
              <Table.Cell>{deal.max_per_strain}</Table.Cell>
              <Table.Cell>
                <Badge color={deal.status === "active" ? "green" : "grey"}>{deal.status === "active" ? "Live" : "Draft"}</Badge>
              </Table.Cell>
              <Table.Cell>
                <Button size="small" variant="secondary" onClick={() => toggle.mutate(deal)} isLoading={toggle.isPending && toggle.variables?.id === deal.id}>
                  {deal.status === "active" ? "Make draft" : "Go live"}
                </Button>
              </Table.Cell>
            </Table.Row>
          ))}
          {deals.length === 0 ? (
            <Table.Row>
              <Table.Cell>No deals yet. Run: npx medusa exec ./src/scripts/seed-deals.ts</Table.Cell>
              <Table.Cell />
              <Table.Cell />
              <Table.Cell />
              <Table.Cell />
              <Table.Cell />
            </Table.Row>
          ) : null}
        </Table.Body>
      </Table>
    </Container>
  )
}

const ComparisonPanel = ({ settings }: { settings: ComparisonSettings }) => {
  const client = useQueryClient()
  const staff = useStaffMe()
  const canEdit = staff.can("deals.edit")
  const [enabled, setEnabled] = useState(settings.enabled)
  const [amount, setAmount] = useState((settings.minimum_cents / 100).toFixed(2))
  const cents = Math.round(Number(amount) * 100)
  const valid = /^\d+(?:\.\d{1,2})?$/.test(amount) && cents >= 1 && cents <= 100000
  const save = useMutation({
    mutationFn: () => saveComparison({ enabled, minimum_cents: cents }),
    onSuccess: saved => {
      client.setQueryData(["compare-sizes"], saved)
      toast.success("Size comparisons saved")
    },
    onError: (error: Error) => toast.error(error.message),
  })
  return (
    <Container className="p-0">
      <Rule id="compare-sizes" title="Compare sizes" enabled={enabled} onToggle={setEnabled} disabled={!canEdit}
        description="Show how much a larger size saves over the same weight in smaller packs. This only changes the product page and product sheet.">
        <div className="flex max-w-xs flex-col gap-y-2">
          <Label htmlFor="size-minimum">Minimum saving ($)</Label>
          <Input id="size-minimum" inputMode="decimal" value={amount} disabled={!canEdit} onChange={e => setAmount(e.target.value)}
            aria-invalid={!valid} aria-describedby="size-range" />
          <Text id="size-range" size="small">Enter $0.01 to $1,000.00 with up to two decimal places.</Text>
          {canEdit ? <Button size="small" disabled={!valid || save.isPending} onClick={() => save.mutate()}>Save size comparisons</Button>
            : <Text size="small">You can read this setting. Only an owner or manager can change it.</Text>}
        </div>
      </Rule>
    </Container>
  )
}

const CartTipPanel = ({ settings }: { settings: CartTipSettings }) => {
  const client = useQueryClient()
  const staff = useStaffMe()
  const canEdit = staff.can("deals.edit")
  const [enabled, setEnabled] = useState(settings.enabled)
  const [amount, setAmount] = useState((settings.max_price_cents / 100).toFixed(2))
  const [products, setProducts] = useState(settings.excluded_product_handles.join(", "))
  const [categories, setCategories] = useState(settings.excluded_category_handles.join(", "))
  const cents = Math.round(Number(amount) * 100)
  const valid = /^\d+(?:\.\d{1,2})?$/.test(amount) && cents >= 100 && cents <= 100000
  const save = useMutation({
    mutationFn: () => saveCartTipSettings({
      enabled, max_price_cents: cents, excluded_product_handles: parseHandles(products), excluded_category_handles: parseHandles(categories),
    }),
    onSuccess: saved => {
      client.setQueryData(["cart-tip"], saved)
      toast.success("Cart tip saved")
    },
    onError: (error: Error) => toast.error(error.message),
  })
  return (
    <Container className="p-0">
      <Rule id="cart-tip" title="Cart tip" enabled={enabled} onToggle={setEnabled} disabled={!canEdit}
        description="When one small item in stock would lower shipping, the cart suggests it with the true change in the total. Flower, pre-rolls, vapes, extracts and anything sold by weight are never suggested.">
        <div className="flex max-w-xs flex-col gap-y-2">
          <Label htmlFor="tip-max">Highest price of a suggested item ($)</Label>
          <Input id="tip-max" inputMode="decimal" value={amount} disabled={!canEdit} onChange={e => setAmount(e.target.value)}
            aria-invalid={!valid} aria-describedby="tip-range" />
          <Text id="tip-range" size="small">Enter $1.00 to $1,000.00 with up to two decimal places.</Text>
          <Label htmlFor="tip-products">Products never suggested (handles, separated by commas)</Label>
          <Input id="tip-products" value={products} disabled={!canEdit} onChange={e => setProducts(e.target.value)} />
          <Label htmlFor="tip-categories">Categories never suggested (handles, separated by commas)</Label>
          <Input id="tip-categories" value={categories} disabled={!canEdit} onChange={e => setCategories(e.target.value)} aria-describedby="tip-allowed" />
          <Text id="tip-allowed" size="small">
            A tip only ever comes from products whose categories are all on this fixed list of goods with no purchase limit:{" "}
            {(settings.allowed_category_handles ?? []).join(", ") || "none"}. You can remove categories above, never add others.
          </Text>
          {canEdit ? <Button size="small" disabled={!valid || save.isPending} onClick={() => save.mutate()}>Save cart tip</Button>
            : <Text size="small">You can read this setting. Only an owner or manager can change it.</Text>}
        </div>
      </Rule>
    </Container>
  )
}

const DealsFeesPage = () => {
  const cartTip = useQuery({ queryKey: ["cart-tip"], queryFn: getCartTipSettings, retry: false })
  const comparison = useQuery({ queryKey: ["compare-sizes"], queryFn: getComparison, retry: false })
  const settings = useQuery({ queryKey: ["deals-fees-settings"], queryFn: getSettings })
  const deals = useQuery({ queryKey: ["deals-fees-deals"], queryFn: listDeals })

  return (
    <div className="flex flex-col gap-y-4">
      <div>
        <Heading level="h1">Deals & fees</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          First-order shipping, the crypto discount, the Cash App fee, discount caps and mix-and-match deals.
        </Text>
      </div>
      <DealImpactPanel />
      {comparison.error && <Text className="text-ui-fg-error">{comparison.error.message}</Text>}
      {comparison.data && <ComparisonPanel key={comparison.dataUpdatedAt} settings={comparison.data} />}
      {cartTip.error && <Text className="text-ui-fg-error">{cartTip.error.message}</Text>}
      {cartTip.data && <CartTipPanel key={cartTip.dataUpdatedAt} settings={cartTip.data} />}
      {settings.isLoading ? <Text>Loading...</Text> : null}
      {settings.error ? <Text className="text-ui-fg-error">{(settings.error as Error).message}</Text> : null}
      {settings.data ? <SettingsPanel settings={settings.data.settings} /> : null}
      {deals.isLoading ? <Text>Loading deals...</Text> : null}
      {deals.error ? <Text className="text-ui-fg-error">{(deals.error as Error).message}</Text> : null}
      {deals.data ? <DealsPanel deals={deals.data.deals} /> : null}
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Deals & fees",
  icon: Tag,
  nested: "/promotions",
  rank: 1,
})

export default DealsFeesPage
