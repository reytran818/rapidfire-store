import { GET, POST } from "../route"
import { saveSizeComparisonWorkflow } from "../../../../../workflows/save-size-comparison"

jest.mock("../../../../../workflows/save-size-comparison", () => ({ saveSizeComparisonWorkflow: jest.fn() }))

it("returns the display defaults and records the actual saved preference in the existing activity row", async () => {
  const saved = { enabled: false, minimum_cents: 125 }
  const run = jest.fn().mockResolvedValue({ result: saved })
  jest.mocked(saveSizeComparisonWorkflow).mockReturnValue({ run } as never)
  const scope = { resolve: () => ({ getSizeComparison: async () => ({ enabled: true, minimum_cents: 100 }) }) }
  const res = { locals: {}, json: jest.fn() }
  await GET({ scope } as never, res as never)
  expect(res.json).toHaveBeenCalledWith({ enabled: true, minimum_cents: 100 })
  await expect(POST({ scope, body: { ...saved, minimum_cents: 0 } } as never, res as never)).rejects.toThrow()
  expect(run).not.toHaveBeenCalled()
  await POST({ scope, body: saved } as never, res as never)
  expect(run).toHaveBeenCalledWith({ input: saved })
  expect(res.locals).toMatchObject({ staffAudit: { summary: "Compare sizes off, minimum saving $1.25" } })
  expect(res.json).toHaveBeenLastCalledWith(saved)
})
