import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  createApiKeysWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/core-flows"

jest.setTimeout(180000)

// Two people, one browser: the first one's sign-in ran out, so the browser still holds the cart of that account. The second one signs in,
// and the storefront asks for the cart to be moved to the new account (POST /store/carts/:id/customer). Real sign-in, real routes.
medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ api, getContainer }) => {
    describe("moving a cart to the account that signed in", () => {
      const address = { first_name: "First", last_name: "Person", address_1: "1 Private Way", city: "Example", province: "CA", postal_code: "90000", country_code: "us" }
      let key: string, regionId: string
      beforeAll(async () => {
        const container = getContainer()
        const { result: channels } = await createSalesChannelsWorkflow(container).run({ input: { salesChannelsData: [{ name: "Example channel" }] } })
        const { result: regions } = await createRegionsWorkflow(container).run({ input: { regions: [{ name: "Example region", currency_code: "usd", countries: ["us"] }] } })
        const { result: keys } = await createApiKeysWorkflow(container).run({ input: { api_keys: [{ title: "Example", type: "publishable", created_by: "" }] } })
        await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: keys[0].id, add: [channels[0].id] } })
        key = keys[0].token
        regionId = regions[0].id
      })

      const as = (token?: string) => ({
        headers: { "x-publishable-api-key": key, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        validateStatus: () => true,
      })
      const account = async (email: string) => {
        const who = { email, password: "example-password-1" }
        const registered = await api.post("/auth/customer/emailpass/register", who, as())
        const created = await api.post("/store/customers", { email }, as(registered.data.token))
        const signedIn = await api.post("/auth/customer/emailpass", who, as())
        expect(signedIn.status).toBe(200)
        const again = async () => (await api.post("/auth/customer/emailpass", who, as())).data.token as string
        return { id: created.data.customer.id as string, token: signedIn.data.token as string, again }
      }
      const cartOf = async (token?: string, more: object = {}) => {
        const { status, data } = await api.post("/store/carts", { region_id: regionId, shipping_address: address, ...more }, as(token))
        expect(status).toBe(200)
        return data.cart.id as string
      }
      const owner = async (id: string) => {
        const { data } = await getContainer().resolve("query").graph({ entity: "cart", fields: ["customer_id", "email"], filters: { id } })
        return data[0]
      }

      it("never gives the cart of one account to another", async () => {
        const first = await account("first@example.com")
        const second = await account("second@example.com")
        const cart = await cartOf(first.token)
        expect((await owner(cart)).customer_id).toBe(first.id)
        const collection = (await api.post("/store/payment-collections", { cart_id: cart }, as(first.token))).data.payment_collection.id

        for (const answer of [
          await api.post(`/store/carts/${cart}/customer`, {}, as(second.token)),
          await api.get(`/store/carts/${cart}`, as(second.token)),
          await api.post(`/store/carts/${cart}`, { email: "second@example.com" }, as(second.token)),
          await api.post(`/store/carts/${cart}/promotions`, { promo_codes: [] }, as(second.token)),
          await api.post("/store/payment-collections", { cart_id: cart }, as(second.token)),
          await api.post(`/store/payment-collections/${collection}/payment-sessions`, { provider_id: "pp_system_default" }, as(second.token)),
        ]) {
          expect({ status: answer.status, message: answer.data.message }).toEqual({ status: 404, message: "Cart not found" })
          expect(JSON.stringify(answer.data)).not.toContain("Private Way")
        }
        expect(await owner(cart)).toMatchObject({ customer_id: first.id, email: "first@example.com" })

        // The first one signs in again and finds the cart as it was.
        const back = await api.get(`/store/carts/${cart}?fields=id,*shipping_address`, as(await first.again()))
        expect(back.data.cart.shipping_address.address_1).toBe("1 Private Way")
      })

      it("never gives away the cart of an account that was deleted", async () => {
        const gone = await account("gone@example.com")
        const second = await account("next@example.com")
        const cart = await cartOf(gone.token)
        await getContainer().resolve("customer").softDeleteCustomers([gone.id])
        expect((await api.post(`/store/carts/${cart}/customer`, {}, as(second.token))).status).toBe(404)
      })

      it("makes a guest's cart the cart of the account that saves an address in it", async () => {
        const shopper = await account("late@example.com")
        const cart = await cartOf(undefined, { email: "guest@example.com" })
        expect((await owner(cart)).customer_id).not.toBe(shopper.id)
        expect((await api.post(`/store/carts/${cart}`, { shipping_address: address }, as(shopper.token))).status).toBe(200)
        expect((await owner(cart)).customer_id).toBe(shopper.id)
      })

      it("still gives a guest's cart to the account, and an account its own cart again", async () => {
        const shopper = await account("shopper@example.com")
        for (const cart of [await cartOf(), await cartOf(undefined, { email: "guest@example.com" }), await cartOf(shopper.token)]) {
          const moved = await api.post(`/store/carts/${cart}/customer`, {}, as(shopper.token))
          expect(moved.status).toBe(200)
          expect((await owner(cart)).customer_id).toBe(shopper.id)
          expect((await api.get(`/store/carts/${cart}`, as(shopper.token))).status).toBe(200)
        }
      })
    })
  },
})
