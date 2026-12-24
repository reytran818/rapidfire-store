import type { MedusaStoreRequest, MedusaResponse } from "@medusajs/framework/http"
import { GET as coreGet } from "@medusajs/medusa/api/store/products/[id]/route"
import { respondWithWholeLineStock } from "../availability"

export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  return respondWithWholeLineStock(req, res, coreGet)
}
