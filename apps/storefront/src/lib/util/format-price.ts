import { convertToLocale } from "./money"

/** "$70" for whole amounts, "$12.50" otherwise. */
export const formatPrice = (amount: number, currencyCode: string) =>
  convertToLocale({
    amount,
    currency_code: currencyCode,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  })
