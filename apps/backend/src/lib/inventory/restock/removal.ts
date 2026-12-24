export const REMOVAL_REASONS = {
  returned_to_supplier: "Returned to supplier",
  moved_to_wholesale: "Moved to wholesale",
  damaged_or_expired: "Damaged or expired",
  destroyed: "Destroyed",
  count_correction: "Count correction",
  // Written only by "Make units" (the bulk drawn into finished units); hidden from the manual choices.
  converted_to_product: "Made into finished units",
  other: "Other (note required)",
} as const
