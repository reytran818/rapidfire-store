// "Every number must appear in the facts" (the same idea as the buying
// brief's validation in src/lib/forecasting/brief.ts, kept separate so the
// two features can change independently). A number in the copy that is not
// in the facts JSON is invented; so is a spelled-out quantity.

const NUMBER_TOKEN = /\d[\d,]*(?:\.\d+)?/g
// "one" is left out on purpose ("one gram", "one of"), as in the brief.
const NUMBER_WORDS =
  /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|dozens|double|triple|twice|half|quarter|eighth|single|pair)\b/gi

function canonical(token: string): string | null {
  const n = Number(token.replace(/,/g, ""))
  return Number.isFinite(n) ? String(n) : null
}

/** Every number written in a text, canonicalised ("1,200" -> "1200", "3.50" -> "3.5"). */
export function numbersIn(text: string): string[] {
  const out: string[] = []
  for (const match of text.match(NUMBER_TOKEN) ?? []) {
    const value = canonical(match.replace(/,$/, ""))
    if (value !== null) out.push(value)
  }
  return out
}

export function numberWordsIn(text: string): string[] {
  return (text.match(NUMBER_WORDS) ?? []).map((w) => w.toLowerCase())
}

export type GroundingCheck = { ok: boolean; unknown_numbers: string[]; number_words: string[] }

export function allowedFrom(facts: unknown): { numbers: Set<string>; words: Set<string> } {
  const json = JSON.stringify(facts)
  return { numbers: new Set(numbersIn(json)), words: new Set(numberWordsIn(json)) }
}

export function checkGrounding(text: string, facts: unknown): GroundingCheck {
  const allowed = allowedFrom(facts)
  const unknown = [...new Set(numbersIn(text).filter((n) => !allowed.numbers.has(n)))]
  const words = [...new Set(numberWordsIn(text))].filter((w) => !allowed.words.has(w))
  return { ok: unknown.length === 0 && words.length === 0, unknown_numbers: unknown, number_words: words }
}
