jest.mock("../write-guard", () => ({ installFeelingsWriteGuards: jest.fn() }))
import { container } from "@medusajs/framework"
import { installFeelingsWriteGuards } from "../write-guard"
import "../../../../workflows/hooks/feelings-write-guard"

it("installs the grounding boundary during workflow discovery before HTTP and jobs start", () => {
  expect(installFeelingsWriteGuards).toHaveBeenCalledTimes(1)
  expect(installFeelingsWriteGuards).toHaveBeenCalledWith(container)
})
