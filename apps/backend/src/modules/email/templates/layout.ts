// One block list feeds the HTML and plain-text parts. No tracking or third-party assets.
export const BRAND = {
  name: "Rapid Fire",
  magenta: "#D1499B",
  // Magenta darkened until it reads on white at body size (WCAG AA).
  action: "#BC3386",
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
  /**
   * Wording staff set for this email in Admin > Shop settings (already checked: plain text, short, only the listed
   * placeholders). `values` fills the placeholders. renderTemplate sets it per template; nothing else does.
   */
  copy?: { subject?: string; intro?: string; values: Record<string, string> }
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

type Artwork = "receipt" | "parcel" | "door" | "lock" | "letter" | "cart"
type Stage = "Confirmed" | "Awaiting payment" | "Payment received" | "On the way" | "Part shipped" |
  "Window changed" | "Out for delivery" | "Delivered" | "Part delivered" | "Cancelled" | "Partial refund" | "Full refund"

export type EmailDocument = {
  /** Compact staff layout by default. Customer mail can art-direct a two-line heading. */
  hero?: { section?: string; art?: Artwork; lines?: [string, string] }
  order?: { number: string; stage: Stage }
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

const TABLE = '<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"'
const FIXED = TABLE + ' style="table-layout:fixed;width:100%">'
const WRAP = "word-wrap:break-word;overflow-wrap:anywhere;"
const MONO = "'SFMono-Regular',Consolas,'Liberation Mono',monospace"
const labelStyle = `font-family:${FONT};font-size:13px;line-height:18px;font-weight:700;letter-spacing:1.1px;text-transform:uppercase;`

function sectionTitle(title?: string): string {
  return title ? `<h2 class="muted" style="margin:0 0 6px;color:${BRAND.muted};${labelStyle}">${esc(title)}</h2>` : ""
}

function paragraphHtml(text: string, muted = false): string {
  const style = muted ? "font-size:14px;line-height:21px;color:#555555;" : "font-size:16px;line-height:24px;color:#111111;"
  return `<p class="${muted ? "muted" : "ink"}" style="margin:0 0 18px;${style}${WRAP}">${esc(text).replace(/\n/g, "<br>")}</p>`
}

function buttonHtml(label: string, url: string): string {
  const href = safeUrl(url)
  if (!href) return paragraphHtml(`${label}: ${url}`)
  // Word ignores link padding. Give it a fixed, clickable shape inside the 600px desktop wrapper.
  return `<div style="margin:0 0 20px;text-align:center">
<!--[if mso]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${esc(href)}" style="height:52px;width:528px;v-text-anchor:middle" stroked="f" fillcolor="${BRAND.action}"><w:anchorlock/><center style="color:#FFFFFF;font-family:Arial,sans-serif;font-size:17px;font-weight:bold">${esc(label)}</center></v:rect><![endif]-->
<!--[if !mso]><!-->
${TABLE} style="mso-hide:all"><tr><td align="center" bgcolor="${BRAND.action}">
<a class="primary" href="${esc(href)}" style="display:block;background-color:${BRAND.action};color:#FFFFFF;padding:15px 10px;font-family:${FONT};font-size:17px;line-height:22px;font-weight:700;text-decoration:none">${esc(label)}</a>
</td></tr></table><!--<![endif]--></div>`
}

function linkHtml(label: string, url: string): string {
  const href = safeUrl(url)
  const shown = href
    ? `<a class="link" href="${esc(href)}" style="display:block;padding:12px 0;color:${BRAND.magentaText};word-break:break-all;text-decoration:underline">${esc(href)}</a>`
    : `<br>${esc(url)}`
  return `<p class="muted" style="margin:0 0 8px;font-size:14px;line-height:21px;color:${BRAND.muted}">${esc(label)}${shown}</p>`
}

function rowsHtml(title: string | undefined, rows: Array<[string, string]>): string {
  if (!rows.length) return ""
  const cell = `font-size:15px;line-height:21px;vertical-align:top;${WRAP}`
  const body = rows.map(([k, v]) =>
    `<tr><td width="38%" class="muted" style="${cell}padding:5px 8px 5px 0;color:${BRAND.muted}">${esc(k)}</td>` +
    `<td align="right" class="ink" style="${cell}padding:5px 0;color:${BRAND.ink};font-weight:700">${esc(v)}</td></tr>`
  ).join("")
  return `<div style="margin:0 0 18px">${sectionTitle(title)}${FIXED}${body}</table></div>`
}

function itemsHtml(items: LineItemView[], totals: Array<[string, string]>): string {
  const row = `padding:12px 0;border-top:1px solid ${BRAND.line};vertical-align:top;${WRAP}`
  const lines = items.map((item) =>
    `<tr><td width="67%" class="hairline" style="${row}font-size:16px;line-height:22px"><strong>${esc(item.title)}</strong>` +
    `<br><span class="muted" style="font-size:14px;color:${BRAND.muted}">` +
    (item.variant ? `${esc(item.variant)} &nbsp;/&nbsp; ` : "") +
    `${esc(item.quantity)} x ${esc(item.unitPrice)}</span></td>` +
    `<td align="right" class="hairline" style="${row}font-family:${MONO};font-size:15px;line-height:22px;font-weight:700">${esc(item.total)}</td></tr>`
  ).join("")
  const sums = totals.map(([k, v], i) => {
    const last = i === totals.length - 1
    const style = last
      ? `padding:14px 0 0;border-top:2px solid ${BRAND.magenta};font-size:18px;font-weight:700;`
      : `padding:0 0 10px;font-size:15px;`
    return `<tr><td width="63%" style="${style}">${esc(k)}</td>` +
      `<td align="right" style="${style}font-family:${MONO};${WRAP}">${esc(v)}</td></tr>`
  }).join("")
  return `<div style="margin:0 0 24px">${sectionTitle("Items")}${FIXED}${lines}</table>` +
    `<div class="hairline" style="border-top:1px solid ${BRAND.line};padding-top:14px">${FIXED}${sums}</table></div></div>`
}

function noticeHtml(title: string | undefined, lines: string[]): string {
  const body = lines.map((line) => esc(line)).join("<br>")
  return `${FIXED}<tr><td class="note" bgcolor="${BRAND.paper}" style="padding:16px;border-left:4px solid ${BRAND.magenta};font-size:15px;line-height:23px;${WRAP}">` +
    (title ? `<h2 style="margin:0 0 5px;font-size:17px;line-height:22px">${esc(title)}</h2>` : "") +
    `${body}</td></tr><tr><td height="18" style="font-size:1px;line-height:18px">&nbsp;</td></tr></table>`
}

function listHtml(title: string | undefined, items: string[]): string {
  if (!items.length) return ""
  const lines = items.map((item) => `<li style="margin:0 0 6px">${esc(item)}</li>`).join("")
  return `${sectionTitle(title)}<ul style="margin:0 0 20px;padding:0 0 0 20px;font-size:15px;line-height:22px">${lines}</ul>`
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

export function footerLines(brand: Brand, marketing?: MarketingFooter, staff = false): string[] {
  if (marketing) {
    // The advertisement label, who sent it and where (physical address), why you got it, then the compliance text.
    return [ADVERTISEMENT_LINE, marketing.reason, `Rapid Fire, ${marketing.postalAddress}`, brand.complianceFooter]
  }
  if (staff) return ["This is a work message for Rapid Fire staff.", brand.complianceFooter]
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

// Images are decorative. Only fixed assets can be requested from the configured shop.
function picture(brand: Brand, name: Artwork | "rf", size: number): string {
  const base = safeUrl(brand.storefrontUrl)
  if (!base) return ""
  const url = new URL(base)
  if (url.username || url.password || url.search || url.hash) return ""
  return `<img src="${esc(url.origin)}/brand/email/${name}.png" width="${size}" height="${size}" alt="" style="display:inline-block;vertical-align:middle;border:0;width:${size}px;height:${size}px">`
}

// Show only the event we can substantiate. A payment or window change is not a shipment.
function progress(stage: Stage): string {
  const transit = ["Confirmed", "On the way", "Delivered"]
  const steps = transit.includes(stage) ? transit : ["Placed", stage]
  const current = steps.indexOf(stage)
  const cells = steps.map((label, i) => {
    const active = i === current
    const tone = active ? BRAND.magentaText : BRAND.muted
    const rule = i <= current ? BRAND.magenta : "#B9B9BF"
    return `<td valign="top" style="padding:0 2px">` +
      `<div ${active ? 'aria-current="step"' : ""} class="${active ? "link" : "muted"}" style="border-top:${active ? 5 : 2}px solid ${rule};padding-top:${active ? 7 : 10}px;font-size:13px;line-height:18px;font-weight:${active ? 700 : 400};color:${tone}">${esc(label)}</div></td>`
  }).join("")
  return `<div style="margin:0 0 23px">${FIXED}<tr>${cells}</tr></table></div>`
}

function masthead(doc: EmailDocument, brand: Brand): string {
  const hero = doc.hero
  const category = doc.order ? `Order #${doc.order.number}` : hero?.section ?? "Staff"
  const art = hero?.art ? picture(brand, hero.art, 96) : ""
  const logo = picture(brand, "rf", 36)
  const title = hero?.lines
    ? `${esc(hero.lines[0])}<br><span style="color:${BRAND.magenta}">${esc(hero.lines[1])}</span>`
    : esc(doc.heading)
  const size = hero ? "font-size:30px;line-height:32px;letter-spacing:-1px" : "font-size:26px;line-height:30px;letter-spacing:-0.5px"
  return `<tr><td bgcolor="${BRAND.black}" class="inset" style="padding:20px 20px 0;color:#FFFFFF;border-bottom:4px solid ${BRAND.magenta};font-family:${FONT}">
${FIXED}<tr>
<td width="148" style="font-size:20px;font-weight:800;letter-spacing:-0.8px;color:#FFFFFF">${logo} <span style="vertical-align:middle">Rapid Fire</span></td>
<td align="right" style="${labelStyle}color:#FFFFFF;${WRAP}">${esc(category)}</td>
</tr></table>
${FIXED}<tr>
<td valign="middle" style="padding:${hero ? "30px 0 32px" : "16px 0 20px"};${WRAP}">
<h1 class="${hero ? "display" : "compact"}" style="margin:0;color:#FFFFFF;font-family:${FONT};font-weight:800;text-wrap:balance;${size}">${title}</h1></td>
${art ? `<td width="96" valign="middle" class="art">${art}</td>` : ""}
</tr></table></td></tr>`
}

function footerLink(label: string, href: string | null): string {
  return href ? `<a class="link" href="${esc(href)}" style="display:inline-block;min-width:44px;padding:12px 0;margin-right:16px;font-size:14px;line-height:20px;font-weight:700;color:${BRAND.magentaText};text-decoration:underline">${esc(label)}</a>` : esc(label)
}

// Inline type fits a narrow inbox even if the client strips the style block.
const DESKTOP = `.inset{padding-left:36px!important;padding-right:36px!important}
.display{font-size:48px!important;line-height:49px!important;letter-spacing:-1.8px!important}`

/** Staff wording: a new subject and one extra opening line above the original content. Everything is plain text. */
function withStaffCopy(doc: EmailDocument, brand: Brand): EmailDocument {
  const copy = brand.copy
  if (!copy || (!copy.subject && !copy.intro)) return doc
  const fill = (text: string) => oneLine(text.replace(/\{([a-z_]+)\}/g, (_, name: string) => copy.values[name] ?? ""))
  const subject = copy.subject ? fill(copy.subject) : ""
  const intro = copy.intro ? fill(copy.intro) : ""
  return {
    ...doc,
    subject: subject || doc.subject,
    blocks: intro ? [{ type: "p", text: intro }, ...doc.blocks] : doc.blocks,
  }
}

export function renderDocument(original: EmailDocument, brand: Brand): RenderedEmail {
  const doc = withStaffCopy(original, brand)
  const subject = oneLine(doc.subject)
  const preheader = oneLine(doc.preheader)
  const body = doc.blocks.map(blockHtml).join("\n")
  const shop = safeUrl(`${brand.storefrontUrl}/us`)
  // The compact layout is staff mail; so is the admin variant of an account email.
  const staff = !doc.marketing && (!doc.hero || doc.hero.section === "Admin")
  const account = staff ? null : safeUrl(`${brand.storefrontUrl}/us/account`)
  const footer = footerLines(brand, doc.marketing, staff)
  const unsub = doc.marketing ? safeUrl(doc.marketing.unsubscribeUrl) : null
  const prefs = doc.marketing?.preferencesUrl ? safeUrl(doc.marketing.preferencesUrl) : null
  const unsubHtml = doc.marketing
    ? `<div>${footerLink("Unsubscribe", unsub)}${prefs ? footerLink("Email preferences", prefs) : ""}</div>`
    : ""

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="x-apple-disable-message-reformatting">
<title>${esc(subject)}</title>
<style>
@media screen and (min-width:561px){${DESKTOP}}
@media screen and (max-width:560px){
.outer{padding:0!important}
.display{font-size:34px!important;line-height:36px!important;letter-spacing:-1.3px!important}
.art{width:72px!important}.art img{width:72px!important;height:72px!important}
}
@media screen and (max-width:355px){
.display{font-size:30px!important;line-height:32px!important}.art{width:56px!important}.art img{width:56px!important;height:56px!important}
}
@media (prefers-color-scheme:dark){
.canvas{background-color:#101012!important}.page{background-color:#1D1D20!important}
.note{background-color:#303034!important}.ink,.page,.note{color:#FAFAFA!important}
.hairline{border-top-color:#454549!important}.muted{color:#C9C9CF!important}.link{color:#FF92CF!important}
}
</style>
<!--[if mso]><style>${DESKTOP}
img{width:36px!important;height:36px!important}.art img{width:96px!important;height:96px!important}
table,td,p,a,h1,h2{font-family:Arial,sans-serif!important}</style><![endif]-->
</head>
<body class="canvas" style="margin:0;padding:0;background-color:${BRAND.paper};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all">${esc(preheader)}</div>
<div role="main">
${TABLE} class="canvas" bgcolor="${BRAND.paper}"><tr><td class="outer" align="center" style="padding:24px 0">
<!--[if mso]><table role="presentation" width="600" align="center" border="0" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
${TABLE} class="page" bgcolor="#FFFFFF" style="width:100%;max-width:600px;table-layout:fixed;color:${BRAND.ink};font-family:${FONT};text-align:left">
${masthead(doc, brand)}
<tr><td class="inset" style="padding:${doc.hero ? 26 : 18}px 20px 6px;font-family:${FONT};${WRAP}">
${doc.order ? progress(doc.order.stage) : ""}
${body}
</td></tr>
<tr><td class="inset hairline" style="padding:6px 20px 20px;border-top:1px solid ${BRAND.line};font-family:${FONT};${WRAP}">
<div>${footerLink("Shop", shop)}${account ? footerLink("Your account", account) : ""}</div>
${unsubHtml}
${footer.map((line) => `<p class="muted" style="margin:6px 0 0;font-size:13px;line-height:19px;color:${BRAND.muted}">${esc(line)}</p>`).join("\n")}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</div>
</body></html>`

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
