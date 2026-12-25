import { AsyncLocalStorage } from "node:async_hooks"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { LOCK_LEASE_SECONDS, withDataWriteLock } from "../../data-requests/writer-guard"
import { loadProducts, PRODUCT_FIELDS, toProductRecord, type LoadedProduct } from "../../../workflows/lab-data/load-products"
import { feelingsInput } from "./normalise"
import { FeelingsInputSchema } from "./schema"
import { normaliseStrainType } from "../../lab-data/vocab"
import { findWarehouse } from "../../store-bootstrap"

type Row = Record<string, any>
type Scope = { resolve: (key: string) => any }
const guarded = Symbol("feelings-write-guard")
const draftTarget = new AsyncLocalStorage<{ product_id: string; generation_id: string; active: boolean }>()
const context = new AsyncLocalStorage<{ active: boolean; pending: Set<Promise<unknown>> }>()
const CLEAR_FEELINGS = { effects: [] as string[], effects_source: "staff", effects_model: null, effects_suggested_at: null }
const STRAIN_FACTS = ["strain_type", "brands", "lineage", "subcategory"]

// One catalog-wide lock also covers category renames and selector/bulk writers.
// AsyncLocalStorage marks reentrancy only; the provider owns the shared lock.
// Always acquire the existing data boundary first, since profile links use it too.
export async function withFeelingsWriteLock<T>(scope: Scope, job: () => Promise<T>): Promise<T> {
  return withDataWriteLock(scope, async () => {
    const inherited = context.getStore()
    if (inherited?.active) {
      const work = Promise.resolve().then(job)
      inherited.pending.add(work)
      work.then(() => inherited.pending.delete(work), () => inherited.pending.delete(work))
      return work
    }
    return scope.resolve(Modules.LOCKING).execute(["lab-data:grounding"], async () => {
      const state = { active: true, pending: new Set<Promise<unknown>>() }
      return context.run(state, async () => {
        try { return await job() }
        finally {
          while (state.pending.size) await Promise.allSettled([...state.pending])
          state.active = false
        }
      })
    }, { timeout: 10, expire: LOCK_LEASE_SECONDS })
  })
}

// A new-product suggestion is bound to its reviewed draft until that draft is
// marked applied. Scope that exception to the exact product being created.
export async function withReviewedDraftFeelings<T>(scope: Scope, target: { product_id: string; generation_id: string }, job: () => Promise<T>): Promise<T> {
  const state = { ...target, active: true }
  try { return await withFeelingsWriteLock(scope, () => draftTarget.run(state, job)) }
  finally { state.active = false }
}

async function catalogProducts(scope: Scope): Promise<LoadedProduct[]> {
  const result: LoadedProduct[] = []
  const warehouseId = (await findWarehouse(scope as MedusaContainer))?.id ?? null
  for (let skip = 0; ; skip += 1000) {
    const { data } = await scope.resolve(ContainerRegistrationKeys.QUERY).graph({
      entity: "product", fields: PRODUCT_FIELDS, filters: {}, pagination: { skip, take: 1000 },
    })
    result.push(...data.map((row: Row) => toProductRecord(row as Parameters<typeof toProductRecord>[0], warehouseId)))
    if (data.length < 1000) return result
  }
}

function canonicalFacts(input: Parameters<typeof feelingsInput>[0]) {
  const normalized = feelingsInput(input)
  for (const field of ["brand", "category", "lineage", "subcategory"] as const) normalized[field] = normalized[field]?.trim() || null
  return normalized
}

function facts(product: LoadedProduct, profile = product.profile) {
  return {
    title: product.title,
    strain_type: normaliseStrainType(String(profile?.strain_type ?? "")),
    brand: Array.isArray(profile?.brands) ? profile.brands.join(", ") : null,
    category: product.categories[0] ?? null,
    lineage: typeof profile?.lineage === "string" ? profile.lineage : null,
    subcategory: typeof profile?.subcategory === "string" ? profile.subcategory : null,
  }
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

// Restoring old snapshots is a writer too. Never revive AI provenance against
// different facts, including when compensation or rollback supplies effects.
async function matchesAudit(scope: Scope, product: LoadedProduct, profile: Row): Promise<boolean> {
  const current = FeelingsInputSchema.safeParse(facts(product, profile))
  const suggestedAt = new Date(profile.effects_suggested_at)
  if (!current.success || !Number.isFinite(suggestedAt.getTime())) return false
  const rows: Row[] = await scope.resolve("listingAssistant").listListingGenerations(
    { kind: "feelings", status: "succeeded", created_at: { $gte: suggestedAt, $lt: new Date(suggestedAt.getTime() + 1) } }, { take: null }
  )
  for (const row of rows) {
    const stored = FeelingsInputSchema.safeParse(row.compliance?.inputs)
    if (!stored.success || !equal(canonicalFacts(stored.data), canonicalFacts(current.data)) ||
      !equal(row.output?.terms, profile.effects) || (row.served_model ?? row.model) !== profile.effects_model ||
      new Date(row.created_at).getTime() !== new Date(profile.effects_suggested_at).getTime()) continue
    if (row.product_id === product.id && !row.batch_id) return true
    if (row.batch_id && !row.product_id) {
      const [draft] = await scope.resolve("listingAssistant").listListingGenerations({ id: row.batch_id }, { take: 1 })
      if (draft?.kind !== "draft") continue
      if (draft.applied_product_id === product.id) return true
      const target = draftTarget.getStore()
      if (target?.active && target.product_id === product.id && target.generation_id === row.batch_id && draft.status === "succeeded" && !draft.applied_product_id) return true
    }
  }
  return false
}

type Mutation = { ids: string[]; patch: Row; removal: boolean }
async function mutations(service: Row, entity: string, verb: string, args: any[]): Promise<Mutation[]> {
  const selectorUpdate = verb === "update" && entity !== "StrainProfiles"
  const removal = ["delete", "softDelete", "restore"].includes(verb)
  const inputs = selectorUpdate ? [args[0]] : Array.isArray(args[0]) ? args[0] : [args[0]]
  const result: Mutation[] = []
  for (const input of inputs) {
    if (!input) continue
    const embedded = input.selector && typeof input.selector === "object"
    const selector = embedded ? input.selector : input
    const patch = selectorUpdate ? args[1] ?? {} : removal ? {} : embedded ? input.data : input
    const id = typeof selector === "string" ? selector : selector.id
    const isSelector = (selectorUpdate && typeof input !== "string") || embedded
    const rows: Row[] = isSelector
      ? await service[`list${entity}`](selector, { take: null, withDeleted: true })
      : typeof id === "string" ? [{ id }] : removal ? await service[`list${entity}`](selector, { take: null, withDeleted: true }) : []
    const ids = rows.map((row) => row.id)
    // Persist exactly the targets checked here. A writer of unrelated fields
    // can change a predicate such as updated_at without changing grounding.
    if (selectorUpdate && typeof input !== "string") args[0] = { id: ids }
    else if (embedded) input.selector = { id: ids }
    result.push({ ids, patch, removal })
  }
  return result
}

async function prepareWrite(scope: Scope, service: Row, entity: string, verb: string, args: any[]) {
  const edits = await mutations(service, entity, verb, args)
  if (entity === "StrainProfiles") {
    const seen = new Set<string>()
    for (const edit of edits) for (const id of edit.ids) {
      if (seen.has(id)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Duplicate strain profile targets cannot be written together")
      seen.add(id)
    }
    for (const edit of edits) {
      if (edit.patch.effects_source === "staff" || "effects" in edit.patch && edit.patch.effects_source !== "ai_suggested") {
        Object.assign(edit.patch, { effects_source: "staff", effects_model: null, effects_suggested_at: null })
      }
    }
  }
  if (!edits.some((edit) => edit.ids.length)) return
  const products = await catalogProducts(scope)
  const clear = new Set<string>()
  for (const edit of edits) {
    for (const product of products) {
      const profile = product.profile
      if (!profile || !product.profile_id) continue
      let changed = false
      if (entity === "StrainProfiles" && edit.ids.includes(product.profile_id)) {
        const next = { ...profile, ...edit.patch }
        changed = edit.removal || STRAIN_FACTS.some((key) => key in edit.patch && !equal(profile[key], edit.patch[key]))
        if (edit.patch.effects_source === "ai_suggested") {
          if (!await matchesAudit(scope, product, next)) {
            // Clone payloads in the wrapper before editing. A rejected restore
            // must clear supplied stale terms as well as the saved provenance.
            Object.assign(edit.patch, CLEAR_FEELINGS)
          }
        }
        if (edit.patch.effects_source === "staff" && "effects" in edit.patch) changed = false
      } else if (entity === "Products" && edit.ids.includes(product.id)) {
        changed = edit.removal || "title" in edit.patch && !equal(product.title, edit.patch.title) ||
          "category_ids" in edit.patch && !equal(product.category_ids, edit.patch.category_ids) ||
          "categories" in edit.patch && (!equal(product.category_ids, edit.patch.categories?.map((row: Row) => typeof row === "string" ? row : row.id)) || edit.patch.categories?.some((row: Row) => typeof row === "object" && Object.keys(row).some((key) => key !== "id")))
      } else if (entity === "ProductCategories" && (verb === "restore" || product.category_ids.some((id) => edit.ids.includes(id)))) {
        changed = edit.removal || "name" in edit.patch && product.categories.some((name, index) => edit.ids.includes(product.category_ids[index]) && name !== edit.patch.name)
      }
      if (changed && profile.effects_source === "ai_suggested") clear.add(product.profile_id)
    }
  }
  if (clear.size) await scope.resolve("strain").updateStrainProfiles([...clear].map((id) => ({ id, ...CLEAR_FEELINGS })))
}

function installProfileLinkGuards(scope: Scope) {
  const link = scope.resolve(ContainerRegistrationKeys.LINK)
  for (const method of ["create", "dismiss", "delete"]) {
    const original = link[method]
    if (typeof original !== "function" || original[guarded]) continue
    const wrapped = async function(this: any, ...args: any[]) {
      const entries: Row[] = Array.isArray(args[0]) ? args[0] : [args[0]]
      if (!entries.some((entry) => entry?.strain || entry?.product?.product_id)) return original.apply(this, args)
      return withFeelingsWriteLock(scope, async () => {
        if (method === "create") for (const entry of entries) {
          const productId = entry?.product?.product_id
          const profileId = entry?.strain?.strain_profile_id
          if (!productId || !profileId) continue
          const [product] = await loadProducts(scope as MedusaContainer, [productId])
          const [profile] = await scope.resolve("strain").listStrainProfiles({ id: profileId }, { take: 1 })
          if (profile?.effects_source === "ai_suggested" && (!product || !await matchesAudit(scope, product, profile))) {
            await scope.resolve("strain").updateStrainProfiles({ id: profileId, ...CLEAR_FEELINGS })
          }
        }
        return original.apply(this, args)
      })
    }
    Object.assign(wrapped, { [guarded]: true })
    link[method] = wrapped
  }
}

// Service entry points cover core admin routes, workflows, imports, jobs and
// compensation. Public upserts remain inside this boundary through their
// internal service calls. Install at workflow discovery in server and worker.
export function installFeelingsWriteGuards(scope: Scope) {
  installProfileLinkGuards(scope)
  for (const [module, entity] of [["strain", "StrainProfiles"], [Modules.PRODUCT, "Products"], [Modules.PRODUCT, "ProductCategories"]]) {
    const service = scope.resolve(module)
    for (const verb of ["create", "update", "upsert", "delete", "softDelete", "restore"]) {
      const method = `${verb}${entity}`
      const original = service[method]
      if (typeof original !== "function" || original[guarded]) continue
      const wrapped = async function(this: any, ...args: any[]) {
        if (!context.getStore()?.active && args.slice(1).some((argument) => argument?.transactionManager || argument?.manager?.isInTransaction?.())) {
          throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "An external transaction must hold the shared grounding write boundary through commit")
        }
        return withFeelingsWriteLock(scope, async () => {
          const copy = [...args]
          const clone = (row: any) => row && typeof row === "object" ? { ...row, ...(row.data ? { data: { ...row.data } } : {}) } : row
          copy[0] = Array.isArray(args[0]) ? args[0].map(clone) : clone(args[0])
          if (verb === "update" && entity !== "StrainProfiles" && args[1]) copy[1] = { ...args[1] }
          await prepareWrite(scope, service, entity, verb, copy)
          return original.apply(this, copy)
        })
      }
      Object.assign(wrapped, { [guarded]: true })
      service[method] = wrapped
    }
  }
}
