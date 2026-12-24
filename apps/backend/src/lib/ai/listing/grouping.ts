import { nameTokens } from "../coa/similarity"
import { looksAlike, type VisualSignature } from "./images"
import type { PhotoScan } from "./schema"

// Bulk upload: which photos show the same product? Three signals, strongest
// first:
// 1. the label text (a cheap model scan of small copies of every photo, which
//    also matches a back or side to its front by the packaging design);
// 2. the file name prefix ("jeeter-baby-1.jpg", "jeeter-baby-back.jpg");
// 3. visual similarity (difference hash + colour grid), for the same side
//    photographed twice.
// Camera names ("IMG_1234") say nothing and are ignored. Staff can always
// move photos between groups before any draft is generated. Pure.

export type GroupPhoto = {
  id: string
  file_name: string
  signature: VisualSignature | null
}

export type PhotoGroup = {
  key: string
  photo_ids: string[]
  label: string
  reasons: string[]
}

const CAMERA_PREFIX = /^(img|dsc|dscn|dscf|pxl|photo|image|screenshot|screen shot|pic|mvimg|gopr|p|dji|whatsapp image)$/i
const SIDE_WORDS = new Set(["front", "back", "side", "top", "bottom", "left", "right", "label", "rear", "open", "closed", "a", "b", "c", "d", "copy"])

/** "Jeeter_Baby-Back (2).JPG" -> "jeeter baby"; "IMG_1234.jpg" -> null. */
export function fileStem(fileName: string): string | null {
  const base = fileName.replace(/\.[a-z0-9]{2,5}$/i, "")
  const tokens = base
    .toLowerCase()
    .replace(/\(\d+\)/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  while (tokens.length && (SIDE_WORDS.has(tokens[tokens.length - 1]) || /^\d+$/.test(tokens[tokens.length - 1]))) {
    tokens.pop()
  }
  if (!tokens.length || (tokens.length === 1 && CAMERA_PREFIX.test(tokens[0]))) {
    return null
  }
  if (CAMERA_PREFIX.test(tokens[0]) && tokens.slice(1).every((t) => /^\d+$/.test(t))) {
    return null
  }
  return tokens.join(" ")
}

class UnionFind {
  parent = new Map<string, string>()
  find(x: string): string {
    if (!this.parent.has(x)) this.parent.set(x, x)
    const p = this.parent.get(x) as string
    if (p === x) return x
    const root = this.find(p)
    this.parent.set(x, root)
    return root
  }
  union(a: string, b: string) {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent.set(rb, ra)
  }
}

function labelKey(brand: string, name: string): string | null {
  const tokens = [...nameTokens(brand), ...nameTokens(name)]
  return tokens.length ? tokens.join(" ") : null
}

export function groupPhotos(photos: GroupPhoto[], scan: PhotoScan | null): PhotoGroup[] {
  const uf = new UnionFind()
  const reasons = new Map<string, Set<string>>()
  const note = (a: string, b: string, reason: string) => {
    uf.union(a, b)
    for (const id of [a, b]) {
      const set = reasons.get(id) ?? new Set<string>()
      set.add(reason)
      reasons.set(id, set)
    }
  }
  photos.forEach((p) => uf.find(p.id))
  const placed = new Set<string>()

  // 1. Label scan: the model's group keys, then identical printed brand + name
  //    across scan batches.
  const labels = new Map<string, string>()
  if (scan) {
    const byKey = new Map<string, string>()
    const byLabel = new Map<string, Array<{ id: string; size: string }>>()
    for (const entry of scan.photos) {
      const photo = photos[entry.image - 1]
      if (!photo) continue
      const brand = entry.brand_as_printed.trim()
      const name = entry.name_as_printed.trim()
      if (brand || name) labels.set(photo.id, [brand, name].filter(Boolean).join(" "))
      const key = entry.group.trim().toLowerCase()
      if (key && key !== "unknown" && entry.group_confidence >= 0.5) {
        const first = byKey.get(key)
        if (first) note(first, photo.id, "same label")
        else byKey.set(key, photo.id)
        placed.add(photo.id)
      }
      // Same printed brand AND name (across scan batches too), unless both
      // photos print a size and the sizes differ.
      const label = brand && name ? labelKey(brand, name) : null
      if (label) {
        const size = nameTokens(entry.size_as_printed).join("") || entry.size_as_printed.replace(/\s+/g, "").toLowerCase()
        const seen = byLabel.get(label) ?? []
        const match = seen.find((s) => !s.size || !size || s.size === size)
        if (match) note(match.id, photo.id, "same label")
        byLabel.set(label, [...seen, { id: photo.id, size }])
        placed.add(photo.id)
      }
    }
  }

  // 2. File name prefix (only for photos the label scan did not place, so a
  //    shared prefix never merges two products the label tells apart).
  const byStem = new Map<string, string>()
  for (const photo of photos) {
    const stem = fileStem(photo.file_name)
    if (!stem) continue
    const first = byStem.get(stem)
    if (first && (!placed.has(photo.id) || !placed.has(first))) {
      note(first, photo.id, "same file name")
    } else if (!first) {
      byStem.set(stem, photo.id)
    }
  }

  // 3. Visual similarity for photos still on their own.
  const groupSize = (id: string) => photos.filter((p) => uf.find(p.id) === uf.find(id)).length
  for (let i = 0; i < photos.length; i++) {
    const a = photos[i]
    if (!a.signature || groupSize(a.id) > 1) continue
    for (let j = 0; j < photos.length; j++) {
      const b = photos[j]
      if (i === j || !b.signature) continue
      if (looksAlike(a.signature, b.signature)) {
        note(b.id, a.id, "looks alike")
        break
      }
    }
  }

  const groups = new Map<string, string[]>()
  for (const photo of photos) {
    const root = uf.find(photo.id)
    groups.set(root, [...(groups.get(root) ?? []), photo.id])
  }
  return [...groups.values()].map((ids, index) => {
    const label = ids.map((id) => labels.get(id)).find(Boolean) ?? fileStem(photos.find((p) => p.id === ids[0])!.file_name) ?? `Product ${index + 1}`
    const why = new Set<string>()
    ids.forEach((id) => reasons.get(id)?.forEach((r) => why.add(r)))
    return { key: `g${index + 1}`, photo_ids: ids, label, reasons: [...why] }
  })
}
