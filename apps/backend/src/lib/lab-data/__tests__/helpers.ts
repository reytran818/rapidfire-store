import { blankRecord, type ProductRecord } from "../match"
import { emptyLabState, type LabState } from "../types"

export function product(
  id: string,
  overrides: Partial<Omit<ProductRecord, "state">> & { state?: Partial<LabState> } = {}
): ProductRecord {
  const { state, ...rest } = overrides
  return {
    ...blankRecord(id),
    handle: id,
    title: id.toUpperCase(),
    categories: ["Flower"],
    ...rest,
    state: { ...emptyLabState(), ...(state ?? {}) },
  }
}
