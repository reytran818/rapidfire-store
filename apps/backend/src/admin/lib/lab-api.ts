import type {
  ApplyResponse,
  ImportRecord,
  LabFieldName,
  LabProduct,
  ListResponse,
  MissingFilter,
  PreviewResponse,
  RollbackResponse,
  Issue,
  FieldChange,
} from "./lab-types"

// Plain fetch against the same origin as the admin (session cookie auth), so
// no extra SDK dependency is needed.

export class LabApiError extends Error {
  status: number
  issues: Issue[]
  warnings: Issue[]
  constructor(message: string, status: number, issues: Issue[] = [], warnings: Issue[] = []) {
    super(message)
    this.name = "LabApiError"
    this.status = status
    this.issues = issues
    this.warnings = warnings
  }
}

const BASE = "/admin/lab-data"

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${BASE}${path}`, {
      credentials: "include",
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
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
    if (response.status === 413) {
      message =
        "The file is too large to upload in one go. Split it into smaller files (a few hundred rows each) and try again."
    } else if (response.status === 401) {
      message = "Your session has expired. Sign in again."
    }
    throw new LabApiError(message, response.status, body.errors ?? [], body.warnings ?? [])
  }
  return (await response.json()) as T
}

export type ListParams = {
  q?: string
  category?: string
  missing?: MissingFilter
  offset: number
  limit: number
}

export function listProducts(params: ListParams): Promise<ListResponse> {
  const search = new URLSearchParams()
  if (params.q) search.set("q", params.q)
  if (params.category) search.set("category", params.category)
  if (params.missing) search.set("missing", params.missing)
  search.set("offset", String(params.offset))
  search.set("limit", String(params.limit))
  return request(`/products?${search.toString()}`)
}

export function getProduct(productId: string): Promise<{ product: LabProduct }> {
  return request(`/products/${productId}`)
}

export type SaveResult = {
  product: LabProduct
  changes: FieldChange[]
  warnings: Issue[]
}

export function saveProduct(
  productId: string,
  values: Partial<Record<LabFieldName, string | number | string[] | null>> & { effects_source?: "staff" | "ai_suggested"; effects_generation_id?: string }
): Promise<SaveResult> {
  return request(`/products/${productId}`, {
    method: "PATCH",
    body: JSON.stringify(values),
  })
}

export function getVocabulary(): Promise<{
  effects: string[]
  terpenes: string[]
  strain_types: string[]
}> {
  return request("/vocabulary")
}

export function previewImport(body: {
  file_name: string
  content: string
  encoding: "plain" | "base64" | "gzip+base64"
}): Promise<PreviewResponse> {
  return request("/import/preview", { method: "POST", body: JSON.stringify(body) })
}

export function applyImport(body: { import_id: string; rows: number[] }): Promise<ApplyResponse> {
  return request("/import/apply", { method: "POST", body: JSON.stringify(body) })
}

export function listImports(): Promise<{ imports: ImportRecord[]; count: number }> {
  return request("/import?limit=20")
}

export function rollbackImport(id: string): Promise<RollbackResponse> {
  return request(`/import/${id}/rollback`, { method: "POST" })
}

export async function downloadTemplate(prefill: boolean): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${BASE}/template.csv?prefill=${prefill}`, { credentials: "include" })
  } catch {
    throw new LabApiError("Could not reach the server.", 0)
  }
  if (!response.ok) {
    throw new LabApiError(`Download failed (${response.status})`, response.status)
  }
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = prefill ? "lab-data-current.csv" : "lab-data-template.csv"
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
