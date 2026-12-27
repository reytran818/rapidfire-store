import { mountVolt } from "./hero-volt"

/** The carousel owns navigation only. Content, approval, image geometry and eligibility stay on the server. */
const CLEARANCE = 8
/** Desktop row: 44 px tall, centred in the 80 px pack-free band at the bottom of the frame. */
const DESKTOP_ROW_LIFT = 62
export function mountHeroSlider(hero: HTMLElement) {
  const track = hero.querySelector<HTMLElement>("[data-hero-track]")!
  const slides = Array.from(track.querySelectorAll<HTMLElement>("[data-hero-slide]"))
  const dots = Array.from(hero.querySelectorAll<HTMLButtonElement>("[data-hero-dot]"))
  const steps = Array.from(hero.querySelectorAll<HTMLButtonElement>("[data-hero-step]"))
  const status = hero.querySelector<HTMLElement>("[data-hero-status]")!
  const events = new AbortController()
  let active = Math.max(0, slides.findIndex((slide) => slide.contains(document.activeElement)))
  let intent = 0, alive = true, moving = false
  let outgoing: HTMLElement | null = null
  let pointer: { x: number; y: number } | null = null
  let dragged = false
  const phone = matchMedia("(max-width:47.99rem)")
  const desktop = matchMedia("(min-width:64rem)")
  const motion = matchMedia("(prefers-reduced-motion: reduce)")
  const frames = slides.map((slide) => ({
    slide,
    image: slide.querySelector<HTMLImageElement>(".rf-home-banner-img") ?? slide.querySelector<HTMLImageElement>("img")!,
    frame: slide.querySelector<HTMLElement>(".rf-home-banner-frame"),
    copy: slide.querySelector<HTMLElement>(".rf-home-banner-copy")!,
    zones: JSON.parse(slide.dataset.copyZones ?? "{}") as Record<number, number>,
  }))
  // Slider electricity: a no-op unless the server rendered the level 2 layer (data-volt).
  const volt = mountVolt(hero, () => dots[active], events.signal)
  // Copy plus controls may outgrow the approved fade. Keep the photograph whole and
  // extend its black reading area only as needed, instead of covering the packs.
  // One shared baseline for every slide: the lowest copy block decides it. A shorter slide puts the row below its
  // own copy (on the black ground), so the row never moves while one slide scrolls or cuts into the next and can
  // never cross a headline, action or photograph. Horizontal geometry is measured from each slide's own origin.
  const positionControls = () => {
    const row = hero.querySelector<HTMLElement>(".rf-hero-controls")
    if (!row) return
    const box = hero.getBoundingClientRect()
    // Desktop: every frame ends in an 80 px band clear of every pack (home-slide-desktop.ts). The row sits in the band
    // of the tallest frame, at the page gutter, so it stays put across slides and never crosses a product or copy.
    if (desktop.matches) {
      const bottom = Math.max(...frames.map(({ frame }) => (frame?.getBoundingClientRect().bottom ?? box.top) - box.top))
      const gutter = Math.max(24, track.clientWidth * 0.03)
      row.style.top = `${bottom - DESKTOP_ROW_LIFT}px`
      row.style.left = `${track.getBoundingClientRect().left - box.left + gutter}px`
      // The row shrinks to its arrows and dots (shell.css), so its flat ground never spans the picture.
      row.style.width = ""
      return
    }
    let bottom = -Infinity, left = -Infinity, right = Infinity
    frames.forEach(({ slide, copy }) => {
      const s = slide.getBoundingClientRect(), c = copy.getBoundingClientRect()
      bottom = Math.max(bottom, c.bottom - box.top)
      left = Math.max(left, c.left - s.left)
      right = Math.min(right, c.left + c.width - s.left)
    })
    const origin = track.getBoundingClientRect().left - box.left
    row.style.top = `${bottom - 60}px`
    row.style.left = `${origin + left + 16}px`
    row.style.width = `${Math.max(0, right - left - 32)}px`
  }
  // Desktop copy sits on the picture inside a pack-free zone. When it outgrows the zone (enlarged text, a long word),
  // that slide is stacked instead: copy above, the whole picture below. Measured with the slide in overlay layout.
  const outgrows = (copy: HTMLElement) => {
    const c = copy.getBoundingClientRect()
    return Array.from(copy.children).some((child) => {
      const r = child.getBoundingClientRect()
      // Scroll width catches a word wider than its heading or line. The action is judged by its own box only: an
      // aria-hidden decoration on its corner (the electricity spark) widens its scroll width but never the layout.
      return r.bottom > c.bottom + 1 || r.top < c.top - 1 || r.right > c.right + 1 || r.left < c.left - 1 || (!child.matches("a") && child.scrollWidth > child.clientWidth + 1)
    })
  }
  const fitDesktop = () => {
    frames.forEach(({ slide, copy }) => {
      if (!desktop.matches) { slide.removeAttribute("data-desktop-stack"); return }
      slide.removeAttribute("data-desktop-stack")
      slide.toggleAttribute("data-desktop-stack", outgrows(copy))
    })
  }
  const fit = () => {
    fitDesktop()
    const expanded = frames.map(({ image, copy, zones }) => phone.matches && zones[image.naturalHeight] !== undefined &&
      copy.getBoundingClientRect().height > image.getBoundingClientRect().height * (1 - zones[image.naturalHeight]))
    frames.forEach(({ slide, image, zones }, i) => {
      slide.toggleAttribute("data-copy-expanded", expanded[i])
      if (expanded[i]) slide.style.setProperty("--hero-copy-start", `${image.getBoundingClientRect().height * zones[image.naturalHeight]}px`)
    })
    positionControls()
    volt.place()
  }

  const finish = () => {
    outgoing?.remove()
    outgoing = null
    delete hero.dataset.cut
    hero.removeAttribute("data-cut-focus")
    slides.forEach((slide) => slide.classList.remove("rf-cut-in"))
    moving = false
  }
  const select = (index: number) => {
    const transferFocus = slides[active].contains(document.activeElement)
    const fromDots = dots.some((dot) => dot === document.activeElement)
    active = index
    slides.forEach((slide, i) => slide.toggleAttribute("inert", i !== active))
    dots.forEach((dot, i) => dot.setAttribute("aria-current", String(i === active)))
    // A boundary arrow stays focusable (aria-disabled, never native disabled), so keyboard focus is never dropped.
    steps.forEach((button) => button.setAttribute("aria-disabled", String(!inRange(active + Number(button.dataset.heroStep)))))
    positionControls()
    // A narrow strip scrolls; focus follows the selected dot first so it is never scrolled out of view.
    if (fromDots) dots[active].focus({ preventScroll: true })
    const strip = dots[active].closest<HTMLElement>(".rf-hero-dots")
    if (strip) strip.scrollLeft = dots[active].offsetLeft - strip.offsetLeft - (strip.clientWidth - 44) / 2
    status.textContent = slides[active].getAttribute("aria-label")
    if (transferFocus) slides[active].querySelector<HTMLElement>("a")?.focus({ preventScroll: true })
  }
  // Fixed bars (header above, phone tabs below) cover parts of the viewport that native focus scrolling ignores.
  // Scroll the page, never the row: the shared baseline stays where positionControls put it.
  const reveal = (control: HTMLElement) => {
    const r = control.getBoundingClientRect()
    if (!r.height) return
    const tabs = document.querySelector<HTMLElement>('[data-testid="tab-bar"]')?.getBoundingClientRect()
    const floor = (tabs && tabs.height > 0 && tabs.top < innerHeight ? tabs.top : innerHeight) - CLEARANCE
    const ceiling = (parseFloat(document.documentElement.style.getPropertyValue("--rf-header-measured")) || 0) + CLEARANCE
    const delta = r.bottom > floor ? r.bottom - floor : r.top < ceiling ? r.top - ceiling : 0
    if (delta) window.scrollBy({ top: delta, behavior: "instant" })
  }
  const load = async (slide: HTMLElement) => {
    const img = slide.querySelector<HTMLImageElement>(".rf-home-banner-img") ?? slide.querySelector<HTMLImageElement>("img")!
    // Intent promotes this one lazy image; decode must not wait for an offscreen lazy threshold.
    img.loading = "eager"
    slide.querySelectorAll<HTMLSourceElement>("source[data-srcset]").forEach((source) => {
      source.srcset = source.dataset.srcset!
      delete source.dataset.srcset
    })
    // The picture and any brand logo in the copy are requested together, only on intent.
    slide.querySelectorAll<HTMLImageElement>("img[data-src]").forEach((image) => {
      image.loading = "eager"
      image.src = image.dataset.src!
      delete image.dataset.src
    })
    // An unavailable picture must not strand navigation. Its factual alt and approved copy still render.
    await img.decode().catch(() => {})
  }
  const go = async (index: number) => {
    const next = Math.max(0, Math.min(slides.length - 1, index))
    const request = ++intent
    if (next === active) return
    const distant = Math.abs(next - active) > 1
    await load(slides[next])
    if (!alive || request !== intent) return
    finish()
    fit()
    const reduced = motion.matches
    const cut = !reduced && hero.closest("[data-rf-arcade]")?.getAttribute("data-rf-arcade") === "2"
    if (cut) {
      const box = hero.getBoundingClientRect()
      const art = slides[next].querySelector<HTMLElement>(".rf-home-banner-art")!.getBoundingClientRect()
      const geometry = { x: art.left - box.left - (next * track.clientWidth - track.scrollLeft), y: art.top - box.top, w: art.width, h: art.height }
      Object.entries(geometry).forEach(([key, value]) => hero.style.setProperty(`--rf-edge-${key}`, `${value}px`))
      volt.cut(geometry.w, geometry.h)
      outgoing = slides[active].cloneNode(true) as HTMLElement
      outgoing.className = "rf-slider-outgoing"
      outgoing.setAttribute("aria-hidden", "true")
      outgoing.setAttribute("inert", "")
      outgoing.removeAttribute("data-hero-slide")
      outgoing.querySelectorAll("[id]").forEach((element) => element.removeAttribute("id"))
      hero.insertBefore(outgoing, track)
      hero.dataset.cut = next > active ? "next" : "previous"
      slides[next].classList.add("rf-cut-in")
    }
    moving = true
    const from = dots[active]
    select(next)
    volt.charge(from, slides[next])
    track.scrollTo({ left: next * track.clientWidth, behavior: reduced || cut || distant ? "instant" : "smooth" })
  }
  const inRange = (index: number) => index >= 0 && index < slides.length
  const listen = (target: EventTarget, name: string, handler: EventListener, capture = false) =>
    target.addEventListener(name, handler, { signal: events.signal, capture })

  steps.forEach((button) => listen(button, "click", () => {
    if (button.getAttribute("aria-disabled") === "true") return
    void go(active + Number(button.dataset.heroStep))
  }))
  ;[...dots, ...steps].forEach((button) => listen(button, "focusin", () => reveal(button)))
  dots.forEach((button, index) => listen(button, "click", () => { void go(index) }))
  // Focused incoming copy skips its delay (shell.css focus-within), so the cut arc must not be drawn beside it: any focus
  // in the incoming copy during a cut (a keyboard change from a slide action moves it there in select) suppresses the arc.
  listen(hero, "focusin", (event) => {
    if (hero.dataset.cut && (event.target as Element).closest?.(".rf-cut-in .rf-home-banner-copy")) hero.setAttribute("data-cut-focus", "")
  })
  listen(hero, "keydown", (event) => {
    const e = event as KeyboardEvent
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    void go(e.key === "Home" ? 0 : e.key === "End" ? slides.length - 1 : active + (e.key === "ArrowRight" ? 1 : -1))
  })
  listen(track, "pointerdown", (event) => {
    const e = event as PointerEvent
    if (e.button !== 0) return
    pointer = { x: e.clientX, y: e.clientY }
    dragged = false
  })
  listen(window, "pointerup", (event) => {
    const e = event as PointerEvent
    if (!pointer) return
    const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y
    pointer = null
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return
    dragged = true
    void go(active + (dx < 0 ? 1 : -1))
  })
  listen(track, "pointercancel", () => { pointer = null })
  listen(track, "dragstart", (e) => e.preventDefault())
  listen(track, "click", (e) => { if (dragged) { e.preventDefault(); e.stopPropagation(); dragged = false } }, true)
  // Native trackpad scrolling retains snap. Load only the slide the shopper is moving toward.
  listen(track, "scroll", () => {
    if (moving) return
    const index = Math.round(track.scrollLeft / track.clientWidth)
    if (index !== active) void go(index)
  })
  listen(track, "scrollend", () => {
    if (!hero.dataset.cut && Math.abs(track.scrollLeft - active * track.clientWidth) < 1) moving = false
  })
  track.addEventListener("wheel", (event) => {
    if (!hero.dataset.cut && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      intent++
      moving = false
    }
  }, { signal: events.signal, passive: true })
  listen(track, "animationend", (event) => {
    if ((event as AnimationEvent).animationName === "rf-hero-cut") finish()
  })
  // A hidden tab freezes a running cut as a whole (shell.css pauses every animation in the hero under this flag), so
  // no part runs ahead and the wipe's own animationend still finishes it after the shopper returns.
  listen(document, "visibilitychange", () => hero.toggleAttribute("data-volt-paused", document.hidden))
  hero.toggleAttribute("data-volt-paused", document.hidden)
  listen(window, "resize", () => { finish(); track.scrollTo({ left: active * track.clientWidth, behavior: "instant" }) })
  if (typeof motion.addEventListener === "function") listen(motion, "change", () => {
    finish()
    track.scrollTo({ left: active * track.clientWidth, behavior: "instant" })
  })
  const resize = new ResizeObserver(fit)
  frames.forEach(({ copy, image, frame }) => {
    resize.observe(copy); resize.observe(image); listen(image, "load", fit)
    if (frame) resize.observe(frame)
    copy.querySelectorAll("img").forEach((logo) => listen(logo, "load", fit))
  })
  fit()
  // A refreshed server configuration may retain DOM scroll and focus from the previous instance.
  track.scrollLeft = 0
  select(0)
  ;[...dots, ...steps].forEach((button) => { button.disabled = false })
  hero.dataset.sliderReady = ""
  return () => {
    alive = false; intent++; events.abort(); resize.disconnect(); finish(); delete hero.dataset.sliderReady
    hero.removeAttribute("data-volt-paused")
    slides.forEach((slide) => slide.removeAttribute("data-desktop-stack"))
  }
}
