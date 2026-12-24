export async function deliveryRequest<T>(
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/admin/${path}`, {
    credentials: "include",
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const data = await response.json()
  if (!response.ok)
    throw new Error(data.message ?? "Could not update delivery. Try again.")
  return data
}
export type DeliveryView = {
  start: string
  end: string
  label: string
  day: string
  eta: string | null
  needs_attention?: boolean
}
