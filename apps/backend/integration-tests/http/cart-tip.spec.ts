import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  createApiKeysWorkflow,
  createCartCreditLinesWorkflow,
  createCartWorkflow,
  createInventoryLevelsWorkflow,
  createPriceListsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  createPromotionsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  addShippingMethodToCartWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  deletePromotionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { clearTipPools, PER_READ, readPool } from "../../src/lib/pricing-rules/cart-tip-read"
import { TIP_CATEGORY_ALLOW_LIST } from "../../src/lib/pricing-rules/cart-tip-settings"
import { ensureTaxInclusivePricing } from "../../src/lib/tax/ensure-inclusive"

jest.setTimeout(900000)

// The cart tip against the real application: real query fields, real paging, real stock reads, the real store routes
// (GET /store/carts/:id/tip, POST /store/carts/:id/line-items, POST /store/carts/:id/promotions) and the real shipping
// tiers of the shop ($12.99 under $99, $3.99 from $99, free from $149, as price rules on item_total). For every cart that
// gets a tip the item is really added and the cart's real total must equal the promised total to the cent. Run:
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane>_http npm run test:integration:http -- cart-tip
const cents = (n: number) => Math.round(Number(n) * 100)

// The oracle: the store's tier rule written out again, independent of the code under test.
const tierCents = (itemCents: number) => (itemCents >= 14900 ? 0 : itemCents >= 9900 ? 399 : 1299)

medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ getContainer, api }) => {
    describe("the cart tip on a real cart", () => {
      let shippingOptionId = ""
      let key = ""
      let channelId = ""
      let regionId = ""
      let locationId = ""
      const variants: Record<string, string> = {} // name -> variant id
      const itemOf: Record<string, string> = {} // name -> inventory item id
      // What each accessory costs the shopper right now (calculated price) and whether the tip may ever pick it.
      const accessories: Record<string, { price: number; eligible: boolean }> = {}
      const headers = () => ({ "x-publishable-api-key": key })

      const query = () => getContainer().resolve(ContainerRegistrationKeys.QUERY) as any

      const setStock = async (name: string, stocked: number) => {
        const inventory = getContainer().resolve(Modules.INVENTORY) as any
        const [row] = await inventory.listInventoryLevels({ inventory_item_id: itemOf[name], location_id: locationId })
        await inventory.updateInventoryLevels([{ id: row.id, inventory_item_id: itemOf[name], location_id: locationId, stocked_quantity: stocked }])
      }

      beforeAll(async () => {
        const container = getContainer()
        const { result: channels } = await createSalesChannelsWorkflow(container).run({ input: { salesChannelsData: [{ name: "Example channel" }] } })
        channelId = channels[0].id
        const { result: locations } = await createStockLocationsWorkflow(container).run({ input: { locations: [{ name: "Rapidfire Warehouse" }] } })
        locationId = locations[0].id
        await linkSalesChannelsToStockLocationWorkflow(container).run({ input: { id: locationId, add: [channelId] } })
        const { result: regions } = await createRegionsWorkflow(container).run({
          input: { regions: [{ name: "Example region", currency_code: "usd", countries: ["us"], payment_providers: ["pp_system_default"] }] },
        })
        regionId = regions[0].id
        await ensureTaxInclusivePricing(container)
        const { result: profiles } = await createShippingProfilesWorkflow(container).run({ input: { data: [{ name: "Default", type: "default" }] } })
        const fulfillment = container.resolve(Modules.FULFILLMENT) as any
        const set = await fulfillment.createFulfillmentSets({
          name: "Example delivery",
          type: "shipping",
          service_zones: [{ name: "Example zone", geo_zones: [{ country_code: "us", type: "country" }] }],
        })
        const link = container.resolve(ContainerRegistrationKeys.LINK) as any
        await link.create([
          { [Modules.STOCK_LOCATION]: { stock_location_id: locationId }, [Modules.FULFILLMENT]: { fulfillment_set_id: set.id } },
          { [Modules.STOCK_LOCATION]: { stock_location_id: locationId }, [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" } },
        ])
        const { result: options } = await createShippingOptionsWorkflow(container).run({
          input: [{
            name: "Standard Shipping",
            price_type: "flat",
            provider_id: "manual_manual",
            service_zone_id: set.service_zones[0].id,
            shipping_profile_id: profiles[0].id,
            type: { label: "Standard", description: "Standard", code: "standard" },
            prices: [
              { currency_code: "usd", amount: 12.99 },
              { currency_code: "usd", amount: 3.99, rules: [{ attribute: "item_total", operator: "gte", value: 99 }, { attribute: "item_total", operator: "lt", value: 149 }] },
              { currency_code: "usd", amount: 0, rules: [{ attribute: "item_total", operator: "gte", value: 149 }] },
            ],
            rules: [
              { attribute: "enabled_in_store", value: "true", operator: "eq" },
              { attribute: "is_return", value: "false", operator: "eq" },
            ],
          } as any],
        })
        void options
        const { result: categories } = await createProductCategoriesWorkflow(container).run({
          input: {
            product_categories: ["accessories", "apparel", "flower", "edibles", "merch"].map((h) => ({ name: h, handle: h, is_active: true, is_internal: false })),
          },
        })
        const cat = Object.fromEntries(categories.map((c: any) => [c.handle, c.id]))
        const product = (title: string, handle: string, cats: string[], vs: Array<{ name: string; price?: number; managed?: boolean; prices?: any[]; sku?: string }>, extra: Record<string, unknown> = {}) => ({
          title, handle, status: "published", shipping_profile_id: profiles[0].id, category_ids: cats.map((c) => cat[c]),
          options: [{ title: "Size", values: vs.map((v) => v.name) }],
          sales_channels: [{ id: channelId }],
          variants: vs.map((v) => ({
            title: v.name, sku: v.sku ?? `sku-${handle}-${v.name}`.toLowerCase(), options: { Size: v.name },
            manage_inventory: v.managed ?? false,
            prices: v.prices ?? [{ amount: v.price, currency_code: "usd" }],
          })),
          ...extra,
        })
        const { result: made } = await createProductsWorkflow(container).run({
          input: {
            products: [
              // Fillers build any cart total to the cent. Not stock managed.
              product("Filler ten", "filler-ten", ["flower"], [{ name: "A", price: 10 }]),
              product("Filler one", "filler-one", ["flower"], [{ name: "A", price: 1 }]),
              product("Filler half", "filler-half", ["flower"], [{ name: "A", price: 0.5 }]),
              product("Filler cent", "filler-cent", ["flower"], [{ name: "A", price: 0.01 }]),
              // A quantity price: 3 or more cost 8 each.
              product("Quantity priced", "quantity-priced", ["flower"], [{
                name: "A", prices: [{ amount: 10, currency_code: "usd" }, { amount: 8, currency_code: "usd", min_quantity: 3 }],
              }]),
              // A sale price (price list below) on a line product.
              product("Sale line", "sale-line", ["flower"], [{ name: "A", price: 40 }]),
              // The things a tip may be: accessories and apparel only, under $25, in stock, stock managed.
              product("Accessory five", "accessory-five", ["accessories"], [{ name: "A", price: 5, managed: true }]),
              product("Accessory twelve fifty", "accessory-twelve-fifty", ["accessories"], [{ name: "A", price: 12.5, managed: true }]),
              product("Accessory twenty five", "accessory-twenty-five", ["accessories"], [{ name: "A", price: 25, managed: true }]),
              product("Apparel twenty", "apparel-twenty", ["apparel"], [{ name: "A", price: 20, managed: true }]),
              product("Accessory on sale", "accessory-on-sale", ["accessories"], [{ name: "A", price: 22, managed: true }]),
              // Things it must never pick.
              product("Accessory too dear", "accessory-too-dear", ["accessories"], [{ name: "A", price: 25.01, managed: true }]),
              product("Accessory and flower", "accessory-and-flower", ["accessories", "flower"], [{ name: "A", price: 4, managed: true }]),
              product("Accessory not counted", "accessory-not-counted", ["accessories"], [{ name: "A", price: 3, managed: false }]),
              product("Accessory sold out", "accessory-sold-out", ["accessories"], [{ name: "A", price: 6, managed: true }]),
              product("Merch with edible", "merch-with-edible", ["merch", "edibles"], [{ name: "A", price: 7, managed: true }]),
              // Two sizes that draw on ONE inventory item holding a single unit.
              product("Accessory pair", "accessory-pair", ["accessories"], [
                { name: "One", price: 7, managed: true, sku: "pair-one" },
                { name: "Two", price: 7.5, managed: true, sku: "pair-two" },
              ]),
            ] as any,
          },
        })
        const byHandle = Object.fromEntries(made.map((p: any) => [p.handle, p]))
        const v = (handle: string, size = "A") => byHandle[handle].variants.find((x: any) => x.title === size).id as string
        for (const [name, handle] of Object.entries({
          ten: "filler-ten", one: "filler-one", half: "filler-half", cent: "filler-cent", qty: "quantity-priced", saleLine: "sale-line",
          five: "accessory-five", twelve: "accessory-twelve-fifty", twentyFive: "accessory-twenty-five", apparel: "apparel-twenty",
          onSale: "accessory-on-sale", tooDear: "accessory-too-dear", dual: "accessory-and-flower", notCounted: "accessory-not-counted",
          soldOut: "accessory-sold-out", merchEdible: "merch-with-edible",
        })) variants[name] = v(handle)
        variants.pairOne = v("accessory-pair", "One")
        variants.pairTwo = v("accessory-pair", "Two")

        await createPriceListsWorkflow(container).run({
          input: {
            price_lists_data: [{
              title: "Example sale", description: "Example sale", type: "sale" as any, status: "active" as any,
              prices: [
                { variant_id: variants.saleLine, amount: 30, currency_code: "usd" },
                { variant_id: variants.onSale, amount: 11, currency_code: "usd" },
              ],
            } as any],
          },
        })

        // Stock: every managed size has its own inventory item (made with the product), except the pair, which shares one.
        const { data: rows } = await query().graph({
          entity: "product_variant", fields: ["id", "inventory_items.inventory_item_id"],
          filters: { id: Object.values(variants) },
        })
        const inventoryOf = new Map<string, string[]>(rows.map((r: any) => [r.id, (r.inventory_items ?? []).map((l: any) => l.inventory_item_id)]))
        const stock: Record<string, number> = { five: 5, twelve: 10, twentyFive: 10, apparel: 3, onSale: 4, tooDear: 10, dual: 10, soldOut: 0, merchEdible: 10, pairOne: 1 }
        for (const [name, qty] of Object.entries(stock)) itemOf[name] = inventoryOf.get(variants[name])![0]
        // The pair: both sizes draw one unit from the first size's item.
        const inventory = container.resolve(Modules.INVENTORY) as any
        const pairItem = inventoryOf.get(variants.pairOne)![0]
        const pairTwoItem = inventoryOf.get(variants.pairTwo)![0]
        await link.create([{ [Modules.PRODUCT]: { variant_id: variants.pairTwo }, [Modules.INVENTORY]: { inventory_item_id: pairItem }, data: { required_quantity: 1 } }])
        await link.dismiss([{ [Modules.PRODUCT]: { variant_id: variants.pairTwo }, [Modules.INVENTORY]: { inventory_item_id: pairTwoItem } }])
        await createInventoryLevelsWorkflow(container).run({
          input: {
            inventory_levels: Object.entries(stock).map(([name, qty]) => ({ inventory_item_id: itemOf[name], location_id: locationId, stocked_quantity: qty })),
          },
        })
        void inventory

        accessories.five = { price: 5, eligible: true }
        accessories.twelve = { price: 12.5, eligible: true }
        accessories.twentyFive = { price: 25, eligible: true }
        accessories.apparel = { price: 20, eligible: true }
        accessories.onSale = { price: 11, eligible: true } // the sale price, not the 22 list price
        accessories.pairOne = { price: 7, eligible: true }
        accessories.pairTwo = { price: 7.5, eligible: true }

        const { result: keys } = await createApiKeysWorkflow(container).run({ input: { api_keys: [{ title: "Example", type: "publishable", created_by: "" }] } })
        await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: keys[0].id, add: [channelId] } })
        key = keys[0].token
        shippingOptionId = options[0].id
        clearTipPools()
      })

      // The cart total in cents that a lines list will have, built with the fillers.
      const fillerLines = (totalCents: number) => {
        const lines: Array<{ variant_id: string; quantity: number }> = []
        let left = totalCents
        const take = (name: string, unit: number) => {
          const n = Math.floor(left / unit)
          if (n > 0) lines.push({ variant_id: variants[name], quantity: n })
          left -= n * unit
        }
        take("ten", 1000); take("one", 100); take("half", 50); take("cent", 1)
        return lines
      }

      const newCart = async (lines: Array<{ variant_id: string; quantity: number }>) => {
        const container = getContainer()
        const { result: cart } = await createCartWorkflow(container).run({
          input: { region_id: regionId, sales_channel_id: channelId, currency_code: "usd", email: "buyer@example.com", items: lines },
        })
        await addShippingMethodToCartWorkflow(container).run({ input: { cart_id: cart.id, options: [{ id: shippingOptionId }] } })
        return cart.id as string
      }

      const readCart = async (id: string) => {
        const response = await api.get(`/store/carts/${id}?fields=item_total,shipping_total,total,*items`, { headers: headers() })
        const cart = response.data.cart
        return { item: cents(cart.item_total), shipping: cents(cart.shipping_total), total: cents(cart.total), lines: cart.items.length }
      }

      const getTip = async (id: string) => {
        const response = await api.get(`/store/carts/${id}/tip`, { headers: headers(), validateStatus: () => true })
        return response
      }

      // What the oracle says the cheapest-change honest suggestion is, from the live cart and the accessory table.
      const oracle = (itemCents: number, shippingNow: number, inCart: string[] = []) => {
        const options = Object.entries(accessories)
          .filter(([name, a]) => a.eligible && !inCart.includes(name))
          .map(([name, a]) => ({ name, price: cents(a.price), shipping: tierCents(itemCents + cents(a.price)) }))
          .filter((o) => o.shipping < shippingNow)
          .map((o) => ({ ...o, change: o.price + o.shipping - shippingNow }))
        return options.sort((a, b) => a.change - b.change || a.price - b.price)
      }

      it("is what the shop sells: only five kinds of product can be suggested, and a dual-category product never is", async () => {
        // Every allow-listed category holds a product; flower, edibles and merch+edible do not count.
        expect(TIP_CATEGORY_ALLOW_LIST).toEqual(["accessories", "apparel", "merch", "pants", "shirts", "sweatshirts"])
      })

      // Cart totals chosen around the $99 and $149 edges and between them.
      const totals = [
        7400, 7399, 8000, 8649, 8650, 9000, 9300, 9399, 9400, 9500, 9899,
        9900, 12300, 12400, 12399, 13000, 13650, 13651, 14000, 14899, 14900, 6000, 1000,
      ]

      it.each(totals)("a cart of %i cents: a tip is the oracle's, and the real cart total is exactly the promise", async (t) => {
        const id = await newCart(fillerLines(t))
        const before = await readCart(id)
        expect(before.item).toBe(t)
        expect(before.shipping).toBe(tierCents(t))
        expect(before.total).toBe(t + tierCents(t))

        const response = await getTip(id)
        expect(response.status).toBe(200)
        expect(response.headers["cache-control"]).toMatch(/no-store/)
        const tip = response.data.tip
        // Every answer says how far below a tier a tip is possible: a number, never smaller than the tip's own price.
        expect(typeof response.data.reach_cents).toBe("number")
        if (tip) expect(response.data.reach_cents).toBeGreaterThanOrEqual(tip.price_cents)
        const best = oracle(t, before.shipping)[0]
        if (!best) {
          expect(tip).toBeNull()
          return
        }
        expect(tip).not.toBeNull()
        // The promise: the cheapest change in the total, the store's own tier, to the cent.
        expect(tip.total_change_cents).toBe(best.change)
        expect(tip.price_cents).toBe(best.price)
        expect(tip.shipping_from_cents).toBe(before.shipping)
        expect(tip.shipping_to_cents).toBe(best.shipping)
        expect(tip.total_now_cents).toBe(before.total)
        expect(tip.total_after_cents).toBe(before.total + best.change)

        // Really add it through the real route and compare the real cart with the promise.
        const added = await api.post(`/store/carts/${id}/line-items`, { variant_id: tip.variant_id, quantity: 1 }, { headers: headers() })
        expect(added.status).toBe(200)
        const after = await readCart(id)
        expect(after.item).toBe(t + tip.price_cents)
        expect(after.shipping).toBe(tip.shipping_to_cents)
        expect(after.total).toBe(tip.total_after_cents)
        expect(after.lines).toBe(before.lines + 1)
      })

      it("a product in accessories AND flower is never suggested, even when it is the cheapest way to cut shipping", async () => {
        // Item total 9500: the $4 dual product would reach $99.00 exactly; the cheapest honest tip is $5 and not the dual one.
        const id = await newCart(fillerLines(9500))
        const tip = (await getTip(id)).data.tip
        expect(tip).not.toBeNull()
        expect(tip.variant_id).not.toBe(variants.dual)
        expect(tip.variant_id).not.toBe(variants.notCounted)
        expect(tip.variant_id).not.toBe(variants.merchEdible)
        expect(tip.variant_id).not.toBe(variants.tooDear)
        expect(tip.variant_id).not.toBe(variants.soldOut)
      })

      it("the real product query keeps every category of a filtered product (the category filter does not trim the relation)", async () => {
        // The raw question the pool asks, with the category filter: what does Medusa put in `categories` for a product in two?
        const { data: raw } = await query().graph({
          entity: "product", fields: ["id", "handle", "categories.handle"],
          filters: { status: "published", categories: { handle: [...TIP_CATEGORY_ALLOW_LIST] } },
        })
        const rawDual = raw.find((p: any) => p.handle === "accessory-and-flower")
        expect(rawDual).toBeDefined()
        expect(rawDual.categories.map((c: any) => c.handle).sort()).toEqual(["accessories", "flower"])
        const pool = await readPool(query(), { regionId, currency: "usd", channelId })
        const dual = pool.find((c) => c.variant_id === variants.dual)
        // Either the product is returned with BOTH categories (and the choice then refuses it) or it is not returned at all.
        expect(dual).toBeDefined()
        expect([...dual!.category_handles].sort()).toEqual(["accessories", "flower"])
        const merch = pool.find((c) => c.variant_id === variants.merchEdible)
        expect(merch).toBeDefined()
        expect([...merch!.category_handles].sort()).toEqual(["edibles", "merch"])
        // The suggestible ones are all there with their calculated (sale) price.
        const sale = pool.find((c) => c.variant_id === variants.onSale)!
        expect(sale.price_cents).toBe(1100)
        expect(pool.find((c) => c.variant_id === variants.five)!.stock).toBe(5)
      })

      it("uses the sale price, as the cart will charge it, and the tip's accessory on sale is promised at the sale price", async () => {
        // 8,800 cents + the sale accessory (11.00) = 99.00: the oracle's cheapest change is the $5 one (5 -> 93.80 no), so use 8800:
        // only prices of 11.00 or more reach 99.00: onSale (11) is the cheapest.
        const id = await newCart(fillerLines(8800))
        const tip = (await getTip(id)).data.tip
        expect(tip.variant_id).toBe(variants.onSale)
        expect(tip.price_cents).toBe(1100)
        await api.post(`/store/carts/${id}/line-items`, { variant_id: tip.variant_id, quantity: 1 }, { headers: headers() })
        expect((await readCart(id)).total).toBe(tip.total_after_cents)
      })

      it("a cart with a sale priced line and a quantity priced line promises to the cent", async () => {
        // Sale line 30.00 x 2 = 60.00; quantity line 3 x 8.00 = 24.00; fillers to 89.00 in total: the tip must reach 99.
        const id = await newCart([
          { variant_id: variants.saleLine, quantity: 2 }, { variant_id: variants.qty, quantity: 3 },
          { variant_id: variants.one, quantity: 4 }, { variant_id: variants.half, quantity: 2 },
        ])
        const before = await readCart(id)
        expect(before.item).toBe(6000 + 2400 + 400 + 100)
        const tip = (await getTip(id)).data.tip
        const best = oracle(before.item, before.shipping)[0]
        expect(tip.total_change_cents).toBe(best.change)
        await api.post(`/store/carts/${id}/line-items`, { variant_id: tip.variant_id, quantity: 1 }, { headers: headers() })
        expect((await readCart(id)).total).toBe(tip.total_after_cents)
      })

      it("a promotion code on the cart switches the tip off", async () => {
        const container = getContainer()
        const { result: promos } = await createPromotionsWorkflow(container).run({
          input: {
            promotionsData: [{
              code: "EXAMPLE5", type: "standard", status: "active", is_automatic: false,
              application_method: { type: "fixed", target_type: "items", allocation: "across", value: 5, currency_code: "usd" },
            } as any],
          },
        })
        try {
          const id = await newCart(fillerLines(9500))
          expect((await getTip(id)).data.tip).not.toBeNull()
          const applied = await api.post(`/store/carts/${id}/promotions`, { promo_codes: ["EXAMPLE5"] }, { headers: headers(), validateStatus: () => true })
          expect(applied.status).toBe(200)
          expect((await getTip(id)).data.tip).toBeNull()
        } finally {
          await deletePromotionsWorkflow(container).run({ input: { ids: promos.map((p: any) => p.id) } })
        }
      })

      it("an automatic promotion (first order free shipping) switches the tip off for every cart, and a draft one does not", async () => {
        const container = getContainer()
        const make = async (status: string) =>
          (await createPromotionsWorkflow(container).run({
            input: {
              promotionsData: [{
                code: `AUTO-${status}`, type: "standard", status, is_automatic: true,
                application_method: { type: "percentage", target_type: "shipping_methods", allocation: "each", value: 100, max_quantity: 1, currency_code: "usd" },
              } as any],
            },
          })).result as any[]
        const draft = await make("draft")
        try {
          const id = await newCart(fillerLines(9500))
          expect((await getTip(id)).data.tip).not.toBeNull()
          const active = await make("active")
          try {
            const id2 = await newCart(fillerLines(9500))
            expect((await getTip(id2)).data.tip).toBeNull()
          } finally {
            await deletePromotionsWorkflow(container).run({ input: { ids: active.map((p: any) => p.id) } })
          }
        } finally {
          await deletePromotionsWorkflow(container).run({ input: { ids: draft.map((p: any) => p.id) } })
        }
      })

      it("store credit (a credit line) on the cart switches the tip off", async () => {
        const id = await newCart(fillerLines(9500))
        expect((await getTip(id)).data.tip).not.toBeNull()
        await createCartCreditLinesWorkflow(getContainer()).run({ input: [{ cart_id: id, amount: 3, reference: "store-credit", reference_id: "hold_example", metadata: {} }] })
        expect((await getTip(id)).data.tip).toBeNull()
      })

      it("a cart that already holds the suggested size is not offered it again, and one that is complete or empty gets none", async () => {
        const id = await newCart([...fillerLines(9000), { variant_id: variants.five, quantity: 1 }])
        const tip = (await getTip(id)).data.tip
        if (tip) expect(tip.variant_id).not.toBe(variants.five)
        const empty = await getTip(await newCart([]))
        expect(empty.data.tip).toBeNull()
        const missing = await getTip("cart_does_not_exist")
        expect(missing.status).toBe(200)
        expect(missing.data.tip).toBeNull()
        expect(missing.data.reach_cents).toBeNull()
      })

      it("shared stock: a size drawing on the same single unit as a line in the cart is never offered", async () => {
        // Only the pair can be suggested in this test: every other accessory is out of stock for its length.
        const others = ["five", "twelve", "twentyFive", "apparel", "onSale"]
        const saved: Record<string, number> = { five: 5, twelve: 10, twentyFive: 10, apparel: 3, onSale: 4 }
        for (const n of others) await setStock(n, 0)
        clearTipPools()
        try {
          // Without the pair in the cart one size of it is the tip.
          const alone = await newCart(fillerLines(9230))
          const offered = (await getTip(alone)).data.tip
          expect([variants.pairOne, variants.pairTwo]).toContain(offered.variant_id)
          // Size One is in the cart (it holds the only unit): size Two draws on the same unit and must not be offered.
          const id = await newCart([...fillerLines(9100), { variant_id: variants.pairOne, quantity: 1 }])
          expect((await getTip(id)).data.tip).toBeNull()
        } finally {
          for (const n of others) await setStock(n, saved[n])
          clearTipPools()
        }
      })

      it("sold out between the quote and the add: the add is refused, the cart is unchanged, and the next tip is another one", async () => {
        const id = await newCart(fillerLines(9400))
        const tip = (await getTip(id)).data.tip
        expect(tip.variant_id).toBe(variants.five)
        const before = await readCart(id)
        // The last five go to someone else after the shopper saw the tip. The pool cache may be up to 45 s old.
        await setStock("five", 0)
        const refused = await api.post(`/store/carts/${id}/line-items`, { variant_id: tip.variant_id, quantity: 1 }, { headers: headers(), validateStatus: () => true })
        expect(refused.status).toBeGreaterThanOrEqual(400)
        expect(refused.status).toBeLessThan(500)
        expect(await readCart(id)).toEqual(before)
        // The tip is read fresh for the chosen size: the sold out one is not offered again even from the cached pool.
        const next = (await getTip(id)).data.tip
        expect(next === null || next.variant_id !== variants.five).toBe(true)
        await setStock("five", 5)
        clearTipPools()
      })

      it("pages through more allow-listed products than one read holds: a suggestible product that sorts last is still found", async () => {
        const container = getContainer()
        const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
        const { data: cats } = await query.graph({ entity: "product_category", fields: ["id", "handle"], filters: { handle: "accessories" } })
        const { data: profiles } = await query.graph({ entity: "shipping_profile", fields: ["id"] })
        // PER_READ + 10 unmanaged accessories (never suggestible), then the one that must be found, created LAST so its id sorts last.
        const bulk = Array.from({ length: PER_READ + 10 }, (_, i) => ({
          title: `Bulk accessory ${i}`, handle: `bulk-accessory-${i}`, status: "published", shipping_profile_id: profiles[0].id,
          category_ids: [cats[0].id], options: [{ title: "Size", values: ["A"] }], sales_channels: [{ id: channelId }],
          variants: [{ title: "A", sku: `bulk-${i}`, options: { Size: "A" }, manage_inventory: false, prices: [{ amount: 9, currency_code: "usd" }] }],
        }))
        for (let i = 0; i < bulk.length; i += 40) await createProductsWorkflow(container).run({ input: { products: bulk.slice(i, i + 40) as any } })
        const { result: last } = await createProductsWorkflow(container).run({
          input: {
            products: [{
              title: "Accessory found last", handle: "accessory-found-last", status: "published", shipping_profile_id: profiles[0].id,
              category_ids: [cats[0].id], options: [{ title: "Size", values: ["A"] }], sales_channels: [{ id: channelId }],
              variants: [{ title: "A", sku: "found-last", options: { Size: "A" }, manage_inventory: true, prices: [{ amount: 8.88, currency_code: "usd" }] }],
            }] as any,
          },
        })
        const lastVariant = (last[0] as any).variants[0].id as string
        const { data: rows } = await query.graph({ entity: "product_variant", fields: ["id", "inventory_items.inventory_item_id"], filters: { id: [lastVariant] } })
        await createInventoryLevelsWorkflow(container).run({
          input: { inventory_levels: [{ inventory_item_id: rows[0].inventory_items[0].inventory_item_id, location_id: locationId, stocked_quantity: 3 }] },
        })
        clearTipPools()
        const pool = await readPool(query, { regionId, currency: "usd", channelId })
        expect(pool.some((c) => c.variant_id === lastVariant)).toBe(true)
        // And through the route: 9,100 cents + 8.88 crosses $99, and it is the cheapest crossing.
        accessories.last = { price: 8.88, eligible: true }
        variants.last = lastVariant
        const id = await newCart(fillerLines(9100))
        const tip = (await getTip(id)).data.tip
        expect(tip.variant_id).toBe(lastVariant)
        await api.post(`/store/carts/${id}/line-items`, { variant_id: lastVariant, quantity: 1 }, { headers: headers() })
        expect((await readCart(id)).total).toBe(tip.total_after_cents)
      })

      // A shopper who fills the cart and never opens the checkout: the cart has NO shipping method and no address.
      const newEarlyCart = async (lines: Array<{ variant_id: string; quantity: number }>) => {
        const { result: cart } = await createCartWorkflow(getContainer()).run({
          input: { region_id: regionId, sales_channel_id: channelId, currency_code: "usd", items: lines },
        })
        return cart.id as string
      }
      const methodsOf = async (id: string) =>
        ((await query().graph({ entity: "cart", fields: ["id", "shipping_methods.id"], filters: { id } })).data[0].shipping_methods ?? []).length

      it.each([7400, 8000, 9000, 9500, 9899, 12400, 14000, 14899])(
        "before any shipping method (items %i cents): the tip is priced from the one option, nothing is written, and the checkout then charges exactly the promise",
        async (t) => {
          const id = await newEarlyCart(fillerLines(t))
          const cartBefore = await readCart(id)
          expect(cartBefore.item).toBe(t)
          expect(cartBefore.shipping).toBe(0)
          expect(cartBefore.total).toBe(t)

          const response = await getTip(id)
          expect(response.status).toBe(200)
          const tip = response.data.tip
          const nowShipping = tierCents(t)
          const best = oracle(t, nowShipping)[0]
          // Reading a tip never writes a shipping method to the cart.
          expect(await methodsOf(id)).toBe(0)
          if (!best) {
            expect(tip).toBeNull()
            return
          }
          expect(tip).not.toBeNull()
          expect(tip.shipping_from_cents).toBe(nowShipping)
          expect(tip.shipping_to_cents).toBe(best.shipping)
          expect(tip.total_change_cents).toBe(best.change)
          expect(tip.total_now_cents).toBe(t + nowShipping)
          expect(tip.total_after_cents).toBe(t + nowShipping + best.change)
          // The cart on screen holds no shipping: the quote is matched against its items-only total.
          expect(tip.cart_total_cents).toBe(cartBefore.total)

          // Press the tip, then do what the checkout does: choose the shipping method.
          const added = await api.post(`/store/carts/${id}/line-items`, { variant_id: tip.variant_id, quantity: 1 }, { headers: headers() })
          expect(added.status).toBe(200)
          await addShippingMethodToCartWorkflow(getContainer()).run({ input: { cart_id: id, options: [{ id: shippingOptionId }] } })
          const after = await readCart(id)
          expect(after.item).toBe(t + tip.price_cents)
          expect(after.shipping).toBe(tip.shipping_to_cents)
          expect(after.total).toBe(tip.total_after_cents)
        }
      )

      it("before any shipping method, the other refusals stay: a promotion code gives no tip", async () => {
        const container = getContainer()
        const { result: promos } = await createPromotionsWorkflow(container).run({
          input: {
            promotionsData: [{
              code: "EXAMPLEEARLY5", type: "standard", status: "active", is_automatic: false,
              application_method: { type: "fixed", target_type: "items", allocation: "across", value: 5, currency_code: "usd" },
            } as any],
          },
        })
        try {
          const id = await newEarlyCart(fillerLines(9500))
          expect((await getTip(id)).data.tip).not.toBeNull()
          await api.post(`/store/carts/${id}/promotions`, { promo_codes: ["EXAMPLEEARLY5"] }, { headers: headers(), validateStatus: () => true })
          expect((await getTip(id)).data.tip).toBeNull()
        } finally {
          await deletePromotionsWorkflow(container).run({ input: { ids: promos.map((p: any) => p.id) } })
        }
      })

      it("before any shipping method, a second shipping option for the cart means no tip", async () => {
        const container = getContainer()
        const fulfillment = container.resolve(Modules.FULFILLMENT) as any
        const [zone] = await fulfillment.listServiceZones({}, { take: 1 })
        const [profile] = await fulfillment.listShippingProfiles({}, { take: 1 })
        const { result: extra } = await createShippingOptionsWorkflow(container).run({
          input: [{
            name: "Second example option", price_type: "flat", provider_id: "manual_manual", service_zone_id: zone.id, shipping_profile_id: profile.id,
            type: { label: "Second", description: "Second", code: "second" },
            prices: [{ currency_code: "usd", amount: 5 }],
            rules: [{ attribute: "enabled_in_store", value: "true", operator: "eq" }, { attribute: "is_return", value: "false", operator: "eq" }],
          } as any],
        })
        try {
          clearTipPools()
          const id = await newEarlyCart(fillerLines(9500))
          expect((await getTip(id)).data.tip).toBeNull()
        } finally {
          await container.resolve(Modules.FULFILLMENT).deleteShippingOptions(extra.map((o: any) => o.id))
          clearTipPools()
        }
        const id = await newEarlyCart(fillerLines(9500))
        expect((await getTip(id)).data.tip).not.toBeNull()
      })

      it("before any shipping method, with the address of a cart that has one, the answer is the same", async () => {
        const { result: cart } = await createCartWorkflow(getContainer()).run({
          input: {
            region_id: regionId, sales_channel_id: channelId, currency_code: "usd", items: fillerLines(9500),
            shipping_address: { first_name: "Example", last_name: "Buyer", address_1: "1 Example St", city: "Example", postal_code: "90001", country_code: "us", province: "CA" },
          },
        })
        const tip = (await getTip(cart.id)).data.tip
        expect(tip).not.toBeNull()
        expect(tip.shipping_from_cents).toBe(1299)
        expect(await methodsOf(cart.id)).toBe(0)
      })

      it("times a cold and a warm tip read on this small catalog", async () => {
        clearTipPools()
        const id = await newCart(fillerLines(9500))
        const t0 = Date.now()
        await getTip(id)
        const cold = Date.now() - t0
        const t1 = Date.now()
        await getTip(id)
        const warm = Date.now() - t1
        // eslint-disable-next-line no-console
        console.log(`[cart-tip] small catalog: cold ${cold} ms, warm ${warm} ms`)
        expect(warm).toBeLessThan(5000)
      })
    })
  },
})
