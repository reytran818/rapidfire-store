// Generates the PWA icon set and the iOS splash images from the Rapid Fire
// brand assets in public/brand. Run when the brand art changes:
//   node scripts/generate-pwa-icons.mjs
// Outputs to public/pwa (committed). Needs `sharp`, which is installed in the
// monorepo (the backend depends on it); it is not a storefront dependency.
//
// Sources: android-icon-192x192.png (the RF monogram, magenta ring on
// transparency) and rapid-fire-neon.webp (the neon wordmark, for the splash).
// The monogram is only 192 px, so the 512 px icons are upscaled with Lanczos;
// a vector master would be crisper (open item in docs/app-feel.md).
import sharp from "sharp"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const brand = (f) => path.join(root, "public/brand", f)
const out = (f) => path.join(root, "public/pwa", f)
await mkdir(path.join(root, "public/pwa"), { recursive: true })

const BLACK = { r: 0, g: 0, b: 0, alpha: 1 }
const monogram = (size) =>
  sharp(brand("android-icon-192x192.png"))
    .resize(size, size, { kernel: "lanczos3", fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer()

// "any": the monogram on transparency, used as is.
for (const size of [192, 512]) {
  await sharp(await monogram(size)).png({ compressionLevel: 9 }).toFile(out(`icon-${size}.png`))
}

// "maskable": full-bleed black with the monogram inside the 80% safe circle
// (the ring is about 62% of the canvas, so it survives every mask shape).
for (const size of [192, 512]) {
  const inner = Math.round(size * 0.62)
  await sharp({ create: { width: size, height: size, channels: 4, background: BLACK } })
    .composite([{ input: await monogram(inner), gravity: "center" }])
    .png({ compressionLevel: 9 })
    .toFile(out(`maskable-${size}.png`))
}

// iOS home screen icon: no transparency allowed, so black behind the monogram.
{
  const size = 180
  const inner = Math.round(size * 0.72)
  await sharp({ create: { width: size, height: size, channels: 4, background: BLACK } })
    .composite([{ input: await monogram(inner), gravity: "center" }])
    .flatten({ background: BLACK })
    .png({ compressionLevel: 9 })
    .toFile(out("apple-touch-icon.png"))
}

// iOS launch screens (portrait): black with the neon wordmark centred.
const SPLASH = [
  [750, 1334], // SE, 8
  [1125, 2436], // X, XS, 11 Pro
  [828, 1792], // XR, 11
  [1170, 2532], // 12, 13, 14
  [1179, 2556], // 14 Pro, 15, 16
  [1290, 2796], // 14 Pro Max, 15 Plus, 15 Pro Max
  [1536, 2048], // iPad
]
const wordmark = brand("rapid-fire-neon.webp")
for (const [w, h] of SPLASH) {
  const logoW = Math.round(w * 1.0)
  const logo = await sharp(wordmark).resize({ width: logoW }).png().toBuffer()
  await sharp({ create: { width: w, height: h, channels: 4, background: BLACK } })
    .composite([{ input: logo, gravity: "center" }])
    .flatten({ background: BLACK })
    .png({ compressionLevel: 9, palette: true })
    .toFile(out(`splash-${w}x${h}.png`))
}
console.log("PWA icons and splash images written to public/pwa")
