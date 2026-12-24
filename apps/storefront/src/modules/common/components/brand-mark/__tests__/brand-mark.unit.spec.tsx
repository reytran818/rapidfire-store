import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import BrandMark from ".."

jest.mock("next/image", () => ({
  __esModule: true,
  // Stands in for the optimiser URL that next/image renders (the real component needs the app's single React copy).
  default: ({ src, alt, ...props }: React.ImgHTMLAttributes<HTMLImageElement>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img {...props} alt={alt} src={`/_next/image?url=${encodeURIComponent(String(src))}&w=384&q=75`} />
  ),
}))

it("keeps the existing wordmark unchanged when no file exists", () => {
  const wordmark = <span className="existing-wordmark">Jungle Boys</span>
  expect(renderToStaticMarkup(<BrandMark slug="jungle-boys" wordmark={wordmark} />))
    .toBe(renderToStaticMarkup(wordmark))
})

it("keeps the brand header initial unchanged when no file exists", () => {
  expect(renderToStaticMarkup(<BrandMark slug="jungle-boys" wordmark={<span aria-hidden>J</span>} />))
    .toBe('<span aria-hidden="true">J</span>')
})

it("keeps the visible wordmark alongside the lazy decorative logo", () => {
  const html = renderToStaticMarkup(<BrandMark slug="710-labs" showWordmark wordmark={<span>710 Labs</span>} />)
  expect(html).toContain("%2Fbrand-logos%2F710-labs.webp")
  expect(html).toContain('alt=""')
  expect(html).toContain(">710 Labs</span>")
  expect(html).toContain('loading="lazy"')
  expect(html).toContain("object-contain")
  expect(html).not.toContain("preload")
  expect(html).not.toContain("priority")
})

it("replaces the initial with the decorative image when the detail heading already carries the name", () => {
  const html = renderToStaticMarkup(<BrandMark slug="710-labs" wordmark={<span aria-hidden>7</span>} />)
  expect(html).toContain("%2Fbrand-logos%2F710-labs.webp")
  expect(html).not.toContain(">7</span>")
})
