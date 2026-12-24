import { screenPostCopy } from "../post-check"

const NOW = Date.parse("2026-10-17T12:00:00.000Z")
const rules = (r: ReturnType<typeof screenPostCopy>) => r.violations.map((v) => `${v.severity}:${v.rule}`)

describe("screenPostCopy", () => {
  it("passes plain product-fact copy", () => {
    const r = screenPostCopy("Blue Dream pre-rolls from Acme, in a 5 pack.", { names: ["Blue Dream", "Acme"], now: NOW })
    expect(r).toEqual({ blocked: false, flagged: false, violations: [] })
    const p = screenPostCopy("Blue Dream pre-rolls from Acme, in a 5 pack.", { names: ["Blue Dream", "Acme"], now: NOW, product: { new_since: null, in_stock: true } })
    expect(p).toEqual({ blocked: false, flagged: false, violations: [] })
  })

  it("blocks health, effect, potency and price talk with the strict advertising screen", () => {
    expect(screenPostCopy("Helps with sleep", { now: NOW }).blocked).toBe(true)
    expect(screenPostCopy("So relaxing", { now: NOW }).blocked).toBe(true)
    expect(screenPostCopy("28% THC", { now: NOW }).blocked).toBe(true)
    // price and deal words are blocks for posts (they are advertising), not flags as in a review
    expect(rules(screenPostCopy("Only $20 today", { now: NOW }))).toContain("block:price_or_deal")
    expect(rules(screenPostCopy("Free delivery", { now: NOW }))).toContain("block:delivery_or_stock")
  })

  it("flags a web link but does not block it", () => {
    const r = screenPostCopy("See the menu at example.com", { now: NOW })
    expect(r.blocked).toBe(false)
    expect(r.flagged).toBe(true)
    expect(rules(r)).toEqual(["flag:contact_info"])
  })

  it("still blocks an email address or phone number", () => {
    expect(screenPostCopy("Write to staff@example.com", { now: NOW }).blocked).toBe(true)
  })

  it("masks the product's own names so a brand or strain name is not mistaken for a claim", () => {
    expect(screenPostCopy("Candy Fumez flower", { names: [], now: NOW }).blocked).toBe(true)
    expect(screenPostCopy("Candy Fumez flower", { title: "Candy Fumez", now: NOW }).blocked).toBe(false)
  })

  it.each(["Relaxing Flower", "Ｒｅｌａｘｉｎｇ Flower", "THC Flower", "Sleep Remedy"])("screens a prohibited title before masking it: %s", (title) => {
    const result = screenPostCopy(`${title} is in stock`, {
      title, now: NOW, product: { new_since: "2026-10-10T00:00:00.000Z", in_stock: true },
    })
    expect(result.blocked).toBe(true)
    expect(result.violations.some((v) => ["health_claim", "effect_claim", "potency_claim"].includes(v.rule) && v.severity === "block")).toBe(true)
  })

  it("retains a title's warnings when the post omits the title or masks an allowed name", () => {
    const invalid = screenPostCopy("Flower is in stock", { title: "Relaxing Flower", product: { new_since: null, in_stock: true }, now: NOW })
    expect(rules(invalid)).toContain("block:effect_claim")
    const named = screenPostCopy("Candy Fumez is in stock", { title: "Candy Fumez", product: { new_since: null, in_stock: true }, now: NOW })
    expect(named.blocked).toBe(false)
    expect(rules(named)).toContain("flag:child_appeal")
    expect(rules(screenPostCopy("Flower is in stock", { title: "Flower!", now: NOW }))).toContain("block:formatting")
  })

  it("states a strain name once: a second use of a candy-sounding title is blocked", () => {
    expect(screenPostCopy("Candy Fumez. More Candy Fumez.", { title: "Candy Fumez", now: NOW }).blocked).toBe(true)
  })
})

const inStockOld = { now: NOW, product: { new_since: null, in_stock: true } }
const inStockNew = { now: NOW, recentDays: 30, product: { new_since: "2026-10-10T00:00:00.000Z", in_stock: true } }

describe("availability: deny by default for a product that is not in stock", () => {
  // Every bypass phrase of rounds 1 to 7, plus symbols and emoji (round 8). There is no vocabulary: all are blocked.
  const bypass = [
    "Blue Dream is on our shelves", "Blue Dream is on the menu", "Blue Dream has arrived", "Blue Dream landed",
    "Blue Dream in store now", "Blue Dream is here", "Ready for pickup", "Never out of stock", "Blue Dream is not unavailable",
    "Grab Blue Dream today", "Order Blue Dream now", "Come get Blue Dream", "Blue Dream is waiting for you",
    "Blue Dream is live", "Blue Dream is ready", "Stop by for Blue Dream", "Blue Dream is open for orders", "Snag some Blue Dream",
    "Blue Dream is yours", "Buy Blue Dream", "Shop Blue Dream", "Blue Dream is back", "Add Blue Dream to your bag",
    "Blue Dream is stocked", "Blue Dream is available", "Pre-order Blue Dream", "Blue Dream is sold out. Order now",
    "Blue Dream awaits you", "Blue Dream is out", "Blue Dream is ripe and ours", "Blue Dream is never sold out",
    "No one sells out of Blue Dream", "Blue Dream is not sold out", "Blue Dream is in", "Blue Dream is flowing",
    "Blue Dream in stock", "Blue Dream in-stock", "Blue Dream in_stock now", "Blue Dream ＩＮ ＳＴＯＣＫ", "Blue Dream\u00a0is\u00a0here",
    "Blue Dream 🛒✅📍", "Blue Dream 🟢", "Blue Dream ➡️", "Blue Dream ✔", "Blue Dream 🔥 link↓", "BLUE   DREAM", "blue-dream",
    "Blue Dream is sold out", "Blue Dream is back soon", "Blue Dream, coming soon", "Blue Dream is out of stock", "Come get it",
  ]
  it("has at least 30 phrasings", () => expect(bypass.length).toBeGreaterThanOrEqual(30))
  it.each(bypass)("blocks %p for a sold-out product", (text) => {
    for (const in_stock of [false, null, undefined]) {
      const r = screenPostCopy(text, { title: "Blue Dream", now: NOW, product: { new_since: null, in_stock } })
      expect(rules(r)).toContain("block:availability_claim")
      expect(r.violations.find((v) => v.rule === "availability_claim")?.message).toBe(
        in_stock === false
          ? "This product is sold out; posts about it are blocked until it is back in stock."
          : "Stock for this product cannot be confirmed; posts are blocked until it shows in stock."
      )
    }
  })

  it("does not block an in-stock product by the availability rule, even with plain stock wording", () => {
    for (const text of ["Blue Dream is in stock", "Blue Dream is available today", "Blue Dream, in stock", "Blue Dream is available now", "Available now: Blue Dream"]) {
      const r = screenPostCopy(text, { title: "Blue Dream", ...inStockOld })
      expect(rules(r)).not.toContain("block:availability_claim")
      expect(rules(r)).not.toContain("block:newness_claim")
      expect(r.blocked).toBe(false)
    }
  })

  it("keeps ordering calls blocked for an in-stock product", () => {
    expect(screenPostCopy("Order now: Blue Dream", { title: "Blue Dream", ...inStockOld }).blocked).toBe(true)
  })

  it("still screens delivery and ordering talk for an in-stock product", () => {
    expect(screenPostCopy("Free delivery on Blue Dream", { title: "Blue Dream", ...inStockOld }).blocked).toBe(true)
  })
})

describe("newness: a product not provably new may only be described by plain facts (deny by default)", () => {
  const notNew = [null, "2026-08-01T00:00:00.000Z"]
  const opts = (new_since: string | null) => ({ title: "Blue Dream", now: NOW, recentDays: 30, product: { new_since, in_stock: true } })
  // Every phrasing any review round named, the reviewer's nine of round 10, and phrasings nobody listed.
  const claims = ["New Blue Dream", "Just Blue Dream", "Fresh Blue Dream", "Blue Dream has arrived", "Blue Dream dropped", "Blue Dream launch day",
    "Our newest strain", "Newly in", "Freshly picked", "A new drop", "Launching soon", "Blue Dream, not new", "Never new", "Arrivals", "dropping Friday", "Just-in",
    "Introducing Blue Dream", "The latest addition: Blue Dream", "Blue Dream makes its debut", "Recently added: Blue Dream",
    "Hot off the press", "First look at Blue Dream", "Blue Dream, brand new", "Unveiling Blue Dream", "Blue Dream premieres", "Sneak peek: Blue Dream", "Just added",
    "Newcomer Blue Dream", "Meet Blue Dream", "Say hello to Blue Dream", "Welcome Blue Dream to the lineup", "Blue Dream joins the menu",
    "Blue Dream has landed", "Now stocking Blue Dream", "Blue Dream now live", "Out now: Blue Dream", "This week's addition: Blue Dream",
    "Presenting Blue Dream", "Now carrying Blue Dream", "Now serving Blue Dream", "Blue Dream hits shelves", "Blue Dream added to the menu",
    "Blue Dream has hit the menu", "Out today: Blue Dream", "Say hi to Blue Dream", "Hello Blue Dream",
    "Blue Dream has entered the chat", "Behold Blue Dream", "Blue Dream is the talk of the town", "Blue Dream joins the family", "Fans, rejoice: Blue Dream"]
  it("has at least 30 phrasings", () => expect(claims.length).toBeGreaterThanOrEqual(30))
  it.each(claims)("blocks %p when the product is not provably new", (text) => {
    for (const new_since of notNew) {
      expect(rules(screenPostCopy(text, opts(new_since)))).toContain("block:newness_claim")
    }
  })
  it.each(claims)("flags %p when no product was given", (text) => {
    const r = screenPostCopy(text, { now: NOW })
    expect(rules(r)).not.toContain("block:newness_claim")
  })
  it("flags the newness words when no product was given", () => {
    for (const text of ["New Blue Dream", "Just dropped", "Introducing Blue Dream"]) {
      const r = screenPostCopy(text, { now: NOW })
      expect(rules(r)).toContain("flag:newness_claim")
    }
  })
  it("passes plain fact sentences about a product that is not new", () => {
    for (const text of ["Blue Dream, a Hybrid from Acme.", "Blue Dream pre-rolls from Acme, in a 5 pack.", "Blue Dream is in stock", "Available now: Blue Dream",
      "Blue Dream flower, 3.5g and 7g sizes", "Blue Dream is a Sativa by Acme", "Blue Dream is available today"]) {
      for (const new_since of notNew) {
        const r = screenPostCopy(text, { names: ["Acme"], ...opts(new_since) })
        expect(rules(r)).toEqual([])
      }
    }
  })
  it("names the stray words so staff know what to edit", () => {
    const r = screenPostCopy("Presenting Blue Dream", opts(null))
    expect(r.violations.find((v) => v.rule === "newness_claim")?.match).toContain("presenting")
  })
  it("allows a new product to be called anything the other rules allow", () => {
    for (const text of claims.filter((c) => /Blue Dream/.test(c))) {
      const r = rules(screenPostCopy(text, { title: "Blue Dream", ...inStockNew }))
      expect(r).not.toContain("block:newness_claim")
      expect(r).not.toContain("block:availability_claim")
    }
  })
  it("a new product that is sold out is still blocked", () => {
    const r = screenPostCopy("New Blue Dream", { title: "Blue Dream", now: NOW, product: { new_since: "2026-10-10T00:00:00.000Z", in_stock: false } })
    expect(rules(r)).toContain("block:availability_claim")
  })
})

describe("kept rules", () => {
  it.each(["THC 24.1%, tested by Lab", "CBD 0.4%"])("keeps certificate-style claim %p blocked", (text) => {
    expect(screenPostCopy(text, inStockOld).blocked).toBe(true)
  })
  it.each(["staff@sub-domain.example.com", "post_writer@example.com"])("preserves the email block and exact match for %p", (text) => {
    expect(screenPostCopy(text, { now: NOW }).violations).toContainEqual({ rule: "contact_info", severity: "block", match: text, message: "Contains an email address." })
  })
  it("preserves the exact social-handle block", () => {
    expect(screenPostCopy("@post_writer", { now: NOW }).violations).toContainEqual({ rule: "contact_info", severity: "block", match: "@post_writer", message: "Contains a social handle." })
  })
  it("normalizes names before masking and strict claims before screening", () => {
    expect(screenPostCopy("Ｃａｎｄｙ Ｆｕｍｅｚ flower", { title: "Candy Fumez", now: NOW }).blocked).toBe(false)
    expect(screenPostCopy("ＴＨＣ ２４％", { now: NOW }).blocked).toBe(true)
  })
})
