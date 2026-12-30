import { GET, POST } from "../route"
import { saveCartTipWorkflow } from "../../../../../workflows/save-cart-tip"

jest.mock("../../../../../workflows/save-cart-tip", () => ({ saveCartTipWorkflow: jest.fn() }))

it("returns the settings and records the saved values in the activity row; refuses invalid input", async () => {
  const saved = { enabled: false, max_price_cents: 1500, excluded_product_handles: ["a"], excluded_category_handles: [] }
  const run = jest.fn().mockResolvedValue({ result: saved })
  jest.mocked(saveCartTipWorkflow).mockReturnValue({ run } as never)
  const scope = { resolve: () => ({ getCartTip: async () => saved }) }
  const res = { locals: {}, json: jest.fn() }
  await GET({ scope } as never, res as never)
  expect(res.json).toHaveBeenCalledWith({ ...saved, allowed_category_handles: ["accessories", "apparel", "merch", "pants", "shirts", "sweatshirts"] })
  await expect(POST({ scope, body: { ...saved, max_price_cents: 5 } } as never, res as never)).rejects.toThrow()
  expect(run).not.toHaveBeenCalled()
  await POST({ scope, body: saved } as never, res as never)
  expect(run).toHaveBeenCalledWith({ input: saved })
  expect(res.locals).toMatchObject({ staffAudit: { summary: expect.stringContaining("Cart tip off, highest price $15.00, 1 products") } })
})
