import type { MedusaRequest, MedusaResponse, MedusaNextFunction } from "@medusajs/framework/http"

/**
 * The SDK retains only message and status on a failed request. Carry an explicit
 * refusal code through that conversion using the calling server's single-use
 * marker. An unrelated exception with similar text cannot grant itself trust.
 * Ordinary HTTP consumers get the original JSON including the code.
 */
export function shopperResponse(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const marker = req.headers["x-rf-refusal"]
  if (typeof marker === "string" && /^[a-f0-9-]{36}$/.test(marker)) {
    const json = res.json.bind(res)
    res.json = (body: { code?: string; message?: string }) => {
      if (res.statusCode >= 400 && res.statusCode < 500 && body?.code === "shopper_refusal" && typeof body.message === "string") {
        return json({ ...body, message: marker + body.message })
      }
      return json(body)
    }
  }
  next()
}
