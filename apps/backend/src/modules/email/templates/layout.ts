// Shared layout for every Rapid Fire email. Typed HTML + plain-text builders with no
// dependencies: each email is described once as a list of blocks and rendered to BOTH a
// table-based, single-column HTML document (fluid below 600px, so it reads on a phone)
// and a plain-text part. No images, no tracking pixels and no tracked links: every link
// goes straight to the storefront or the admin.

export const BRAND = {
  name: "Rapid Fire",
  magenta: "#D1499B",
  // Magenta darkened until it reads on white at body size (WCAG AA).
  magentaText: "#A3286F",
  black: "#000000",
  ink: "#111111",
  muted: "#555555",
  line: "#E4E4E4",
  paper: "#F4F4F4",
  white: "#FFFFFF",
} as const

export type Brand = {
  storefrontUrl: string
  complianceFooter: string
  /** Reply-to / support address, when one is configured. */
  supportEmail: string | null
}

export type RenderedEmail = {
  subject: string
  preheader: string
  html: string
  text: string
  /**
   * Extra message headers for providers that support them (Resend does; the official SendGrid provider
   * ignores them). Set for marketing mail: RFC 8058 List-Unsubscribe and List-Unsubscribe-Post.
   */
  headers?: Record<string, string>
}

/** Footer block of non-transactional mail (reminders, offers): why the recipient got it and how to stop it. */
export type MarketingFooter = {
  reason: string
  /** A page that unsubscribes with one button (no login). */
  unsubscribeUrl: string
  /** RFC 8058 one-click endpoint that accepts POST (List-Unsubscribe header). */
  oneClickUrl: string
  /** Email preferences page in the account (for account holders). */
  preferencesUrl: string | null
  /** The business's postal address (CAN-SPAM). */
  postalAddress: string
}

export type LineItemView = {
  title: string
  variant: string | null
  quantity: number
  unitPrice: string
  total: string
}

export type Block =
  | { type: "p"; text: string; muted?: boolean }
  | { type: "button"; label: string; url: string }
  | { type: "rows"; title?: string; rows: Array<[string, string]> }
  | { type: "items"; items: LineItemView[]; totals: Array<[string, string]> }
  | { type: "notice"; title?: string; lines: string[] }
  | { type: "list"; title?: string; items: string[] }
  | { type: "link"; label: string; url: string }

export type EmailDocument = {
  subject: string
  preheader: string
  heading: string
  blocks: Block[]
  /** Present only on non-transactional mail; replaces the "account or order" footer line. */
  marketing?: MarketingFooter
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/** Single-line text for subjects and headings (no CR/LF header injection). */
export function oneLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim()
}

/** Only http(s) URLs are ever linked; anything else renders as plain text. */
export function safeUrl(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null
  } catch {
    return null
  }
}

function paragraphHtml(text: string, muted = false): string {
  const color = muted ? BRAND.muted : BRAND.ink
  const size = muted ? "14px" : "16px"
  return `<p style="margin:0 0 16px 0;font-size:${size};line-height:1.55;color:${color};">${esc(text).replace(/\n/g, "<br>")}</p>`
}

function buttonHtml(label: string, url: string): string {
  const href = safeUrl(url)
  if (!href) {
    return paragraphHtml(`${label}: ${url}`)
  }
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:8px 0 20px 0;"><tr>` +
    `<td align="center" bgcolor="${BRAND.magenta}" style="border-radius:8px;background:${BRAND.magenta};">` +
    `<a href="${esc(href)}" style="display:block;padding:16px 24px;font-family:${FONT};font-size:18px;font-weight:700;` +
    `line-height:1.2;color:${BRAND.black};text-decoration:none;border-radius:8px;">${esc(label)}</a>` +
    `</td></tr></table>`
  )
}

function linkHtml(label: string, url: string): string {
  const href = safeUrl(url)
  const shown = href
    ? `<a href="${esc(href)}" style="color:${BRAND.magentaText};word-break:break-all;">${esc(href)}</a>`
    : esc(url)
  return `<p style="margin:0 0 16px 0;font-size:14px;line-height:1.55;color:${BRAND.muted};">${esc(label)}<br>${shown}</p>`
}

function rowsHtml(title: string | undefined, rows: Array<[string, string]>): string {
  const head = title
    ? `<p style="margin:0 0 8px 0;font-size:13px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${BRAND.muted};">${esc(title)}</p>`
    : ""
  const body = rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 12px 6px 0;font-size:15px;line-height:1.4;color:${BRAND.muted};vertical-align:top;">${esc(k)}</td>` +
        `<td align="right" style="padding:6px 0;font-size:15px;line-height:1.4;color:${BRAND.ink};font-weight:600;vertical-align:top;word-break:break-word;">${esc(v)}</td></tr>`
    )
    .join("")
  return (
    head +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px 0;">${body}</table>`
  )
}

function itemsHtml(items: LineItemView[], totals: Array<[string, string]>): string {
  const lines = items
    .map(
      (item) =>
        `<tr><td style="padding:10px 12px 10px 0;border-bottom:1px solid ${BRAND.line};font-size:15px;line-height:1.4;color:${BRAND.ink};vertical-align:top;">` +
        `<strong>${esc(item.title)}</strong>` +
        (item.variant ? `<br><span style="color:${BRAND.muted};">${esc(item.variant)}</span>` : "") +
        `<br><span style="color:${BRAND.muted};">${esc(item.quantity)} x ${esc(item.unitPrice)}</span></td>` +
        `<td align="right" style="padding:10px 0;border-bottom:1px solid ${BRAND.line};font-size:15px;font-weight:600;color:${BRAND.ink};vertical-align:top;white-space:nowrap;">${esc(item.total)}</td></tr>`
    )
    .join("")
  const sums = totals
    .map(([k, v], i) => {
      const last = i === totals.length - 1
      const weight = last ? "700" : "400"
      const size = last ? "17px" : "15px"
      return (
        `<tr><td style="padding:6px 12px 0 0;font-size:${size};font-weight:${weight};color:${BRAND.ink};">${esc(k)}</td>` +
        `<td align="right" style="padding:6px 0 0 0;font-size:${size};font-weight:${weight};color:${BRAND.ink};white-space:nowrap;">${esc(v)}</td></tr>`
      )
    })
    .join("")
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px 0;">${lines}${sums}</table>`
  )
}

function noticeHtml(title: string | undefined, lines: string[]): string {
  const head = title
    ? `<p style="margin:0 0 8px 0;font-size:16px;font-weight:700;color:${BRAND.ink};">${esc(title)}</p>`
    : ""
  const body = lines
    .map((l) => `<p style="margin:0 0 8px 0;font-size:15px;line-height:1.5;color:${BRAND.ink};">${esc(l)}</p>`)
    .join("")
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px 0;">` +
    `<tr><td style="padding:14px 16px;background:${BRAND.paper};border-left:4px solid ${BRAND.magenta};border-radius:4px;">${head}${body}</td></tr></table>`
  )
}

function listHtml(title: string | undefined, items: string[]): string {
  const head = title
    ? `<p style="margin:0 0 8px 0;font-size:16px;font-weight:700;color:${BRAND.ink};">${esc(title)}</p>`
    : ""
  const lis = items
    .map((i) => `<li style="margin:0 0 6px 0;font-size:15px;line-height:1.5;color:${BRAND.ink};">${esc(i)}</li>`)
    .join("")
  return `${head}<ul style="margin:0 0 20px 0;padding:0 0 0 20px;">${lis}</ul>`
}

function blockHtml(block: Block): string {
  switch (block.type) {
    case "p":
      return paragraphHtml(block.text, block.muted)
    case "button":
      return buttonHtml(block.label, block.url)
    case "rows":
      return rowsHtml(block.title, block.rows)
    case "items":
      return itemsHtml(block.items, block.totals)
    case "notice":
      return noticeHtml(block.title, block.lines)
    case "list":
      return listHtml(block.title, block.items)
    case "link":
      return linkHtml(block.label, block.url)
  }
}

function blockText(block: Block): string {
  switch (block.type) {
    case "p":
      return block.text
    case "button":
      return `${block.label}:\n${block.url}`
    case "link":
      return `${block.label}\n${block.url}`
    case "rows":
      return [block.title ? block.title.toUpperCase() : null, ...block.rows.map(([k, v]) => `${k}: ${v}`)]
        .filter(Boolean)
        .join("\n")
    case "items": {
      const lines = block.items.map(
        (i) =>
          `- ${i.title}${i.variant ? ` (${i.variant})` : ""}  ${i.quantity} x ${i.unitPrice} = ${i.total}`
      )
      return [...lines, "", ...block.totals.map(([k, v]) => `${k}: ${v}`)].join("\n")
    }
    case "notice":
      return [block.title, ...block.lines].filter(Boolean).join("\n")
    case "list":
      return [block.title, ...block.items.map((i) => `- ${i}`)].filter(Boolean).join("\n")
  }
}

/** Printed first in the footer of every reminder or promotional message. */
export const ADVERTISEMENT_LINE = "This is an advertisement from Rapid Fire."

export function footerLines(brand: Brand, marketing?: MarketingFooter): string[] {
  if (marketing) {
    // The advertisement label, who sent it and where (physical address), why you got it, then the compliance text.
    return [ADVERTISEMENT_LINE, marketing.reason, `Rapid Fire, ${marketing.postalAddress}`, brand.complianceFooter]
  }
  return [
    "You are receiving this message because of activity on your Rapid Fire account or order.",
    brand.complianceFooter,
  ]
}

/** RFC 8058 headers: the mail client's unsubscribe button POSTs to the https URL, no page, no login. */
export function unsubscribeHeaders(marketing: MarketingFooter): Record<string, string> {
  return {
    "List-Unsubscribe": `<${marketing.oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  }
}

export function renderDocument(doc: EmailDocument, brand: Brand): RenderedEmail {
  const subject = oneLine(doc.subject)
  const preheader = oneLine(doc.preheader)
  const body = doc.blocks.map(blockHtml).join("\n")
  const shop = safeUrl(`${brand.storefrontUrl}/us`)
  const account = safeUrl(`${brand.storefrontUrl}/us/account`)
  const footer = footerLines(brand, doc.marketing)
  const unsub = doc.marketing ? safeUrl(doc.marketing.unsubscribeUrl) : null
  const prefs = doc.marketing?.preferencesUrl ? safeUrl(doc.marketing.preferencesUrl) : null
  const unsubHtml = doc.marketing
    ? `<p style="margin:0 0 10px 0;font-size:13px;line-height:1.5;color:${BRAND.muted};">${
        unsub ? `<a href="${esc(unsub)}" style="color:${BRAND.magentaText};">Unsubscribe</a>` : "Unsubscribe"
      }${prefs ? ` &middot; <a href="${esc(prefs)}" style="color:${BRAND.magentaText};">Email preferences</a>` : ""}</p>`
    : ""

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light">
<meta name="x-apple-disable-message-reformatting">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.paper};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(preheader)}</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:${BRAND.paper};">
<tr><td align="center" style="padding:16px 12px;font-family:${FONT};">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;max-width:600px;background:${BRAND.white};border-radius:12px;overflow:hidden;">
<tr><td style="background:${BRAND.black};padding:20px 24px;border-bottom:4px solid ${BRAND.magenta};font-family:${FONT};">
<span style="font-size:22px;font-weight:800;letter-spacing:0.14em;text-transform:uppercase;color:${BRAND.white};">Rapid <span style="color:${BRAND.magenta};">Fire</span></span>
</td></tr>
<tr><td style="padding:28px 24px 8px 24px;font-family:${FONT};">
<h1 style="margin:0 0 16px 0;font-size:24px;line-height:1.25;font-weight:800;color:${BRAND.black};">${esc(doc.heading)}</h1>
${body}
</td></tr>
<tr><td style="padding:16px 24px 28px 24px;border-top:1px solid ${BRAND.line};font-family:${FONT};">
<p style="margin:0 0 10px 0;font-size:13px;line-height:1.5;color:${BRAND.muted};">${
    shop ? `<a href="${esc(shop)}" style="color:${BRAND.magentaText};">Shop</a>` : "Shop"
  } &middot; ${
    account ? `<a href="${esc(account)}" style="color:${BRAND.magentaText};">Your account</a>` : "Your account"
  }</p>
${unsubHtml}
${footer.map((l) => `<p style="margin:0 0 8px 0;font-size:12px;line-height:1.5;color:${BRAND.muted};">${esc(l)}</p>`).join("\n")}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`

  const text = [
    "RAPID FIRE",
    "",
    doc.heading,
    "",
    doc.blocks.map(blockText).join("\n\n"),
    "",
    "--",
    shop ? `Shop: ${shop}` : "",
    account ? `Your account: ${account}` : "",
    ...(doc.marketing
      ? [`Unsubscribe: ${doc.marketing.unsubscribeUrl}`, prefs ? `Email preferences: ${prefs}` : ""]
      : []),
    "",
    ...footer,
  ]
    .filter((line, i, all) => !(line === "" && all[i - 1] === ""))
    .join("\n")
    .trim()

  return {
    subject,
    preheader,
    html,
    text: text + "\n",
    ...(doc.marketing ? { headers: unsubscribeHeaders(doc.marketing) } : {}),
  }
}
