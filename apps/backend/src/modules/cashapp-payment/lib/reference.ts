import { MedusaError } from "@medusajs/framework/utils"
import { randomInt } from "crypto"

// Payment references the customer types into the Cash App note, e.g. "RF-7K2Q".
// The alphabet leaves out characters that are easy to misread or mistype:
// 0/O, 1/I/L and U (U/V).
export const REFERENCE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ"
export const REFERENCE_PREFIX = "RF-"
export const REFERENCE_LENGTH = 4

type RandomInt = (maxExclusive: number) => number

export function generateReference(
  length: number = REFERENCE_LENGTH,
  random: RandomInt = (max) => randomInt(max)
): string {
  let code = ""
  for (let i = 0; i < length; i++) {
    code += REFERENCE_ALPHABET[random(REFERENCE_ALPHABET.length)]
  }
  return `${REFERENCE_PREFIX}${code}`
}

const REFERENCE_RE = new RegExp(`^${REFERENCE_PREFIX}[${REFERENCE_ALPHABET}]{4,8}$`)

export function isValidReference(value: unknown): value is string {
  return typeof value === "string" && REFERENCE_RE.test(value)
}

/**
 * Normalizes what a person typed ("rf 7k2q", "7K2Q", " RF-7K2Q ") to the
 * stored form, or returns undefined if it cannot be a reference.
 */
export function normalizeReference(input: string): string | undefined {
  const compact = input.toUpperCase().replace(/[\s_-]/g, "")
  const code = compact.startsWith("RF") ? compact.slice(2) : compact
  const candidate = `${REFERENCE_PREFIX}${code}`
  return isValidReference(candidate) ? candidate : undefined
}

/**
 * Generates a reference that `isTaken` does not report as used. After a few
 * collisions at the normal length it moves to a longer code, so it always
 * terminates even when the short space is crowded.
 */
export async function generateUniqueReference(
  isTaken: (reference: string) => Promise<boolean>,
  options: { attemptsPerLength?: number; random?: RandomInt } = {}
): Promise<string> {
  const attempts = options.attemptsPerLength ?? 8
  for (const length of [REFERENCE_LENGTH, REFERENCE_LENGTH + 1, REFERENCE_LENGTH + 2]) {
    for (let i = 0; i < attempts; i++) {
      const candidate = generateReference(length, options.random)
      if (!(await isTaken(candidate))) {
        return candidate
      }
    }
  }
  throw new MedusaError(
    MedusaError.Types.UNEXPECTED_STATE,
    "Could not generate a unique Cash App payment reference"
  )
}
