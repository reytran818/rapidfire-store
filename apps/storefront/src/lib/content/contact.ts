// Contact channels (parity M19). Every channel comes from the server environment and none is shown when unset or
// invalid, so the footer and the Help page never advertise a number nobody answers. Values are the owner's
// (docs/owner-decisions.md "Contact channels"); nothing here is a default.
//
//   CONTACT_PHONE      +14155550100        voice, shown as a tel: link
//   CONTACT_SMS        +14155550100        text messages, an sms: link
//   CONTACT_EMAIL      help@example.com    a mailto: link
//   CONTACT_TELEGRAM   username (5-32 letters, digits, underscore) -> https://t.me/<username>
//   CONTACT_WHATSAPP   +14155550100        -> https://wa.me/<digits>
//   CONTACT_SIGNAL     a https://signal.me/ link (Signal usernames and phone links both use that host)
//   CONTACT_HOURS      free text, at most 120 characters, shown beside the channels ("Mon to Fri, 11 to 8 ET")

export type ContactChannel = {
  id: "phone" | "sms" | "email" | "telegram" | "whatsapp" | "signal"
  label: string
  /** What the shopper reads: the number, address or handle. */
  display: string
  href: string
}

export type ContactInfo = { channels: ContactChannel[]; hours: string | null }

const get = (env: Record<string, string | undefined>, key: string) => (env[key] ?? "").trim()

const phone = (raw: string): { e164: string; display: string } | null => {
  const digits = raw.replace(/[^\d+]/g, "")
  const m = digits.match(/^\+?(\d{10,15})$/)
  if (!m) return null
  const e164 = `+${m[1]}`
  // US numbers read nicely; everything else is shown as given.
  const us = m[1].match(/^1?(\d{3})(\d{3})(\d{4})$/)
  return { e164, display: us && m[1].length <= 11 ? `(${us[1]}) ${us[2]}-${us[3]}` : e164 }
}

export function parseContact(env: Record<string, string | undefined> = process.env): ContactInfo {
  const channels: ContactChannel[] = []

  const ph = phone(get(env, "CONTACT_PHONE"))
  if (ph) channels.push({ id: "phone", label: "Call", display: ph.display, href: `tel:${ph.e164}` })

  const sms = phone(get(env, "CONTACT_SMS"))
  if (sms) channels.push({ id: "sms", label: "Text", display: sms.display, href: `sms:${sms.e164}` })

  const email = get(env, "CONTACT_EMAIL")
  if (/^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[A-Za-z]{2,}$/.test(email) && email.length <= 120) {
    channels.push({ id: "email", label: "Email", display: email, href: `mailto:${email}` })
  }

  const tg = get(env, "CONTACT_TELEGRAM").replace(/^@/, "")
  if (/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(tg)) {
    channels.push({ id: "telegram", label: "Telegram", display: `@${tg}`, href: `https://t.me/${tg}` })
  }

  const wa = phone(get(env, "CONTACT_WHATSAPP"))
  if (wa) {
    channels.push({ id: "whatsapp", label: "WhatsApp", display: wa.display, href: `https://wa.me/${wa.e164.slice(1)}` })
  }

  const signal = get(env, "CONTACT_SIGNAL")
  if (/^https:\/\/signal\.me\/#[A-Za-z0-9/_+=.%-]{3,200}$/.test(signal)) {
    channels.push({ id: "signal", label: "Signal", display: "Message on Signal", href: signal })
  }

  const hours = get(env, "CONTACT_HOURS").replace(/\s+/g, " ").slice(0, 120)
  return { channels, hours: hours || null }
}
