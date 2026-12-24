import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  createApiKeysWorkflow,
  createInventoryLevelsWorkflow,
  createPriceListsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createStockLocationsWorkflow,
  deleteProductVariantsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { PUBLIC_PRODUCT_METADATA_KEYS, PUBLIC_VARIANT_METADATA_KEYS } from "../../src/lib/public-metadata"

jest.setTimeout(240000)

// Review speed-catalog-pages-fix1 finding 4: the visibility rules of the public card route (GET /store/catalog-cards)
// were tested only against a hand-written query fake. This spec runs the real application, the real modules, the
// real route and the real GET /store/products against a disposable database, and checks the card route against the
// store product route itself (ids, prices, stock, category relation) plus explicit expectations. Run:
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane>_http npm run test:integration:http -- catalog-cards
// or `npm run verify -- --integration`.
medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ getContainer, api }) => {
    describe("GET /store/catalog-cards against the real modules", () => {
      let s: {
        key: string
        regionId: string
        cats: { open: string; inactive: string; internal: string }
        ids: Record<string, string>
        variants: Record<string, string>
      }

      beforeAll(async () => {
        const container = getContainer()
        const { result: channels } = await createSalesChannelsWorkflow(container).run({
          input: { salesChannelsData: [{ name: "Example channel" }, { name: "Other channel" }] },
        })
        const [channel, other] = channels
        const { result: locations } = await createStockLocationsWorkflow(container).run({ input: { locations: [{ name: "Rapidfire Warehouse" }] } })
        await linkSalesChannelsToStockLocationWorkflow(container).run({ input: { id: locations[0].id, add: [channel.id] } })
        const { result: regions } = await createRegionsWorkflow(container).run({
          input: {
            regions: [
              { name: "Example region", currency_code: "usd", countries: ["us"] },
              { name: "Other region", currency_code: "usd", countries: ["ca"] },
            ],
          },
        })
        const [region, otherRegion] = regions
        const { result: categories } = await createProductCategoriesWorkflow(container).run({
          input: {
            product_categories: [
              { name: "Flower", handle: "flower", is_active: true, is_internal: false },
              { name: "Hidden", handle: "hidden", is_active: false, is_internal: false },
              { name: "Staff", handle: "staff", is_active: true, is_internal: true },
            ],
          },
        })
        const [open, inactive, internal] = categories
        const one = (title: string, extra: Record<string, unknown> = {}) => ({
          title,
          options: [{ title: "Size", values: ["One"] }],
          sales_channels: [{ id: channel.id }],
          status: "published",
          variants: [{ title: "One", options: { Size: "One" }, manage_inventory: false, prices: [{ amount: 10, currency_code: "usd" }] }],
          ...extra,
        })
        const { result: products } = await createProductsWorkflow(container).run({
          input: {
            products: [
              one("Visible", {
                category_ids: [open.id, inactive.id, internal.id],
                metadata: { unit: "g", low_stock_threshold: 5, legacy_id: "legacy-1" },
                options: [{ title: "Size", values: ["One", "Two"] }],
                variants: [
                  {
                    title: "One", options: { Size: "One" }, manage_inventory: false, prices: [{ amount: 10, currency_code: "usd" }],
                    metadata: { denomination: 0.125, popular: true, low_stock_threshold: 3, sale_price: 5, legacy_id: "legacy-v1" },
                  },
                  { title: "Two", options: { Size: "Two" }, manage_inventory: false, prices: [{ amount: 20, currency_code: "usd" }] },
                ],
              }),
              one("Draft", { status: "draft", category_ids: [open.id] }),
              one("Other channel", { sales_channels: [{ id: other.id }], category_ids: [open.id] }),
              one("Region priced", {
                variants: [{ title: "One", options: { Size: "One" }, manage_inventory: false, prices: [{ amount: 7, currency_code: "usd", rules: { region_id: region.id } }] }],
              }),
              one("Priced elsewhere", {
                variants: [{ title: "One", options: { Size: "One" }, manage_inventory: false, prices: [{ amount: 9, currency_code: "usd", rules: { region_id: otherRegion.id } }] }],
              }),
              one("On sale", { variants: [{ title: "One", options: { Size: "One" }, manage_inventory: false, prices: [{ amount: 30, currency_code: "usd" }] }] }),
              one("No price", { variants: [{ title: "One", options: { Size: "One" }, manage_inventory: false, prices: [] }] }),
              one("Stocked", {
                options: [{ title: "Size", values: ["Kept", "Empty", "Backorder"] }],
                variants: [
                  { title: "Kept", options: { Size: "Kept" }, manage_inventory: true, prices: [{ amount: 15, currency_code: "usd" }] },
                  { title: "Empty", options: { Size: "Empty" }, manage_inventory: true, prices: [{ amount: 15, currency_code: "usd" }] },
                  { title: "Backorder", options: { Size: "Backorder" }, manage_inventory: true, allow_backorder: true, prices: [{ amount: 15, currency_code: "usd" }] },
                ],
              }),
              one("Inactive category only", { category_ids: [inactive.id] }),
            ] as any,
          },
        })
        const byTitle = Object.fromEntries(products.map((p: any) => [p.title, p]))
        const variant = (title: string, v: string) => byTitle[title].variants.find((x: any) => x.title === v).id as string
        await deleteProductVariantsWorkflow(container).run({ input: { ids: [variant("Visible", "Two")] } })
        await createPriceListsWorkflow(container).run({
          input: {
            price_lists_data: [{
              title: "Example sale",
              description: "Example sale",
              type: "sale" as any,
              status: "active" as any,
              prices: [{ variant_id: variant("On sale", "One"), amount: 20, currency_code: "usd" }],
            } as any],
          },
        })
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "product_variant",
          fields: ["id", "inventory_items.inventory_item_id"],
          filters: { id: [variant("Stocked", "Kept")] },
        })
        const itemId = (data[0] as any).inventory_items[0].inventory_item_id as string
        await createInventoryLevelsWorkflow(container).run({
          input: { inventory_levels: [{ inventory_item_id: itemId, location_id: locations[0].id, stocked_quantity: 5 }] },
        })
        const { result: keys } = await createApiKeysWorkflow(container).run({ input: { api_keys: [{ title: "Example", type: "publishable", created_by: "" }] } })
        await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: keys[0].id, add: [channel.id] } })
        s = {
          key: keys[0].token,
          regionId: region.id,
          cats: { open: open.id, inactive: inactive.id, internal: internal.id },
          ids: Object.fromEntries(products.map((p: any) => [p.title, p.id])),
          variants: {
            visibleOne: variant("Visible", "One"),
            visibleTwo: variant("Visible", "Two"),
            sale: variant("On sale", "One"),
            region: variant("Region priced", "One"),
            elsewhere: variant("Priced elsewhere", "One"),
            noPrice: variant("No price", "One"),
            kept: variant("Stocked", "Kept"),
            empty: variant("Stocked", "Empty"),
            backorder: variant("Stocked", "Backorder"),
          },
        }
      })

      const headers = () => ({ headers: { "x-publishable-api-key": s.key } })
      const cards = async (extra = "") => {
        const res = await api.get(`/store/catalog-cards?region_id=${s.regionId}${extra}`, headers())
        expect(res.status).toBe(200)
        return res.data as { products: any[]; count: number; offset: number }
      }
      const storeProducts = async (extra = "") => {
        const fields = "id,handle,title,*categories,*variants,*variants.calculated_price,+variants.inventory_quantity"
        const res = await api.get(`/store/products?region_id=${s.regionId}&limit=100&fields=${encodeURIComponent(fields)}${extra}`, headers())
        expect(res.status).toBe(200)
        return res.data.products as any[]
      }
      const shape = (p: any) => ({
        id: p.id,
        categories: (p.categories ?? []).map((c: any) => c.id).sort(),
        variants: (p.variants ?? [])
          .map((v: any) => ({
            id: v.id,
            calculated: v.calculated_price?.calculated_amount ?? null,
            original: v.calculated_price?.original_amount ?? null,
            stock: v.manage_inventory ? v.inventory_quantity ?? null : null,
          }))
          .sort((a: any, b: any) => a.id.localeCompare(b.id)),
      })
      const byId = (list: any[]) => list.map(shape).sort((a, b) => a.id.localeCompare(b.id))

      it("lists only published products in the key's channel, priced and stocked as /store/products prices them", async () => {
        const { products, count } = await cards()
        const visible = ["Visible", "Region priced", "Priced elsewhere", "On sale", "No price", "Stocked", "Inactive category only"]
        expect(products.map((p) => p.id).sort()).toEqual(visible.map((t) => s.ids[t]).sort())
        expect(count).toBe(visible.length)
        expect(byId(products)).toEqual(byId(await storeProducts()))

        const variantOf = (id: string) => products.flatMap((p) => p.variants).find((v: any) => v.id === id)
        expect(variantOf(s.variants.visibleTwo)).toBeUndefined() // soft-deleted size
        expect(variantOf(s.variants.visibleOne).calculated_price).toEqual({ calculated_amount: 10, original_amount: 10 })
        expect(variantOf(s.variants.sale).calculated_price).toEqual({ calculated_amount: 20, original_amount: 30 })
        expect(variantOf(s.variants.region).calculated_price?.calculated_amount).toBe(7)
        expect(variantOf(s.variants.elsewhere).calculated_price?.calculated_amount ?? null).toBeNull()
        expect(variantOf(s.variants.noPrice).calculated_price?.calculated_amount ?? null).toBeNull()
        expect(variantOf(s.variants.kept)).toMatchObject({ manage_inventory: true, inventory_quantity: 5 })
        expect(variantOf(s.variants.empty)).toMatchObject({ manage_inventory: true, allow_backorder: false })
        expect(variantOf(s.variants.empty).inventory_quantity ?? 0).toBe(0)
        expect(variantOf(s.variants.backorder)).toMatchObject({ manage_inventory: true, allow_backorder: true })
      })

      it("sends only the allow-listed fields", async () => {
        const { products } = await cards()
        for (const p of products) {
          expect(Object.keys(p).sort()).toEqual(["categories", "created_at", "handle", "id", "metadata", "strain_profile", "thumbnail", "title", "variants"])
          for (const key of Object.keys(p.metadata)) expect(PUBLIC_PRODUCT_METADATA_KEYS).toContain(key)
          for (const v of p.variants) {
            expect(Object.keys(v).sort()).toEqual(["allow_backorder", "calculated_price", "id", "inventory_quantity", "manage_inventory", "metadata", "title"])
            for (const key of Object.keys(v.metadata)) expect(PUBLIC_VARIANT_METADATA_KEYS).toContain(key)
          }
          for (const c of p.categories) expect(Object.keys(c).sort()).toEqual(["handle", "id", "name"])
        }
        const visible = products.find((p) => p.id === s.ids["Visible"])
        expect(visible.metadata.unit).toBe("g")
        expect(visible.metadata).not.toHaveProperty("low_stock_threshold")
        expect(visible.metadata).not.toHaveProperty("legacy_id")
        // Variant metadata: exactly the public keys a card reads (the staff popular flag and the denomination).
        const one = visible.variants.find((v: any) => v.id === s.variants.visibleOne)
        expect(one.metadata).toEqual({ denomination: 0.125, popular: true })
      })

      it("applies the store route's category rule and returns the relation as the store route does", async () => {
        const open = await cards(`&category_id=${s.cats.open}`)
        expect(open.products.map((p) => p.id)).toEqual([s.ids["Visible"]])
        expect(byId(open.products)).toEqual(byId(await storeProducts(`&category_id=${s.cats.open}`)))
        // The relation is the product's whole relation (inactive and internal categories included), as the store route
        // returns it: a category filter selects products, it does not trim the relation.
        expect(open.products[0].categories.map((c: any) => c.id).sort()).toEqual([s.cats.open, s.cats.inactive, s.cats.internal].sort())
        for (const hidden of [s.cats.inactive, s.cats.internal]) {
          const listing = await cards(`&category_id=${hidden}`)
          expect(listing.products).toEqual([])
          expect(listing.count).toBe(0)
        }
      })

      it("pages by product id with a stable count", async () => {
        const all = (await cards()).products.map((p) => p.id)
        const seen: string[] = []
        for (let offset = 0; offset < all.length; offset += 2) {
          const page = await cards(`&offset=${offset}&limit=2`)
          expect(page.count).toBe(all.length)
          expect(page.offset).toBe(offset)
          seen.push(...page.products.map((p) => p.id))
        }
        expect(seen).toEqual([...all].sort())
        expect(new Set(seen).size).toBe(all.length)
        expect((await cards(`&offset=${all.length}&limit=2`)).products).toEqual([])
      })

      it("refuses a key with no single channel and malformed paging", async () => {
        const bad = await api.get(`/store/catalog-cards?region_id=${s.regionId}&limit=501`, headers()).catch((e: any) => e.response)
        expect(bad.status).toBe(400)
        const noRegion = await api.get(`/store/catalog-cards`, headers()).catch((e: any) => e.response)
        expect(noRegion.status).toBe(400)
      })
    })
  },
})
