// Owner-supplied text. Nothing in the content files invents a claim, a licence number, a delivery area, hours or a
// price: where the store's owner (or counsel, for legal pages) must write something, the content holds a
// `placeholder(...)` block instead. A placeholder renders as a visible "PLACEHOLDER" box on the page and never
// reaches structured data. `hasPlaceholder` is how a page decides to stay out of search results and the sitemap
// until the text is real.

export type Block =
  | { kind: "p"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "placeholder"; note: string }
  | { kind: "link"; href: string; label: string }

export const p = (text: string): Block => ({ kind: "p", text })
export const list = (items: string[]): Block => ({ kind: "list", items })
export const link = (href: string, label: string): Block => ({ kind: "link", href, label })
/** `note` says what the owner (or counsel) must supply; it is shown on the page. */
export const placeholder = (note: string): Block => ({ kind: "placeholder", note })

export type Section = { id: string; heading: string; blocks: Block[] }

export const hasPlaceholder = (blocks: Block[]): boolean => blocks.some((b) => b.kind === "placeholder")
export const sectionsHavePlaceholder = (sections: Section[]): boolean => sections.some((s) => hasPlaceholder(s.blocks))
/** How many placeholders are left, for the owner's checklist. */
export const placeholderCount = (sections: Section[]): number =>
  sections.reduce((n, s) => n + s.blocks.filter((b) => b.kind === "placeholder").length, 0)
