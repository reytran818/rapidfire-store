import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { deliveryService } from "../../../../lib/delivery/guard"
import { deliverySettingsSchema } from "../../../../lib/delivery/windows"
import { actorOf, parseOrThrow } from "../../../../lib/staff/http"
import { saveDeliverySettingsWorkflow } from "../../../../workflows/delivery/mutate"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) {
  res.json({
    settings: await deliveryService(req.scope).settings(),
    timezone: "America/Los_Angeles",
  })
}
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) {
  const data = parseOrThrow(deliverySettingsSchema, req.body)
  const { result } = await saveDeliverySettingsWorkflow(req.scope).run({
    input: { data, actor: actorOf(req) },
  })
  res.json({ settings: result })
}
