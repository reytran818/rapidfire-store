// Client for the AI listing assistant: /admin/listing-assistant/*.
// Photos go to Medusa's File module first (POST /admin/uploads), then the
// assistant prepares them (re-encoded, metadata stripped) and reads them by
// id. Same-origin fetch with the admin session cookie.

export class ListingApiError extends Error {
  status: number
  violations: Violation[]
  duplicates: Duplicate[]
  constructor(message: string, status: number, violations: Violation[] = [], duplicates: Duplicate[] = []) {
    super(message)
    this.name = "ListingApiError"
    this.status = status
    this.violations = violations
    this.duplicates = duplicates
  }
}

export type Budget = { limit_usd: number; spent_usd: number; reserved_usd: number; remaining_usd: number; month: string }

export type ListingStatus = {
  enabled: boolean
  message: string | null
  model: string | null
  budget: Budget
  limits: {
    per_hour: number
    concurrent: number
    max_photo_bytes: number
    max_photos_per_product: number
    max_photos_per_batch: number
  }
}

export type Signature = { dhash: string; colour: number[] }

export type PreparedPhoto =
  | {
      ok: true
      photo_id: string
      url: string | null
      file_name: string
      width: number
      height: number
      bytes: number
      sha256: string
      signature: Signature
    }
  | { ok: false; file_id: string; file_name: string; code: string; message: string }

export type GoodPhoto = Extract<PreparedPhoto, { ok: true }>

export type PhotoGroup = { key: string; photo_ids: string[]; label: string; reasons: string[] }

export type Severity = "block" | "flag"
export type Violation = { rule: string; severity: Severity; match: string; message: string; field?: string }

export type Duplicate = {
  product_id: string
  title: string
  handle: string
  status: string
  thumbnail: string | null
  score: number
  reason: string
  message: string
}

export type Fact = { key: string; label: string; value: string; image: number | null; confidence: number }

export type SizeOption = { denomination: number; title: string; label: string; seen: boolean; selected: boolean }

export type Suggestion<T> = { value: T; confidence: number; reason: string }

export type Proposal = {
  title: string
  handle: string
  base_handle: string
  category: Suggestion<{ id: string; handle: string; name: string }> | null
  subcategory: Suggestion<string> | null
  tier: Suggestion<string> | null
  brand: { slug: string; name: string; is_new: boolean; as_printed: string; confidence: number } | null
  strain_type: { value: "indica" | "sativa" | "hybrid" | "cbd"; confidence: number; as_printed: string } | null
  sizes: {
    unit: "oz" | "g" | "unit"
    inventory_mode: "shared" | "by_denomination"
    net_weight: number | null
    net_weight_unit: "g" | "fl oz" | null
    pack_size: number | null
    options: SizeOption[]
    notes: string[]
  }
  format_label: string
}

export type CleanedCopy = {
  text: string
  removed: Array<{ sentence: string; violations: Violation[] }>
  violations: Violation[]
  fallback_used: boolean
}

export type AltText = { image: number; text: string; violations: Violation[]; fallback_used: boolean }

export type Attribute = {
  field: "brand" | "strain_type" | "subcategory" | "tier" | "net_weight" | "pack_size"
  label: string
  current: string | number | null
  proposed: string | number
  unit?: string | null
  display: string
  confidence: number
  selected: boolean
  note: string | null
}

export type LabSuggestion = {
  field: string | null
  label: string
  value: number | null
  as_printed: string
  unit: string
  basis: string
  image: number | null
  confidence: number
  source: "package_label"
  verified: false
  note: string
}

export type PhotoWarning = { code: string; severity: "warning" | "info"; message: string; image: number | null }

export type VocabCategory = {
  id: string
  handle: string
  name: string
  subcategories: Array<{ slug: string; name: string }>
  tiers: Array<{ slug: string; name: string }>
}

export type Review = {
  facts: Fact[]
  proposal: Proposal
  description: CleanedCopy
  subtitle: CleanedCopy
  alt_texts: AltText[]
  attributes: Attribute[]
  lab_suggestions: LabSuggestion[]
  warnings: PhotoWarning[]
  notes: string
  // The proposed (or current) title's own compliance check.
  title_violations: Violation[]
  is_product_packaging: boolean
  duplicates: Duplicate[]
  existing: {
    id: string
    title: string
    handle: string
    status: string
    description: string | null
    subtitle: string | null
    description_source: string | null
    image_count: number
    brand: { slug: string; name: string } | null
    strain_type: string | null
  } | null
  catalog: { categories: VocabCategory[]; brands: Array<{ slug: string; name: string }> }
}

export type Generation = {
  id: string
  label: string | null
  kind: "draft" | "group" | "group_run" | "feelings"
  status: "running" | "succeeded" | "failed" | "applied" | "discarded"
  created_at: string | null
  created_by_email: string | null
  product_id: string | null
  batch_id: string | null
  images: Array<{ index: number; file_id: string; url: string | null; file_name: string; sha256_sent: string | null }>
  model: string
  served_model: string | null
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cost_usd: number; price_table_date: string | null }
  error: { code: string | null; message: string; refusal_category: string | null } | null
  applied: { at: string | null; by_email: string | null; product_id: string | null; action: string | null } | null
  warnings_reviewed_at: string | null
}

export type GenerateResult =
  | { ok: true; generation: Generation; review: Review | null }
  | { ok: false; message: string; generation: Generation | null }

export type ChecklistItem = { key: string; label: string; done: boolean; detail: string; link?: { label: string; href: string } }

export type ProductState = {
  product_status: string | null
  generation: Generation | null
  warnings: PhotoWarning[]
  checklist: ChecklistItem[] | null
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
    throw new ListingApiError("Could not reach the server. Check your connection and try again.", 0)
  }
  if (!response.ok) {
    let body: { message?: string; violations?: Violation[]; duplicates?: Duplicate[] } = {}
    try {
      body = await response.json()
    } catch {
      // not JSON
    }
    let message = body.message || `Request failed (${response.status})`
    if (response.status === 401) message = "Your session has expired. Sign in again."
    if (response.status === 413) message = "The photo is too large to upload."
    throw new ListingApiError(message, response.status, body.violations ?? [], body.duplicates ?? [])
  }
  return (await response.json()) as T
}

const BASE = "/admin/listing-assistant"

export function getListingStatus(): Promise<ListingStatus> {
  return call(`${BASE}/status`)
}

// Two photos per upload request: at 10 MB each that keeps every request well
// inside the proxy's limits.
export const UPLOAD_CHUNK = 2

/** Uploads files to Medusa's File module, two at a time. */
export async function uploadFiles(files: File[]): Promise<Array<{ id: string; url: string; name: string }>> {
  const out: Array<{ id: string; url: string; name: string }> = []
  for (let i = 0; i < files.length; i += UPLOAD_CHUNK) {
    const chunk = files.slice(i, i + UPLOAD_CHUNK)
    const form = new FormData()
    chunk.forEach((f) => form.append("files", f))
    const result = await call<{ files: Array<{ id: string; url: string }> }>("/admin/uploads", { method: "POST", headers: { "x-keep-original": "1" }, body: form })
    result.files.forEach((f, j) => out.push({ ...f, name: chunk[j]?.name ?? f.id }))
  }
  return out
}

export function preparePhotos(files: Array<{ file_id: string; file_name: string }>): Promise<{ photos: PreparedPhoto[] }> {
  return call(`${BASE}/photos`, { method: "POST", body: JSON.stringify({ files }) })
}

export function newIdempotencyKey(prefix: string): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${prefix}_${random}`
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const RETRYABLE = [502, 503, 504, 524]

// Starting a background run. Network trouble (a dropped connection, a proxy
// error) is retried with the SAME idempotency key, so the server returns the
// run it already started instead of paying for a second one.
async function startRun<T>(path: string, body: unknown): Promise<T> {
  let lastError: ListingApiError | null = null
  for (let attempt = 0; attempt < 4; attempt++) {
    let response: Response | null = null
    try {
      response = await fetch(path, {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    } catch {
      lastError = new ListingApiError("Could not reach the server. Check your connection and try again.", 0)
    }
    if (response && !RETRYABLE.includes(response.status)) {
      const json = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new ListingApiError(json.message || `Request failed (${response.status})`, response.status)
      }
      return json as T
    }
    if (response) lastError = new ListingApiError(`The server did not answer (${response.status}).`, response.status)
    await wait(1500 * (attempt + 1))
  }
  throw lastError ?? new ListingApiError("Could not reach the server.", 0)
}

// Polls until `done` says the run finished. Brief network trouble is retried.
async function pollUntil<T>(load: () => Promise<T>, done: (value: T) => boolean, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  let failures = 0
  while (Date.now() < deadline) {
    await wait(2500)
    try {
      const value = await load()
      failures = 0
      if (done(value)) return value
    } catch (error) {
      if (error instanceof ListingApiError && error.status !== 0 && !RETRYABLE.includes(error.status)) throw error
      if (++failures >= 8) throw error
    }
  }
  return null
}

export type GroupRun = {
  id: string
  status: "running" | "succeeded" | "failed" | "applied" | "discarded"
  groups: PhotoGroup[]
  used_ai: boolean
  message: string | null
  error: { code: string | null; message: string } | null
}

/** Sorting runs in the background on the server: start it, then poll. */
export async function groupPhotos(body: {
  photos: Array<{ file_id: string; file_name: string }>
  batch_id: string
  use_ai: boolean
}): Promise<{ groups: PhotoGroup[]; used_ai: boolean; message: string | null }> {
  const started = await startRun<{ run: GroupRun }>(`${BASE}/groups`, { ...body, idempotency_key: newIdempotencyKey("group") })
  const run =
    started.run.status !== "running"
      ? started.run
      : (await pollUntil(() => call<{ run: GroupRun }>(`${BASE}/groups/${started.run.id}`), (r) => r.run.status !== "running", 30 * 60 * 1000))?.run
  if (!run) {
    throw new ListingApiError("Sorting the photos is taking too long. Try again later.", 0)
  }
  if (run.status !== "succeeded") {
    throw new ListingApiError(run.error?.message ?? "The photos could not be sorted.", 0)
  }
  return { groups: run.groups, used_ai: run.used_ai, message: run.message }
}

/**
 * Generation runs in the background on the server: start it, then poll the
 * generation until it is no longer "running". A failed reading is returned,
 * not thrown.
 */
export async function generateListing(body: {
  photos: Array<{ file_id: string; file_name: string }>
  product_id?: string
  batch_id?: string
}): Promise<GenerateResult> {
  const started = await startRun<{ generation: Generation }>(`${BASE}/generations`, {
    ...body,
    idempotency_key: newIdempotencyKey("listing"),
  })
  const result = await pollUntil(
    () => getGeneration(started.generation.id, body.product_id),
    (r) => r.generation.status !== "running",
    25 * 60 * 1000
  )
  if (!result) {
    return { ok: false, message: "The draft is taking too long. Look for it under Unsaved drafts later.", generation: started.generation }
  }
  if (result.generation.status === "failed") {
    return { ok: false, message: result.generation.error?.message ?? "The photos could not be read.", generation: result.generation }
  }
  return { ok: true, generation: result.generation, review: result.review }
}

export function listGenerations(params: {
  kind?: "draft" | "group"
  status?: Generation["status"]
  new_products?: boolean
  limit?: number
}): Promise<{ generations: Generation[]; count: number }> {
  const q = new URLSearchParams()
  if (params.kind) q.set("kind", params.kind)
  if (params.status) q.set("status", params.status)
  if (params.new_products) q.set("new_products", "true")
  q.set("limit", String(params.limit ?? 10))
  return call(`${BASE}/generations?${q.toString()}`)
}

export function getGeneration(id: string, productId?: string): Promise<{ generation: Generation; review: Review | null }> {
  const q = productId ? `?product_id=${encodeURIComponent(productId)}` : ""
  return call(`${BASE}/generations/${id}${q}`)
}

export type CreateDraftBody = {
  title: string
  handle: string
  description: string
  subtitle: string
  category_id: string | null
  brand_slug: string | null
  strain_type: "indica" | "sativa" | "hybrid" | "cbd" | null
  subcategory: string | null
  effects?: string[]
  effects_source?: "staff" | "ai_suggested"
  effects_generation_id?: string
  tier: string | null
  sizes: {
    unit: "oz" | "g" | "unit"
    inventory_mode: "shared" | "by_denomination"
    denominations: number[]
    net_weight: number | null
    net_weight_unit: "g" | "fl oz" | null
    pack_size: number | null
  }
  images: Array<{ file_id: string; alt_text: string | null }>
  acknowledge_flags: boolean
  acknowledge_duplicates: boolean
}

export function createDraft(id: string, body: CreateDraftBody): Promise<{ product_id: string; status: "draft" }> {
  return call(`${BASE}/generations/${id}/create`, { method: "POST", body: JSON.stringify(body) })
}

export type ApplyBody = {
  product_id: string
  description: string | null
  subtitle: string | null
  overwrite_human_copy: boolean
  attributes: Partial<{
    brand: string
    strain_type: "indica" | "sativa" | "hybrid" | "cbd"
    subcategory: string
    tier: string
    net_weight: { value: number; unit: "g" | "fl oz" }
    pack_size: number
  }>
  add_images: Array<{ file_id: string; alt_text: string | null }>
  acknowledge_flags: boolean
}

export function applyToProduct(
  id: string,
  body: ApplyBody
): Promise<{ product_id: string; changes: Array<{ field: string }>; skipped: Array<{ field: string; reason: string }> }> {
  return call(`${BASE}/generations/${id}/apply`, { method: "POST", body: JSON.stringify(body) })
}

export function discardGeneration(id: string): Promise<{ id: string }> {
  return call(`${BASE}/generations/${id}/discard`, { method: "POST" })
}

export function markWarningsReviewed(id: string): Promise<{ id: string }> {
  return call(`${BASE}/generations/${id}/warnings-reviewed`, { method: "POST" })
}

export function checkDuplicates(body: { title: string; handle: string; brand_slug: string | null }): Promise<{ duplicates: Duplicate[] }> {
  return call(`${BASE}/duplicates`, { method: "POST", body: JSON.stringify(body) })
}

export function getProductState(productId: string): Promise<ProductState> {
  return call(`${BASE}/products/${productId}`)
}

// ---------------------------------------------------------------------------
// Local photo checks and HEIC handling
// ---------------------------------------------------------------------------

export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif"

export function isHeic(file: File): boolean {
  return /^image\/hei[cf]$/i.test(file.type) || /\.hei[cf]$/i.test(file.name)
}

export function checkLocalPhoto(file: File, maxBytes: number): string | null {
  const ok = /^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)
  if (!ok) return `${file.name}: use a JPEG, PNG, WEBP or HEIC photo.`
  if (file.size > maxBytes) return `${file.name} is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`
  return null
}

/**
 * Browsers that can decode HEIC (Safari) convert it to JPEG here, so the
 * server never has to. Elsewhere the file is sent as is and the server tries.
 */
export async function normaliseHeic(file: File): Promise<File> {
  if (!isHeic(file) || typeof createImageBitmap !== "function") return file
  try {
    const bitmap = await createImageBitmap(file)
    const canvas = document.createElement("canvas")
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9))
    if (!blob) return file
    return new File([blob], file.name.replace(/\.hei[cf]$/i, ".jpg"), { type: "image/jpeg" })
  } catch {
    return file
  }
}

/**
 * Upload + prepare, two photos at a time: each pair is prepared (and its
 * originals, with their GPS data, deleted) right after it is uploaded.
 * Returns the usable photos and per-file problems.
 */
export async function uploadAndPrepare(files: File[]): Promise<{ photos: GoodPhoto[]; problems: string[] }> {
  const ready = await Promise.all(files.map(normaliseHeic))
  const good: GoodPhoto[] = []
  const problems: string[] = []
  for (let i = 0; i < ready.length; i += UPLOAD_CHUNK) {
    const uploaded = await uploadFiles(ready.slice(i, i + UPLOAD_CHUNK))
    const { photos } = await preparePhotos(uploaded.map((u) => ({ file_id: u.id, file_name: u.name })))
    for (const p of photos) {
      if (p.ok) good.push(p)
      else problems.push(p.message)
    }
  }
  return { photos: good, problems }
}

export function newBatchId(): string {
  return `batch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}
