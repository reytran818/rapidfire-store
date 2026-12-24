import { GET } from "../route"
import { alsoBought } from "../../../../../../lib/recommendations/service"
import { matchRoute } from "../../../../../../lib/staff/route-policy"
import { roleCan } from "../../../../../../lib/staff/roles"

jest.mock("../../../../../../lib/recommendations/service", () => ({ alsoBought: jest.fn(async () => ({ product_id: "prod_example", items: [] })) }))
it("uses the live-stock rail under the desk read permission without a store key", async () => {
  const scope = {} as never
  const json = jest.fn()
  const setHeader = jest.fn()
  await GET({ scope, query: { product_id: "prod_example", limit: "1" } } as never, { json, setHeader } as never)
  expect(alsoBought).toHaveBeenCalledWith(scope, "prod_example", 1)
  expect(json).toHaveBeenCalledWith({ product_id: "prod_example", items: [] })
  expect(setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store")
  const permission = matchRoute("GET", "/admin/staff/recommendations/also-bought").permission!
  expect(permission).toBe("catalog.view")
  expect(roleCan("desk", permission)).toBe(true)
})
it("rejects an absent product id without reading the rail", async () => {
  jest.clearAllMocks()
  await expect(GET({ query: {} } as never, {} as never)).rejects.toThrow("product_id")
  expect(alsoBought).not.toHaveBeenCalled()
})
