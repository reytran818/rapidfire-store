import type { AuthenticatedMedusaRequest, MedusaNextFunction, MedusaResponse } from "@medusajs/framework/http"

// A cart id and an email are bearer inputs, never proof of account ownership.
// Guard serialization on every cart endpoint, including older incorrectly bound carts.
export function publicCartResponse(req: AuthenticatedMedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body) => {
    const actor = req.auth_context?.actor_type === "customer" ? req.auth_context.actor_id : undefined
    const project = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        const items = value.map(project)
        return items.some((item, index) => item !== value[index]) ? items : value
      }
      if (!value || typeof value !== "object" || value instanceof Date) return value
      const entries = Object.entries(value).map(([key, item]) => [
        key, key === "customer" && (!actor || !item || (item as { id?: string }).id !== actor) ? null : project(item),
      ])
      return entries.some(([key, item]) => item !== (value as Record<string, unknown>)[key as string]) ? Object.fromEntries(entries) : value
    }
    return json(project(body))
  }
  next()
}
