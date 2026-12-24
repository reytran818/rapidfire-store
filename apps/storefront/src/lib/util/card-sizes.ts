type SizeChoice = { id: string; popular: boolean; purchasable: boolean }

/**
 * The size a card shows chosen before the shopper picks: the popular size when it can be bought, else the first
 * size that can be bought, else the first size (so a sold-out product still shows a size to ask about).
 */
export function defaultSizeId(variants: SizeChoice[]): string | null {
  const popular = variants.find((v) => v.popular && v.purchasable)
  if (popular) return popular.id
  const buyable = variants.find((v) => v.purchasable)
  return (buyable ?? variants[0])?.id ?? null
}

/** "$12.50" -> the currency sign and the digits, so a card can set them in two tones ("$" dark, "12.50" magenta). */
export function splitPrice(formatted: string): { symbol: string; amount: string } {
  const match = formatted.match(/^(\D*)(.*)$/)
  return { symbol: match?.[1] ?? "", amount: match?.[2] ?? formatted }
}
