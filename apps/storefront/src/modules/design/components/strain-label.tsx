import type { StrainType } from "@lib/util/strain"
import { clsx as clx } from "clsx"
import Chip from "./chip"

const COLORS: Record<StrainType | "cbd" | "none", string> = {
  indica: "text-indica",
  sativa: "text-sativa",
  hybrid: "text-hybrid",
  cbd: "text-cbd",
  none: "text-fg-faint",
}

const LABELS: Record<StrainType | "cbd" | "none", string> = {
  indica: "Indica",
  sativa: "Sativa",
  hybrid: "Hybrid",
  cbd: "CBD",
  none: "",
}

/** Strain type as a small bordered chip with coloured mono caps. Renders nothing when unknown. */
export default function StrainLabel({
  strain,
  className,
}: {
  strain: StrainType | "cbd" | null | undefined
  className?: string
}) {
  if (!strain) return null
  return <Chip className={clx(COLORS[strain], className)}>{LABELS[strain]}</Chip>
}
