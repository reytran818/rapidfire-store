import type { KeyColumn } from "./sheet"
import { emptyLabState, type Issue, type LabMetaState, type LabState } from "./types"

export type ProductRecord = {
  id: string
  handle: string
  title: string
  legacy_id: string | null
  skus: string[]
  categories: string[]
  product_type: string | null
  profile_id: string | null
  state: LabState
  meta: LabMetaState
}

export function blankRecord(id: string): ProductRecord {
  return {
    id,
    handle: "",
    title: "",
    legacy_id: null,
    skus: [],
    categories: [],
    product_type: null,
    profile_id: null,
    state: emptyLabState(),
    meta: { data_source: null, updated_by: null, lab_updated_at: null },
  }
}

export type ProductIndex = {
  byId: Map<string, ProductRecord>
  handle: Map<string, string[]>
  legacy_id: Map<string, string[]>
  sku: Map<string, string[]>
}

const norm = (value: string) => value.trim().toLowerCase()

function add(map: Map<string, string[]>, key: string | null | undefined, id: string) {
  if (!key) {
    return
  }
  const k = norm(key)
  if (!k) {
    return
  }
  const list = map.get(k)
  if (!list) {
    map.set(k, [id])
  } else if (!list.includes(id)) {
    list.push(id)
  }
}

export function buildProductIndex(products: ProductRecord[]): ProductIndex {
  const index: ProductIndex = {
    byId: new Map(),
    handle: new Map(),
    legacy_id: new Map(),
    sku: new Map(),
  }
  for (const product of products) {
    index.byId.set(product.id, product)
    add(index.handle, product.handle, product.id)
    add(index.legacy_id, product.legacy_id, product.id)
    for (const sku of product.skus) {
      add(index.sku, sku, product.id)
    }
  }
  return index
}

export type MatchResult =
  | { status: "matched"; product: ProductRecord; by: KeyColumn; notes: Issue[] }
  | { status: "unmatched"; message: string }
  | { status: "error"; code: string; message: string }

const ORDER: KeyColumn[] = ["handle", "legacy_id", "sku"]

const LABEL: Record<KeyColumn, string> = {
  handle: "handle",
  legacy_id: "legacy_id",
  sku: "SKU",
}

// Rows match by handle first, then legacy_id, then SKU. The first identifier
// that finds anything decides the product. If it finds more than one product
// the row is ambiguous (an error). A later identifier that points to a
// different product is a conflict (an error), so a typo in one column cannot
// silently write to the wrong product.
export function matchProduct(
  key: Record<KeyColumn, string>,
  index: ProductIndex
): MatchResult {
  const provided = ORDER.filter((column) => key[column].trim() !== "")
  if (provided.length === 0) {
    return {
      status: "error",
      code: "no_identifier",
      message: "The row has no handle, legacy_id or SKU.",
    }
  }

  let winner: { by: KeyColumn; ids: string[] } | null = null
  const hits = new Map<KeyColumn, string[]>()
  for (const column of provided) {
    const ids = index[column].get(norm(key[column])) ?? []
    hits.set(column, ids)
    if (!winner && ids.length > 0) {
      winner = { by: column, ids }
    }
  }

  if (!winner) {
    return {
      status: "unmatched",
      message: `No product found for ${provided
        .map((c) => `${LABEL[c]} "${key[c]}"`)
        .join(", ")}.`,
    }
  }
  if (winner.ids.length > 1) {
    const handles = winner.ids
      .map((id) => index.byId.get(id)?.handle ?? id)
      .slice(0, 5)
      .join(", ")
    return {
      status: "error",
      code: "ambiguous_match",
      message: `${LABEL[winner.by]} "${key[winner.by]}" matches ${winner.ids.length} products (${handles}). Fix the file so each row points to one product.`,
    }
  }

  const productId = winner.ids[0]
  const notes: Issue[] = []
  for (const column of provided) {
    if (column === winner.by) {
      continue
    }
    const ids = hits.get(column) ?? []
    if (ids.length === 0) {
      notes.push({
        field: "row",
        code: "identifier_not_found",
        message: `${LABEL[column]} "${key[column]}" was not found; matched by ${LABEL[winner.by]} instead.`,
      })
    } else if (!ids.includes(productId)) {
      const other = index.byId.get(ids[0])
      return {
        status: "error",
        code: "identifier_conflict",
        message: `${LABEL[winner.by]} "${key[winner.by]}" and ${LABEL[column]} "${key[column]}" point to different products (${index.byId.get(productId)?.handle} and ${other?.handle}).`,
      }
    }
  }
  return {
    status: "matched",
    product: index.byId.get(productId)!,
    by: winner.by,
    notes,
  }
}
