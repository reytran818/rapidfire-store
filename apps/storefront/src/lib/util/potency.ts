import type { StrainProfile } from "@lib/util/strain"

/**
 * Lab data helpers. A potency number counts only when it is real: a percentage
 * above 0, or mg values with potency_unit "mg". Zero is the old import's
 * placeholder for "not entered", and `potency_level` ("High") is unverified,
 * so neither is ever shown.
 */

export type Potency = {
  mode: "percent" | "mg" | null
  thc: number | null
  cbd: number | null
  thcTotal: number | null
  cbdTotal: number | null
  totalCannabinoids: number | null
}

const positive = (n?: number | null) =>
  typeof n === "number" && n > 0 ? n : null

export function potencyOf(profile?: StrainProfile | null): Potency {
  const none: Potency = {
    mode: null,
    thc: null,
    cbd: null,
    thcTotal: null,
    cbdTotal: null,
    totalCannabinoids: null,
  }
  if (!profile) return none

  if (profile.potency_unit === "mg") {
    const thc = positive(profile.thc_mg_per_unit)
    const cbd = positive(profile.cbd_mg_per_unit)
    const thcTotal = positive(profile.thc_mg_total)
    const cbdTotal = positive(profile.cbd_mg_total)
    if (thc || cbd || thcTotal || cbdTotal) {
      return { mode: "mg", thc, cbd, thcTotal, cbdTotal, totalCannabinoids: null }
    }
    return none
  }

  const thc = positive(profile.thc_percentage)
  const cbd = positive(profile.cbd_percentage)
  const totalCannabinoids = positive(profile.total_cannabinoids_percentage)
  if (thc || cbd || totalCannabinoids) {
    return { mode: "percent", thc, cbd, thcTotal: null, cbdTotal: null, totalCannabinoids }
  }
  return none
}

const amount = (n: number) => (Number.isInteger(n) ? `${n}` : n.toFixed(1))

/** Tile line: "75% THC" or "100mg THC: 1mg CBD". Empty when unknown. */
export const potencyLine = (p: Potency) => {
  if (p.mode === "percent") {
    return [
      p.thc !== null ? `${amount(p.thc)}% THC` : null,
      p.cbd !== null ? `${amount(p.cbd)}% CBD` : null,
    ]
      .filter(Boolean)
      .join(" / ")
  }
  if (p.mode === "mg") {
    return [
      p.thc !== null ? `${amount(p.thc)}mg THC` : null,
      p.cbd !== null ? `${amount(p.cbd)}mg CBD` : null,
    ]
      .filter(Boolean)
      .join(": ")
  }
  return ""
}

export type Stat = { label: string; value: string }

/** Stat tiles for the product view. */
export const potencyStats = (p: Potency): Stat[] => {
  const out: Stat[] = []
  if (p.mode === "percent") {
    if (p.thc !== null) out.push({ label: "THC", value: `${amount(p.thc)}%` })
    if (p.cbd !== null) out.push({ label: "CBD", value: `${amount(p.cbd)}%` })
    if (p.totalCannabinoids !== null)
      out.push({ label: "Total cannabinoids", value: `${amount(p.totalCannabinoids)}%` })
  } else if (p.mode === "mg") {
    if (p.thc !== null) out.push({ label: "THC per unit", value: `${amount(p.thc)}mg` })
    if (p.thcTotal !== null) out.push({ label: "THC total", value: `${amount(p.thcTotal)}mg` })
    if (p.cbd !== null) out.push({ label: "CBD per unit", value: `${amount(p.cbd)}mg` })
    if (p.cbdTotal !== null) out.push({ label: "CBD total", value: `${amount(p.cbdTotal)}mg` })
  }
  return out
}

export type LabInfo = {
  labName: string | null
  testedAt: string | null
  coaUrl: string | null
}

/** Lab attribution, with the COA link limited to http(s) URLs. */
export function labInfo(profile?: StrainProfile | null): LabInfo {
  let coaUrl: string | null = null
  if (profile?.coa_url) {
    try {
      const url = new URL(profile.coa_url)
      if (url.protocol === "https:" || url.protocol === "http:") coaUrl = url.href
    } catch {
      coaUrl = null
    }
  }
  let testedAt: string | null = null
  if (profile?.lab_tested_at) {
    const d = new Date(profile.lab_tested_at)
    if (!Number.isNaN(d.getTime())) {
      testedAt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(d)
    }
  }
  return {
    labName: profile?.lab_name?.trim() || null,
    testedAt,
    coaUrl,
  }
}
