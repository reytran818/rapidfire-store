import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"

// Applies generated product descriptions and subtitles (the JSONL written to
// docs/product-descriptions/) to Medusa products through the product workflow.
//
// Dry run by default: prints counts and writes nothing. Pass --confirm after a
// `--` (the medusa CLI rejects unknown flags before it), or set
// APPLY_DESCRIPTIONS_CONFIRM=true, to apply. Take `pg_dump -Fc rapidfire_medusa`
// first.
//
// Overwrite rules (see decideProductUpdate, unit tested):
//  - A product whose description is empty gets the generated description and
//    subtitle. A non-empty subtitle already on it is kept (staff wrote it).
//  - A product whose metadata.description_source starts with "generated" was
//    written by this script: it is refreshed with the new text, unless the
//    description or subtitle no longer matches what the script stored in
//    metadata (description_generated_hash / subtitle_generated_hash), which
//    means someone edited it, and then it is left alone.
//  - Any other non-empty description is human-written and is never touched,
//    and neither is that product's subtitle.
// Written products get metadata.description_source = "generated-v1" and
// metadata.description_generated_at. Re-running changes nothing.
//
// Records are matched by metadata.legacy_id first (stable across databases),
// then handle, then product id. Output is counts only.
//
// Usage:
//   cd apps/backend
//   npx medusa exec ./src/scripts/apply-product-descriptions.ts             # dry run
//   npx medusa exec ./src/scripts/apply-product-descriptions.ts -- --confirm   # apply
//   PRODUCT_DESCRIPTIONS_FILE=/path/to/descriptions-v1.jsonl ...            # other file

export const DESCRIPTION_SOURCE = "generated-v1"
export const DEFAULT_DESCRIPTIONS_FILE = "../../docs/product-descriptions/descriptions-v1.jsonl"

const MAX_SUBTITLE = 255
const MAX_DESCRIPTION = 2000

export type DescriptionRecord = {
  product_id: string
  handle: string
  legacy_id: string | null
  subtitle: string
  description: string
}

export type CurrentProduct = {
  description?: string | null
  subtitle?: string | null
  metadata?: Record<string, unknown> | null
}

export type SkipReason = "human_description" | "edited_after_generation"

export type Decision =
  | { action: "unchanged" }
  | { action: "skip"; reason: SkipReason }
  | {
      action: "update"
      update: {
        description?: string
        subtitle?: string
        metadata: Record<string, unknown>
      }
    }

export function hashText(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16)
}

function isBlank(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === ""
}

// Pure: decides what, if anything, to write for one product.
export function decideProductUpdate(
  current: CurrentProduct,
  record: Pick<DescriptionRecord, "description" | "subtitle">,
  nowIso: string
): Decision {
  const metadata = current.metadata ?? {}
  const source =
    typeof metadata.description_source === "string"
      ? metadata.description_source
      : ""
  const generated = source.startsWith("generated")
  const descriptionBlank = isBlank(current.description)
  const subtitleBlank = isBlank(current.subtitle)

  let writeDescription = false
  let writeSubtitle = false
  // Hash of the subtitle this script owns after the write, or "kept" when the
  // subtitle is staff-written and must never be overwritten.
  let subtitleOwned = false

  if (descriptionBlank) {
    writeDescription = true
    // A subtitle without a description is staff-written: keep it.
    if (subtitleBlank) {
      writeSubtitle = true
      subtitleOwned = true
    }
  } else if (generated) {
    const storedDescriptionHash = metadata.description_generated_hash
    if (
      typeof storedDescriptionHash === "string" &&
      storedDescriptionHash !== hashText(current.description as string)
    ) {
      return { action: "skip", reason: "edited_after_generation" }
    }
    writeDescription = current.description !== record.description
    if (subtitleBlank) {
      writeSubtitle = true
      subtitleOwned = true
    } else if (
      metadata.subtitle_generated_hash === hashText(current.subtitle as string)
    ) {
      subtitleOwned = true
      writeSubtitle = current.subtitle !== record.subtitle
    }
  } else {
    return { action: "skip", reason: "human_description" }
  }

  if (!writeDescription && !writeSubtitle) {
    return { action: "unchanged" }
  }

  const nextDescription = writeDescription
    ? record.description
    : (current.description as string)
  const nextSubtitle = writeSubtitle
    ? record.subtitle
    : (current.subtitle as string | null | undefined) ?? ""

  const update: {
    description?: string
    subtitle?: string
    metadata: Record<string, unknown>
  } = {
    metadata: {
      ...metadata,
      description_source: DESCRIPTION_SOURCE,
      description_generated_at: nowIso,
      description_generated_hash: hashText(nextDescription),
      subtitle_generated_hash: subtitleOwned ? hashText(nextSubtitle) : "kept",
    },
  }
  if (writeDescription) update.description = record.description
  if (writeSubtitle) update.subtitle = record.subtitle
  return { action: "update", update }
}

// Parses the JSONL; invalid lines are counted, never thrown.
export function parseRecords(text: string): {
  records: DescriptionRecord[]
  invalid: number
} {
  const records: DescriptionRecord[] = []
  let invalid = 0
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      const ok =
        typeof r.product_id === "string" &&
        typeof r.handle === "string" &&
        (r.legacy_id === null || r.legacy_id === undefined || typeof r.legacy_id === "string") &&
        typeof r.description === "string" &&
        !isBlank(r.description) &&
        r.description.length <= MAX_DESCRIPTION &&
        typeof r.subtitle === "string" &&
        !isBlank(r.subtitle) &&
        r.subtitle.length <= MAX_SUBTITLE
      if (ok) {
        records.push({
          product_id: r.product_id,
          handle: r.handle,
          legacy_id: r.legacy_id ?? null,
          subtitle: r.subtitle.trim(),
          description: r.description.trim(),
        })
      } else {
        invalid++
      }
    } catch {
      invalid++
    }
  }
  return { records, invalid }
}

export default async function applyProductDescriptions({
  container,
  args,
}: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const confirm =
    (args ?? []).includes("--confirm") ||
    process.argv.includes("--confirm") ||
    process.env.APPLY_DESCRIPTIONS_CONFIRM === "true"

  const file = path.resolve(
    process.cwd(),
    process.env.PRODUCT_DESCRIPTIONS_FILE ?? DEFAULT_DESCRIPTIONS_FILE
  )
  if (!fs.existsSync(file)) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "Descriptions file not found: set PRODUCT_DESCRIPTIONS_FILE or run from apps/backend"
    )
  }
  const { records, invalid } = parseRecords(fs.readFileSync(file, "utf8"))

  const productModule = container.resolve(Modules.PRODUCT)
  const products = await productModule.listProducts(
    {},
    { select: ["id", "handle", "description", "subtitle", "metadata"], take: null }
  )
  const byLegacyId = new Map<string, (typeof products)[number]>()
  const byHandle = new Map<string, (typeof products)[number]>()
  const byId = new Map<string, (typeof products)[number]>()
  for (const p of products) {
    const legacy = (p.metadata as Record<string, unknown> | null)?.legacy_id
    if (typeof legacy === "string") byLegacyId.set(legacy, p)
    byHandle.set(p.handle, p)
    byId.set(p.id, p)
  }

  const counts = {
    records: records.length,
    invalid_records: invalid,
    products_not_found: 0,
    duplicate_records: 0,
    unchanged: 0,
    skipped_human_description: 0,
    skipped_edited_after_generation: 0,
    would_update: 0,
    updated: 0,
    failed: 0,
  }
  const seen = new Set<string>()
  const nowIso = new Date().toISOString()

  for (const record of records) {
    const product =
      (record.legacy_id ? byLegacyId.get(record.legacy_id) : undefined) ??
      byHandle.get(record.handle) ??
      byId.get(record.product_id)
    if (!product) {
      counts.products_not_found++
      continue
    }
    if (seen.has(product.id)) {
      counts.duplicate_records++
      continue
    }
    seen.add(product.id)

    const decision = decideProductUpdate(
      {
        description: product.description,
        subtitle: product.subtitle,
        metadata: product.metadata as Record<string, unknown> | null,
      },
      record,
      nowIso
    )
    if (decision.action === "unchanged") {
      counts.unchanged++
    } else if (decision.action === "skip") {
      if (decision.reason === "human_description") {
        counts.skipped_human_description++
      } else {
        counts.skipped_edited_after_generation++
      }
    } else if (!confirm) {
      counts.would_update++
    } else {
      try {
        await updateProductsWorkflow(container).run({
          input: {
            selector: { id: product.id },
            update: decision.update,
          } as any,
        })
        counts.updated++
      } catch (e) {
        counts.failed++
        logger.warn(`apply-product-descriptions: ${product.handle}: ${(e as Error).message}`)
      }
    }
  }

  logger.info(
    `apply-product-descriptions ${confirm ? "APPLIED" : "DRY RUN (add -- --confirm to write)"}: ` +
      Object.entries(counts)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ")
  )
}
