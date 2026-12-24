import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import BrandAvatar from "../brand-avatar"

const html = (slug: string, name: string) => renderToStaticMarkup(<BrandAvatar slug={slug} name={name} />)

describe("brand page header logo", () => {
  it("loads the logo at once, straight from the static file, with its real size", () => {
    const out = html("originals", "Originals")
    expect(out).toContain('src="/brand-logos/originals.webp?v=1"')
    expect(out).toContain('loading="eager"')
    expect(out).not.toContain('loading="lazy"')
    expect(out).not.toContain("/_next/image")
    expect(out).toContain('width="300"')
    expect(out).toContain('height="300"')
    expect(out).toContain('alt=""')
  })

  it("draws the brand initial underneath the logo so the circle is never empty", () => {
    const out = html("originals", "Originals")
    expect(out).toMatch(/<span[^>]*data-brand-avatar-fallback[^>]*aria-hidden="true"[^>]*>O<\/span><img/)
    // Both sit in the same grid cell, so swapping one for the other never moves anything.
    expect(out.match(/\[grid-area:1\/1\]/g)).toHaveLength(2)
    expect(out).toContain("bg-band")
  })

  it("keeps the logo hidden until it has loaded, so a part-drawn logo never covers the initial", () => {
    const out = html("originals", "Originals")
    const img = out.match(/<img[^>]*>/)![0]
    expect(img).toMatch(/class="[^"]*\binvisible\b/)
    // A failed load needs no handler: the logo stays hidden and the initial stays.
    expect(img).not.toContain("onerror")
    // The load handler marks the wrapper, outside the inner HTML React compares when hydrating.
    expect(img).toContain(`onload="this.parentNode.setAttribute('data-loaded','')"`)
    expect(img).not.toContain("previousElementSibling")
    expect(img).not.toContain("style=")
  })

  it("swaps initial for logo by CSS on the marked wrapper", () => {
    const out = html("originals", "Originals")
    const wrapper = out.match(/<div class="([^"]*)"><span data-brand-avatar-fallback/)![1].replace(/&amp;/g, "&").replace(/&gt;/g, ">")
    expect(wrapper).toContain("[&[data-loaded]>img]:visible")
    expect(wrapper).toContain("[&[data-loaded]>span]:invisible")
    // The handler, run as written in the HTML, marks the element that contains the logo: the wrapper.
    const onload = out.match(/onload="([^"]*)"/)![1].replace(/&#x27;|&#39;/g, "'")
    const parentNode = { setAttribute: jest.fn() }
    new Function(onload).call({ parentNode })
    expect(parentNode.setAttribute).toHaveBeenCalledWith("data-loaded", "")
  })

  it("loads the small copy of a heavy logo, at the copy's own size", () => {
    const out = html("pacific-stone", "Pacific Stone")
    expect(out).toContain('src="/brand-logos/avatar/pacific-stone.webp?v=1"')
    expect(out).toContain('width="224"')
    expect(out).toContain('height="54"')
  })

  it("escapes the initial", () => {
    expect(html("originals", "<b>")).toContain(">&lt;</span>")
    expect(html("originals", "&Co")).toContain(">&amp;</span>")
  })

  it("keeps the plain initial on the panel circle for a brand without a logo file", () => {
    const out = html("jungle-boys", "Jungle Boys")
    expect(out).not.toContain("<img")
    expect(out).toContain("bg-panel")
    expect(out).toContain('<span aria-hidden="true">J</span>')
  })
})
