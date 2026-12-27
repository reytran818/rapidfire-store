import { unstable_rethrow } from "next/navigation"

/**
 * Next redacts the message of an error thrown from a server action in production, so a user-facing failure is
 * RETURNED as `{ ok: false, message }`. `runAction` is the one place that turns a thrown error into that shape.
 */
export type ActionFailure = { ok: false; message: string }
export type ActionResult<T = void> = { ok: true; data: T } | ActionFailure

const FALLBACK = "Something went wrong. Please try again."

/** Only local copy and the store API's explicitly marked refusals may construct this. */
export class ShopperMessage extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ShopperMessage"
  }
}

/** The text to show for a thrown value (never "Error: ..." and never empty). */
export function messageOf(error: unknown, fallback = FALLBACK): string {
  const raw = error instanceof ShopperMessage ? error.message : ""
  const text = raw.replace(/^Error:\s*/, "").trim()
  return text || fallback
}

/**
 * Runs an action body. Redirects and other Next control-flow errors (`redirect()`, `notFound()`, dynamic-usage
 * signals) are rethrown untouched so navigation keeps working; every other error becomes `{ ok: false, message }`.
 */
export async function runAction<T>(body: () => Promise<T>, fallback?: string): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await body() }
  } catch (error) {
    unstable_rethrow(error)
    return { ok: false, message: messageOf(error, fallback) }
  }
}
