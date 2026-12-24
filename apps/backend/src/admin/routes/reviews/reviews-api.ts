// Admin-side client for /admin/reviews and /admin/testimonials (plain fetch, session cookie auth).
// Types mirror src/lib/reviews (the admin bundle does not import backend code).

export type Violation = { rule: string; severity: "block" | "flag"; match: string; message: string }
export type Screening = { flagged: boolean; blocked: boolean; violations: Violation[] } | null

export type ReviewRow = {
  id: string
  product_id: string
  product_title: string | null
  product_handle: string | null
  customer_id: string
  order_id: string
  rating: number
  title: string | null
  body: string
  original_title: string | null
  original_body: string | null
  display_name: string
  status: "pending" | "approved" | "rejected"
  screening: Screening
  staff_note: string | null
  moderated_by: string | null
  moderated_at: string | null
  report_count: number
  created_at: string
}

export type ReviewList = {
  counts: Record<"pending" | "approved" | "rejected", number>
  count: number
  limit: number
  offset: number
  reviews: ReviewRow[]
}

export type Testimonial = {
  id: string
  quote: string
  author_name: string
  source_review_id: string | null
  consent_confirmed: boolean
  published: boolean
  sort_order: number
  screening?: Screening
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
  })
  const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null
  if (!response.ok) {
    throw new Error(body?.message ?? `Request failed (${response.status})`)
  }
  return body as T
}

const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) })

export const listReviews = (status: string, q: string, offset: number, limit: number) => {
  const qs = new URLSearchParams({ status, limit: String(limit), offset: String(offset) })
  if (q) qs.set("q", q)
  return request<ReviewList>(`/admin/reviews?${qs}`)
}
export const moderateReview = (id: string, body: Record<string, unknown>) =>
  request<{ review: { id: string; status: string } }>(`/admin/reviews/${id}`, json("POST", body))

export const listTestimonials = () => request<{ testimonials: Testimonial[] }>("/admin/testimonials")
export const createTestimonial = (body: Record<string, unknown>) => request("/admin/testimonials", json("POST", body))
export const updateTestimonial = (id: string, body: Record<string, unknown>) => request(`/admin/testimonials/${id}`, json("POST", body))
export const deleteTestimonial = (id: string) => request(`/admin/testimonials/${id}`, { method: "DELETE" })
export const screenTestimonialText = (quote: string, author_name: string) =>
  request<{ screening: NonNullable<Screening> }>("/admin/testimonials/screen", json("POST", { quote, author_name }))
