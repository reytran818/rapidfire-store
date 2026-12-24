#!/usr/bin/env node
// Writes the small copies of the heavier brand logos that the round mark on a brand page loads at first paint.
// The mark shows a logo in a 112 x 80 CSS px box; a copy fits inside twice that (224 x 160) with the logo's own
// aspect ratio and transparency, encoded as WebP with no metadata: lossless when that stays under 15 KB, else high
// quality lossy (quality 90, lossless-quality alpha) for full-colour artwork. The artwork is only resized, never edited.
// Usage (from apps/storefront): node scripts/generate-brand-avatar-logos.mjs
// After a run, copy the printed width and height into brandAvatarLogos in src/lib/brand-logos.ts and bump its ?v=.
import fs from "node:fs"
import path from "node:path"
import sharp from "sharp"

const AVATAR_BOX = { width: 224, height: 160 }
const AVATAR_MIN_BYTES = 20_000
const LOSSLESS_MAX_BYTES = 15_000

const source = path.join(process.cwd(), "public/brand-logos")
const target = path.join(source, "avatar")
fs.mkdirSync(target, { recursive: true })

for (const file of fs.readdirSync(source).sort()) {
  if (!file.endsWith(".webp")) continue
  const from = path.join(source, file)
  if (fs.statSync(from).size <= AVATAR_MIN_BYTES) continue
  const to = path.join(target, file)
  const resized = () => sharp(from).resize({ ...AVATAR_BOX, fit: "inside", withoutEnlargement: true, kernel: "lanczos3" })
  let encoded = await resized().webp({ lossless: true, effort: 6 }).toBuffer({ resolveWithObject: true })
  if (encoded.info.size > LOSSLESS_MAX_BYTES) {
    encoded = await resized().webp({ quality: 90, alphaQuality: 100, effort: 6 }).toBuffer({ resolveWithObject: true })
  }
  fs.writeFileSync(to, encoded.data)
  console.log(`${file} ${encoded.info.width}x${encoded.info.height} ${encoded.info.size} B`)
}
