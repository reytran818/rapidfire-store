import { z } from "@medusajs/framework/zod"

export const DELIVERY_TIME_ZONE = "America/Los_Angeles"
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const date = new Date(`${v}T12:00:00Z`)
    return (
      Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === v
    )
  })
const hours = z
  .object({ open: time, close: time })
  .strict()
  .refine((v) => v.close > v.open, "Closing time must follow opening time")
export const deliverySettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    areas: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(80),
            zips: z
              .array(z.string().regex(/^\d{5}$/))
              .min(1)
              .max(2000),
          })
          .strict(),
      )
      .max(100)
      .default([]),
    outside_message: z
      .string()
      .trim()
      .max(400)
      .default("This ZIP code is outside the delivery area."),
    hours: z.record(z.string().regex(/^[0-6]$/), hours).default({}),
    window_minutes: z.number().int().min(15).max(240).default(60),
    lead_minutes: z.number().int().min(0).max(10080).default(60),
    cutoff: time.default("00:00"),
    capacity: z.number().int().min(1).max(10000).default(1),
    days_ahead: z.number().int().min(1).max(60).default(7),
    closed_dates: z.array(day).max(730).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.enabled && (!v.areas.length || !Object.keys(v.hours).length)) {
      ctx.addIssue({
        code: "custom",
        message:
          "Add delivery areas and opening hours before enabling delivery windows",
      })
    }
  })
export type DeliverySettings = z.infer<typeof deliverySettingsSchema>
export type DeliveryWindow = {
  start: string
  end: string
  day: string
  label: string
}
export type HoldView = DeliveryWindow & {
  cart_id: string
  zip: string
  expires_at: string | Date | null
  released_at: unknown
}

const localFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: DELIVERY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})
function localParts(date: Date) {
  const p = Object.fromEntries(
    localFormatter.formatToParts(date).map((p) => [p.type, p.value]),
  )
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}
export function normalizeZip(zip: unknown): string | null {
  return typeof zip === "string" && /^\d{5}(?:-\d{4})?$/.test(zip.trim())
    ? zip.trim().slice(0, 5)
    : null
}
export function areaFor(settings: DeliverySettings, zip: string | null) {
  return zip ? (settings.areas.find((a) => a.zips.includes(zip)) ?? null) : null
}
function minutes(time: string) {
  const [h, m] = time.split(":").map(Number)
  return h * 60 + m
}
// Match both possible LA offsets. Gaps return null; repeated times use the first
// occurrence consistently. Windows follow wall-clock boundaries, including DST.
function instant(day: string, minute: number): Date | null {
  const clock = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`
  for (const offset of [7, 8]) {
    const date = new Date(
      Date.parse(`${day}T00:00:00Z`) + (minute + offset * 60) * 60_000,
    )
    const local = localParts(date)
    if (local.day === day && local.time === clock) return date
  }
  return null
}
const labelDate = new Intl.DateTimeFormat("en-US", {
  timeZone: DELIVERY_TIME_ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
})
const labelTime = new Intl.DateTimeFormat("en-US", {
  timeZone: DELIVERY_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
})
export function windowLabel(start: string | Date, end: string | Date): string {
  return `${labelDate.format(new Date(start))}, ${labelTime.format(new Date(start))} to ${labelTime.format(new Date(end))}`
}
export function generateWindows(
  settings: DeliverySettings,
  zip: string,
  now = new Date(),
): DeliveryWindow[] {
  if (!settings.enabled || !areaFor(settings, normalizeZip(zip))) return []
  const today = localParts(now)
  const out: DeliveryWindow[] = []
  for (let i = 0; i < settings.days_ahead; i++) {
    const date = new Date(Date.parse(`${today.day}T12:00:00Z`) + i * 86400_000)
    const day = date.toISOString().slice(0, 10)
    if (
      settings.closed_dates.includes(day) ||
      (i === 0 && today.time >= settings.cutoff)
    )
      continue
    const hours = settings.hours[String(date.getUTCDay())]
    if (!hours) continue
    for (
      let m = minutes(hours.open);
      m + settings.window_minutes <= minutes(hours.close);
      m += settings.window_minutes
    ) {
      const start = instant(day, m)
      const end = instant(day, m + settings.window_minutes)
      if (
        !start ||
        !end ||
        start <= now ||
        start.getTime() < now.getTime() + settings.lead_minutes * 60_000
      )
        continue
      out.push({
        start: start.toISOString(),
        end: end.toISOString(),
        day,
        label: windowLabel(start, end),
      })
    }
  }
  return out
}
export function windowProblem(
  settings: DeliverySettings,
  cartId: string,
  zip: string,
  hold: HoldView | null,
  used: number,
  now = new Date(),
): string | null {
  if (!settings.enabled) return null
  const normalized = normalizeZip(zip)
  if (!areaFor(settings, normalized))
    return (
      settings.outside_message || "This ZIP code is outside the delivery area."
    )
  if (!hold) return "Choose a delivery window before payment."
  if (hold.cart_id !== cartId)
    return "This delivery hold belongs to another cart."
  if (hold.released_at || (hold.expires_at && new Date(hold.expires_at) <= now))
    return "Your delivery hold expired. Choose a window again."
  if (
    hold.zip !== normalized ||
    !generateWindows(settings, zip, now).some(
      (w) => w.start === hold.start && w.end === hold.end,
    )
  )
    return "That delivery window is no longer available. Choose another window."
  if (used > settings.capacity)
    return "That delivery window is full. Choose another window."
  return null
}
