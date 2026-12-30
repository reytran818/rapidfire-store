import { LabApiError } from "../../lib/lab-api"
import type { FieldChange, Issue, LabFieldName, LabProduct, LabValue } from "../../lib/lab-types"

// Client for the AI lab-certificate (COA) reader: /admin/lab-data/coa/*.
// The file goes to Medusa's File module first (POST /admin/uploads), then the
// reader is asked to read it by id. Same-origin fetch with the admin session.

export type CoaStatus = {
  enabled: boolean
  message: string | null
  model: string | null
  budget: { limit_usd: number; spent_usd: number; reserved_usd: number; remaining_usd: number; month: string }
  limits: { per_hour: number; concurrent: number; max_pdf_bytes: number; max_image_bytes: number }
}

export type Severity = "critical" | "warning" | "info"
export type CoaWarning = { code: string; severity: Severity; message: string; page?: number | null }

export type PreviewField = {
  field: LabFieldName
  current: LabValue
  proposed: LabValue
  as_printed: string
  source: string
  page: number | null
  confidence: number
  changed: boolean
  selected: boolean
  errors: string[]
  notes: string[]
  // coa_url printed on the certificate: where it goes.
  link: { host: string; known_lab: boolean } | null
}

export type CoaPreview = {
  product_id: string | null
  unit: string | null
  unit_reason: string
  fields: PreviewField[]
  warnings: CoaWarning[]
  has_critical: boolean
}

type Located = { value: string; as_printed: string; page: number | null; confidence: number } | null

export type CoaReading = {
  is_coa: boolean
  sample_name: Located
  batch_id: Located
  lab_name: Located
  lab_license_number: Located
  sample_type: Located
  date_tested: { iso: string | null; as_printed: string; page: number | null } | null
  safety: Record<string, { result: "pass" | "fail" | "not_tested"; as_printed: string; page: number | null } | null>
}

export type CoaExtraction = {
  id: string
  status: "running" | "succeeded" | "failed" | "applied"
  created_at: string | null
  created_by_email: string | null
  product_id: string | null
  file: { id: string; name: string; url: string | null; media_type: string | null; size: number | null }
  model: string
  served_model: string | null
  usage: { input_tokens: number; output_tokens: number; cost_usd: number; price_table_date: string | null }
  error: { code: string | null; message: string; refusal_category: string | null } | null
  applied: { at: string | null; by_email: string | null; product_id: string | null } | null
  extraction?: CoaReading | null
}

export type MatchSuggestion = {
  product_id: string
  title: string
  handle: string
  score: number
  by: "batch_id" | "name"
  reason: string
}

export type ReadResponse = {
  extraction: CoaExtraction
  preview: CoaPreview | null
  suggestions: MatchSuggestion[]
}

export type ApplyResponse = {
  product: LabProduct
  changes: FieldChange[]
  fields: string[]
  warnings: Issue[]
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      credentials: "include",
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    })
  } catch {
    throw new LabApiError("Could not reach the server. Check your connection and try again.", 0)
  }
  if (!response.ok) {
    let body: { message?: string; errors?: Issue[]; warnings?: Issue[] } = {}
    try {
      body = await response.json()
    } catch {
      // not JSON
    }
    let message = body.message || `Request failed (${response.status})`
    if (response.status === 401) {
      message = "Your session has expired. Sign in again."
    } else if (response.status === 413) {
      message = "The file is too large to upload."
    }
    throw new LabApiError(message, response.status, body.errors ?? [], body.warnings ?? [])
  }
  return (await response.json()) as T
}

export function getCoaStatus(): Promise<CoaStatus> {
  return call("/admin/lab-data/coa/status")
}

export async function uploadCoaFile(file: File): Promise<{ id: string; url: string }> {
  const form = new FormData()
  form.append("files", file)
  const result = await call<{ files: Array<{ id: string; url: string }> }>("/admin/uploads", {
    method: "POST",
    // The certificate is evidence: stored exactly as it is (src/lib/upload-photos/routes.ts).
    headers: { "x-keep-original": "1" },
    body: form,
  })
  const uploaded = result.files?.[0]
  if (!uploaded) {
    throw new LabApiError("The upload did not return a file.", 0)
  }
  return uploaded
}

export function newIdempotencyKey(prefix: string): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${prefix}_${random}`
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Network trouble (a dropped connection, a proxy timeout, a 502/503/504) is
// retried with the SAME idempotency key, so the server returns the reading it
// already started instead of paying for a second one.
async function postWithRetry(path: string, body: unknown, attempts = 4): Promise<Response> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(path, {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (![502, 503, 504].includes(response.status)) {
        return response
      }
      lastError = new LabApiError(`The server did not answer (${response.status}).`, response.status)
    } catch (error) {
      lastError = error
    }
    await wait(1500 * (attempt + 1))
  }
  throw lastError instanceof LabApiError
    ? lastError
    : new LabApiError("Could not reach the server. Check your connection and try again.", 0)
}

// Reading runs in the background on the server: start it, then poll the
// reading until it is no longer "running". A failed read (refusal, cut off,
// API error) is returned, not thrown, so the queue can show it.
export async function readCoa(body: {
  file_id: string
  file_name: string
  product_id?: string
}): Promise<ReadResponse | { failed: true; message: string; extraction: CoaExtraction | null }> {
  const response = await postWithRetry("/admin/lab-data/coa/extractions", {
    ...body,
    idempotency_key: newIdempotencyKey("coa"),
  })
  const json = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new LabApiError(json.message || `Request failed (${response.status})`, response.status)
  }
  const id = (json.extraction as CoaExtraction | undefined)?.id
  if (!id) {
    throw new LabApiError("The server did not return the reading.", 0)
  }
  // A read takes up to ~13 minutes in the worst case; poll a little longer.
  const deadline = Date.now() + 20 * 60 * 1000
  let failures = 0
  while (Date.now() < deadline) {
    await wait(2500)
    let result: ReadResponse
    try {
      result = await getCoaPreview(id, body.product_id)
      failures = 0
    } catch (error) {
      if (error instanceof LabApiError && error.status !== 0 && ![502, 503, 504].includes(error.status)) {
        throw error
      }
      if (++failures >= 8) throw error
      continue
    }
    if (result.extraction.status === "running") {
      continue
    }
    if (result.extraction.status === "failed") {
      return {
        failed: true,
        message: result.extraction.error?.message ?? "The certificate could not be read.",
        extraction: result.extraction,
      }
    }
    return result
  }
  return { failed: true, message: "The reading is taking too long. Check the reading history later.", extraction: null }
}

export function getCoaPreview(id: string, productId?: string): Promise<ReadResponse> {
  const query = productId ? `?product_id=${encodeURIComponent(productId)}` : ""
  return call(`/admin/lab-data/coa/extractions/${id}${query}`)
}

export function applyCoa(
  id: string,
  body: {
    product_id: string
    values: Partial<Record<LabFieldName, LabValue>>
    acknowledge_critical?: boolean
  }
): Promise<ApplyResponse> {
  return call(`/admin/lab-data/coa/extractions/${id}/apply`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export const COA_ACCEPT = "application/pdf,image/png,image/jpeg,image/webp,image/gif,.pdf,.png,.jpg,.jpeg,.webp,.gif"

export function checkLocalFile(file: File, status: CoaStatus | undefined): string | null {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name)
  const isImage = /^image\/(png|jpeg|webp|gif)$/.test(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(file.name)
  if (!isPdf && !isImage) {
    return `${file.name}: upload a PDF or an image (PNG, JPEG, WEBP or GIF).`
  }
  const max = isPdf ? (status?.limits.max_pdf_bytes ?? 20 * 1024 * 1024) : (status?.limits.max_image_bytes ?? 5 * 1024 * 1024)
  if (file.size > max) {
    return `${file.name} is larger than ${Math.round(max / (1024 * 1024))} MB.`
  }
  return null
}
