// Lifecycle email settings: defaults, limits and the validator for the admin save route (pure, unit tested).

export type LifecycleSettings = {
  recovery_reconcile_failed?: boolean
  recovery_checked_at?: Date | string | null
  key: string
  abandoned_enabled: boolean
  abandoned_enabled_at: Date | string | null
  abandoned_first_delay_hours: number
  abandoned_second_delay_hours: number
  abandoned_require_opt_in: boolean
  welcome_enabled: boolean
  welcome_coupon_code: string | null
  cashapp_reminder_enabled: boolean
  cashapp_reminder_hours_before: number
  reorder_reminders_enabled: boolean
  /** Promotional email campaigns (store news). OFF until staff switch it on: nothing is sent while it is false. */
  campaigns_enabled: boolean
}

export const DEFAULT_LIFECYCLE_SETTINGS: Omit<LifecycleSettings, "key"> = {
  // Reorder reminders are marketing: OFF until the owner decides (owner decision E3). Only confirmed subscribers.
  reorder_reminders_enabled: false,
  // OFF until the owner confirms (docs/owner-decisions.md).
  abandoned_enabled: false,
  abandoned_enabled_at: null,
  abandoned_first_delay_hours: 24,
  abandoned_second_delay_hours: 72,
  // Default audience: only people who confirmed marketing email (and whose cart holds a valid signed 21+ record).
  // A setting can widen it, but only after counsel confirms (docs/owner-decisions.md E2).
  abandoned_require_opt_in: true,
  welcome_enabled: true,
  welcome_coupon_code: null,
  cashapp_reminder_enabled: true,
  cashapp_reminder_hours_before: 24,
  campaigns_enabled: false,
}

/** The settings an admin sees (no row bookkeeping). */
export function publicSettings(s: LifecycleSettings): Omit<LifecycleSettings, "key"> {
  return {
    abandoned_enabled: s.abandoned_enabled,
    abandoned_enabled_at: s.abandoned_enabled_at,
    abandoned_first_delay_hours: s.abandoned_first_delay_hours,
    abandoned_second_delay_hours: s.abandoned_second_delay_hours,
    abandoned_require_opt_in: s.abandoned_require_opt_in,
    welcome_enabled: s.welcome_enabled,
    welcome_coupon_code: s.welcome_coupon_code,
    cashapp_reminder_enabled: s.cashapp_reminder_enabled,
    cashapp_reminder_hours_before: s.cashapp_reminder_hours_before,
    reorder_reminders_enabled: s.reorder_reminders_enabled,
    campaigns_enabled: s.campaigns_enabled,
  }
}

export const LIMITS = {
  /** A reminder earlier than this feels like pressure and catches people still shopping. */
  firstDelayMin: 4,
  firstDelayMax: 168,
  /** The second reminder must come at least this many hours after the first delay. */
  gapMin: 12,
  secondDelayMax: 336,
  cashAppHoursBeforeMin: 2,
  cashAppHoursBeforeMax: 72,
} as const

const COUPON_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/

export type SettingsPatch = Partial<
  Pick<
    LifecycleSettings,
    | "abandoned_enabled"
    | "abandoned_first_delay_hours"
    | "abandoned_second_delay_hours"
    | "abandoned_require_opt_in"
    | "welcome_enabled"
    | "welcome_coupon_code"
    | "cashapp_reminder_enabled"
    | "cashapp_reminder_hours_before"
    | "reorder_reminders_enabled"
    | "campaigns_enabled"
  >
>

export type SettingsValidation = { ok: true; patch: SettingsPatch } | { ok: false; errors: string[] }

const isBool = (v: unknown): v is boolean => typeof v === "boolean"
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v)

/**
 * Validates a partial settings body against the current settings. Unknown keys are ignored; wrong types and
 * out-of-range values are errors (never silently clamped).
 */
export function validateSettingsPatch(
  body: unknown,
  current: Pick<LifecycleSettings, "abandoned_first_delay_hours" | "abandoned_second_delay_hours">
): SettingsValidation {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>
  const errors: string[] = []
  const patch: SettingsPatch = {}

  for (const key of [
    "abandoned_enabled",
    "abandoned_require_opt_in",
    "welcome_enabled",
    "cashapp_reminder_enabled",
    "reorder_reminders_enabled",
    "campaigns_enabled",
  ] as const) {
    if (input[key] !== undefined) {
      if (isBool(input[key])) {
        patch[key] = input[key] as boolean
      } else {
        errors.push(`${key} must be true or false`)
      }
    }
  }

  if (input.abandoned_first_delay_hours !== undefined) {
    const v = input.abandoned_first_delay_hours
    if (isInt(v) && v >= LIMITS.firstDelayMin && v <= LIMITS.firstDelayMax) {
      patch.abandoned_first_delay_hours = v
    } else {
      errors.push(`abandoned_first_delay_hours must be a whole number from ${LIMITS.firstDelayMin} to ${LIMITS.firstDelayMax}`)
    }
  }
  if (input.abandoned_second_delay_hours !== undefined) {
    const v = input.abandoned_second_delay_hours
    if (isInt(v) && v <= LIMITS.secondDelayMax) {
      patch.abandoned_second_delay_hours = v
    } else {
      errors.push(`abandoned_second_delay_hours must be a whole number up to ${LIMITS.secondDelayMax}`)
    }
  }
  const first = patch.abandoned_first_delay_hours ?? current.abandoned_first_delay_hours
  const second = patch.abandoned_second_delay_hours ?? current.abandoned_second_delay_hours
  if (second < first + LIMITS.gapMin) {
    errors.push(`the second reminder must come at least ${LIMITS.gapMin} hours after the first`)
  }

  if (input.cashapp_reminder_hours_before !== undefined) {
    const v = input.cashapp_reminder_hours_before
    if (isInt(v) && v >= LIMITS.cashAppHoursBeforeMin && v <= LIMITS.cashAppHoursBeforeMax) {
      patch.cashapp_reminder_hours_before = v
    } else {
      errors.push(
        `cashapp_reminder_hours_before must be a whole number from ${LIMITS.cashAppHoursBeforeMin} to ${LIMITS.cashAppHoursBeforeMax}`
      )
    }
  }

  if (input.welcome_coupon_code !== undefined) {
    const v = input.welcome_coupon_code
    if (v === null || (typeof v === "string" && v.trim() === "")) {
      patch.welcome_coupon_code = null
    } else if (typeof v === "string" && COUPON_RE.test(v.trim())) {
      patch.welcome_coupon_code = v.trim()
    } else {
      errors.push("welcome_coupon_code must be 3 to 32 letters, digits, dashes or underscores")
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, patch }
}
