import type { AnchorHTMLAttributes } from "react"
import { readFileSync } from "fs"
import path from "path"
import { renderToStaticMarkup, renderToString } from "react-dom/server"
import { DEFAULT_HERO_IMAGE_SIZE, heroImageSize } from "@lib/util/hero-image-size"
import CategoryHero, {
  DESKTOP_BAND_REM, FILL_MAX_RATIO, PHONE_BAND_MAX_REM, PHONE_BAND_MIN_REM, PHONE_BAND_ROOM_REM, heroPhotoSizes, servableHeroImage,
} from "../category-hero"

jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}))

// The lane's backend, as a deployment sets it; a loopback URL on another port is a different machine's address.
process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL = "http://127.0.0.1:12130"

const category = { title: "Flower", tagline: "Wide Lush Strains", itemCount: 2, hasDeals: true }

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]?.replace(/&amp;/g, "&")
const imgs = (html: string) => html.match(/<img\b[^>]*>/g) ?? []
// The heading font preload is a separate, existing link; only image preloads matter here.
const imageLinks = (html: string) => (html.match(/<link\b[^>]*>/g) ?? []).filter((link) => attr(link, "as") === "image")
// Evaluates a sizes length (rem, vh, vw, calc, min, max) the way a browser does for a given viewport.
function evalSizes(length: string, vw: number, vh: number): number {
  const js = length
    .replace(/([\d.]+)rem/g, "($1*16)")
    .replace(/([\d.]+)vh/g, `($1*${vh}/100)`)
    .replace(/([\d.]+)vw/g, `($1*${vw}/100)`)
    .replace(/calc\(/g, "(")
    .replace(/\bmin\(/g, "Math.min(")
    .replace(/\bmax\(/g, "Math.max(")
  expect(js).toMatch(/^(Math\.(min|max)|[\d.()*+\-/ ,])+$/)
  return Function(`return ${js}`)() as number
}
const sectionClass = (html: string) => attr(html.match(/<section\b[^>]*>/)![0], "class") ?? ""

describe("full-bleed picture band (owner 2026-12-11; review fix 2026-12-11)", () => {
  const html = renderToStaticMarkup(<CategoryHero {...category} image="/catalog/flower.webp" />)
  const photo = () => imgs(html).find((tag) => attr(tag, "class") === "rf-cat-hero-photo")!

  const fill = () => imgs(html).find((tag) => attr(tag, "class") === "rf-cat-hero-fill")
  const srcset = (tag: string) => attr(tag, "srcSet") ?? attr(tag, "srcset")
  const priority = (tag: string) => attr(tag, "fetchPriority") ?? attr(tag, "fetchpriority")

  // Review round 1, findings 1 and 6: a blurred copy painted FIRST took the head hint (React builds it from the first
  // non-lazy img of an address) without high priority and became the LCP element. Round 3 (owner "full width"): the
  // sharp picture is the FIRST img, eager and high priority; the fill after it is lazy, so React never preloads it,
  // and it carries the identical candidates, so the browser draws it from the same download.
  it("draws the sharp picture first, eager, high priority and decorative", () => {
    expect(imgs(html)[0]).toBe(photo())
    expect(srcset(photo())).toContain("%2Fcatalog%2Fflower.webp")
    expect(priority(photo())).toBe("high")
    expect(attr(photo(), "loading")).not.toBe("lazy")
    expect(attr(photo(), "alt")).toBe("")
    expect(html).toMatch(/<div aria-hidden="true"[^>]*data-testid="category-hero-image"/)
  })

  it("extends a square picture with a lazy fill of the SAME candidates, never a second request or a preload", () => {
    expect(imgs(html)).toHaveLength(2)
    const tag = fill()!
    expect(attr(tag, "loading")).toBe("lazy")
    expect(priority(tag)).not.toBe("high")
    expect(attr(tag, "alt")).toBe("")
    expect(attr(tag, "src")).toBe(attr(photo(), "src"))
    expect(srcset(tag)).toBe(srcset(photo()))
    expect(attr(tag, "sizes")).toBe(attr(photo(), "sizes"))
  })

  it("hoists a HIGH priority preload of the picture's own candidates into the document head", () => {
    const doc = renderToString(<html><head /><body><CategoryHero {...category} image="/catalog/flower.webp" /></body></html>)
    const head = doc.slice(0, doc.indexOf("</head>"))
    const links = imageLinks(head)
    expect(links).toHaveLength(1)
    expect(attr(links[0], "fetchPriority") ?? attr(links[0], "fetchpriority")).toBe("high")
    expect(attr(links[0], "imageSrcSet") ?? attr(links[0], "imagesrcset")).toBe(attr(photo(), "srcSet") ?? attr(photo(), "srcset"))
    expect(attr(links[0], "imageSizes") ?? attr(links[0], "imagesizes")).toBe(attr(photo(), "sizes"))
  })

  // Review findings 2, 4 and 5: the sharp box takes the picture's OWN shape (CSS reads the aspect ratio), so a square is
  // shown whole and a wide picture wide; the real size comes from `hero_image_dimensions`, square by default.
  it("gives the picture its own shape and the sizes for that shape (square by default)", () => {
    expect(attr(photo(), "style")).toMatch(/aspect-ratio:\s*1000 \/ 1000/)
    expect(attr(photo(), "width")).toBe("1000")
    expect(attr(photo(), "height")).toBe("1000")
    expect(attr(photo(), "sizes")).toBe(heroPhotoSizes(DEFAULT_HERO_IMAGE_SIZE))
    expect(heroPhotoSizes(DEFAULT_HERO_IMAGE_SIZE)).toBe("(min-width: 768px) min(100vw, 22rem), max(10rem, min(24rem, 100vh - 30rem))")
  })

  // A picture at least FILL_MAX_RATIO wide already carries most of a desktop band: it keeps the round-2 path exactly
  // (one img, no fill), which the owner's review found right.
  it("draws a wide picture wide, with no fill, the sizes of the wide shape and its real dimensions", () => {
    const wide = renderToStaticMarkup(<CategoryHero {...category} image="/catalog/flower-wide.webp" imageSize={{ width: 2400, height: 1000 }} />)
    const tag = imgs(wide)[0]!
    expect(imgs(wide)).toHaveLength(1)
    expect(wide).not.toContain("rf-cat-hero-fill")
    expect(attr(tag, "style")).toMatch(/aspect-ratio:\s*2400 \/ 1000/)
    expect(attr(tag, "width")).toBe("2400")
    expect(attr(tag, "sizes")).toBe("(min-width: 768px) min(100vw, 52.8rem), calc(2.4 * max(10rem, min(24rem, 100vh - 30rem)))")
  })

  // The slot width the sizes promise must cover what the layout draws, so no device picks a file at half the needed
  // resolution: phones cover a band up to PHONE_BAND_MAX_REM tall; from 768px the box is DESKTOP_BAND_REM tall at the
  // picture's own shape, never wider than the band.
  it("uses the fill only below FILL_MAX_RATIO", () => {
    const at = (width: number) => renderToStaticMarkup(<CategoryHero {...category} image="/catalog/x.webp" imageSize={{ width, height: 1000 }} />)
    expect(FILL_MAX_RATIO).toBe(2)
    expect(at(1999)).toContain("rf-cat-hero-fill")
    expect(at(2000)).not.toContain("rf-cat-hero-fill")
  })

  it.each([[1000, 1000], [2400, 1000], [1600, 1000]])("sizes cover the drawn width on phones and desktops (%i x %i)", (width, height) => {
    const sizes = heroPhotoSizes({ width, height })
    const [, desktop, phone] = sizes.match(/^\(min-width: 768px\) (min\(100vw, [\d.]+rem\)), (.+)$/)!
    const rem = (value: string) => Number(value.match(/([\d.]+)rem/)![1]) * 16
    // Phones: the band is clamp(MIN, 100svh - ROOM, MAX) tall and the picture is drawn band height x ratio wide (cover
    // trims a wide picture at its sides only). The sizes must promise that width, never much more.
    for (const [vw, vh] of [[320, 568], [360, 640], [375, 667], [375, 812], [390, 844], [430, 932], [767, 1024]]) {
      const band = Math.max(PHONE_BAND_MIN_REM * 16, Math.min(PHONE_BAND_MAX_REM * 16, vh - PHONE_BAND_ROOM_REM * 16))
      const drawn = (band * width) / height
      expect(evalSizes(phone, vw, vh)).toBeGreaterThanOrEqual(drawn - 0.5)
      expect(evalSizes(phone, vw, vh)).toBeLessThanOrEqual(drawn + 0.5)
    }
    for (const vw of [768, 1024, 1440, 1920, 2560]) {
      const drawn = Math.min(vw, (DESKTOP_BAND_REM * 16 * width) / height)
      expect(Math.min(vw, rem(desktop))).toBeGreaterThanOrEqual(drawn - 0.5)
    }
  })

  // Review round 3, finding 6: a 360 x 640 phone at 3x showed a ~160px square but fetched the 1200px candidate.
  it("lets a small phone pick a small candidate for the square", () => {
    const phone = heroPhotoSizes(DEFAULT_HERO_IMAGE_SIZE).match(/^\(min-width: 768px\) min\(100vw, [\d.]+rem\), (.+)$/)![1]
    expect(evalSizes(phone, 360, 640) * 3).toBeLessThanOrEqual(640)
    expect(evalSizes(phone, 375, 667) * 3).toBeLessThanOrEqual(640)
  })

  it("puts the eyebrow, title, tagline and controls on the picture, inside the band", () => {
    const section = html.slice(html.indexOf("<section"), html.indexOf("</section>"))
    expect(section).toContain('data-testid="category-count"')
    expect(section).toMatch(/<h1[^>]*>Flower<\/h1>/)
    expect(section).toContain("Wide Lush Strains")
    expect(section).toContain("Shop by Brand")
    expect(section).toContain("Find Deals")
    expect(sectionClass(html).split(" ")).toContain("rf-cat-hero")
    // The scrim is drawn by the text wrapper (catalog.css), so every line of copy sits inside it at any text size.
    const text = section.slice(section.indexOf('class="rf-cat-hero-text"'))
    expect(text).toMatch(/^class="rf-cat-hero-text"[\s\S]*data-testid="category-count"[\s\S]*<h1[\s\S]*Shop by Brand/)
    expect(html).toMatch(/<section[^>]*data-photo=""/)
  })

  it("adds no image request of its own: at most React's hoisted preload of the picture's same candidates", () => {
    const links = imageLinks(html)
    expect(links.length).toBeLessThanOrEqual(1)
    for (const link of links) {
      expect(attr(link, "imageSrcSet") ?? attr(link, "imagesrcset")).toBe(attr(photo(), "srcSet") ?? attr(photo(), "srcset"))
    }
  })

  // Review round 1, finding 5 (category-hero-images): a photo that fails after first paint must not change the
  // band's height. The failed layer keeps its box (invisible) instead of `display: none`; the band's height never
  // depends on the picture.
  it("keeps the band's geometry when the picture fails late", () => {
    const frame = html.match(/<div[^>]*data-testid="category-hero-image"[^>]*>/)![0]
    const cls = attr(frame, "class") ?? ""
    expect(cls).toContain("[&[data-photo-failed]]:invisible")
    expect(cls).not.toMatch(/data-photo-failed\]\]:!?hidden/)
  })
})

// The CSS band heights and the sizes maths must agree (the sizes are computed from the same numbers).
it("uses the band heights the stylesheet reserves", () => {
  const css = readFileSync(path.join(__dirname, "../../../../styles/original/catalog.css"), "utf8")
  const block = css.slice(css.indexOf("/* Category picture band"), css.indexOf("/* End category picture band */"))
  // ONE variable decides how much of a phone screen the band may take (review round 3, finding 4; DECISIONS.md).
  expect(block.match(/--cat-hero-phone-room:\s*[\d.]+rem;/g)).toEqual([`--cat-hero-phone-room: ${PHONE_BAND_ROOM_REM}rem;`])
  expect(block).toContain(`min-block-size: clamp(${PHONE_BAND_MIN_REM}rem, calc(100svh - var(--cat-hero-phone-room)), ${PHONE_BAND_MAX_REM}rem);`)
  expect(block).toContain(`min-block-size: ${DESKTOP_BAND_REM}rem;`)
})

// Round 3 (owner "shouldn't it be full width", 2026-12-11): the fill is ONE switch, and its blur stays a modest radius
// on a layer drawn at a quarter of its layout size (the browser rasterises it at the band's size, not four times it).
it("switches the fill with one declaration and keeps its blur modest and on the fill only", () => {
  const css = readFileSync(path.join(__dirname, "../../../../styles/original/catalog.css"), "utf8")
  const block = css.slice(css.indexOf("/* Category picture band"), css.indexOf("/* End category picture band */"))
  expect(block.match(/--cat-hero-fill:\s*(block|none);/g)).toEqual(["--cat-hero-fill: block;"])
  // Review round 3, findings 1 and 2: no fill below 768px (it can never be a phone's LCP element or a large phone
  // layer); from 768px the switch decides.
  expect(block).toMatch(/\.rf-cat-hero-fill \{[^}]*display: none;/)
  const desktop = block.slice(block.indexOf("@media (min-width: 768px)"))
  expect(desktop).toMatch(/\.rf-cat-hero-fill \{[^}]*display: var\(--cat-hero-fill\);/)
  expect(block.slice(0, block.indexOf("@media (min-width: 768px)"))).not.toContain("display: var(--cat-hero-fill)")
  const blurs = Array.from(block.matchAll(/blur\((\d+)px\)/g), (m) => Number(m[1]))
  expect(blurs).toHaveLength(1)
  // Laid out at 4x and scaled to 1/4: 64px of layout blur is 16px on screen.
  expect(blurs[0]).toBeLessThanOrEqual(64)
  expect(block).toMatch(/\.rf-cat-hero-fill \{[^}]*transform: scale\(0\.25\);[^}]*filter: blur\(\d+px\) brightness\([\d.]+\);/)
  expect(block).toMatch(/\.rf-cat-hero-fill \{[^}]*contain: strict;/)
})

it("reads the picture's real size only while the record names the picture in use", () => {
  const url = "https://cdn.example.com/flower.webp"
  expect(heroImageSize(url, { url, width: 2400, height: 1000 })).toEqual({ width: 2400, height: 1000 })
  expect(heroImageSize(url, { url: "https://cdn.example.com/old.webp", width: 2400, height: 1000 })).toBeNull()
  expect(heroImageSize(url, { url, width: "2400", height: 1000 })).toBeNull()
  expect(heroImageSize(url, { url, width: 0, height: 1000 })).toBeNull()
  expect(heroImageSize(url, { url, width: 1000, height: 2000 })).toBeNull()
  expect(heroImageSize(url, { url, width: 9000, height: 1000 })).toBeNull()
  expect(heroImageSize(url, null)).toBeNull()
  expect(heroImageSize(null, { url, width: 2400, height: 1000 })).toBeNull()
})

it("falls back to the same black band (same class, so the same reserved height) when there is no picture", () => {
  const html = renderToStaticMarkup(<CategoryHero {...category} image={null} />)
  expect(imgs(html)).toEqual([])
  expect(html).not.toContain('data-testid="category-hero-image"')
  expect(html).not.toMatch(/<section[^>]*data-photo/)
  expect(sectionClass(html)).toBe(sectionClass(renderToStaticMarkup(<CategoryHero {...category} image="/catalog/flower.webp" />)))
  expect(html).toMatch(/<h1[^>]*>Flower<\/h1>/)
  expect(html).toContain("Shop by Brand")
})

it("falls back to the no-picture band when catalog media has an unusable URL", () => {
  const html = renderToStaticMarkup(<CategoryHero {...category} image="//example.com/flower.webp" />)
  expect(html).not.toContain('data-testid="category-hero-image"')
  expect(html).not.toContain("example.com")
  expect(imgs(html)).toEqual([])
  expect(html).toMatch(/<h1[^>]*>Flower<\/h1>/)
})

// QA 2026-12-08: every category on the hosted preview asked the optimiser for /static/legacy/uploads/... (a backend
// upload path the storefront origin does not serve) and showed an empty frame; the imported data names localhost:9100.
it.each([
  "/static/legacy/uploads/1784736555901-18cjnohk.webp",
  "http://localhost:9100/static/legacy/uploads/1784736555901-18cjnohk.webp",
  "http://127.0.0.1:9100/static/x.webp",
])("draws no picture and requests nothing for a photo no shopper can load: %s", (image) => {
  const html = renderToStaticMarkup(<CategoryHero {...category} image={image} />)
  expect(html).not.toContain('data-testid="category-hero-image"')
  expect(imgs(html)).toEqual([])
  expect(imageLinks(html)).toEqual([])
  expect(html).toMatch(/<h1[^>]*>Flower<\/h1>/)
})

it("keeps a photo served by the configured backend or an https host", () => {
  expect(servableHeroImage("http://127.0.0.1:12130/static/flower.webp")).toBe(true)
  expect(servableHeroImage("https://cdn.rapidfirenow.com/uploads/flower.webp")).toBe(true)
  expect(servableHeroImage("/catalog/flower.webp")).toBe(true)
})

it("refuses addresses that are not http(s), protocol-relative, or another machine's loopback", () => {
  for (const image of ["//example.com/a.webp", "data:image/png;base64,AAAA", "javascript:alert(1)", "ftp://example.com/a.webp",
    "/static/x.webp", "http://localhost:9100/x.webp", "http://[::1]:9100/x.webp", "http://0.0.0.0/x.webp", "not a url"]) {
    expect(servableHeroImage(image)).toBe(false)
  }
})

it("shows Find Deals only while a deal is live", () => {
  const html = renderToStaticMarkup(<CategoryHero {...category} hasDeals={false} image={null} />)
  expect(html).not.toContain("Find Deals")
})
