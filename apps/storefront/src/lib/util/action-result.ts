import { unstable_rethrow } from "next/navigation"

/**
 * Next redacts the message of an error thrown from a server action in production, so a user-facing failure is
 * RETURNED as `{ ok: false, message }`. `runAction` is the one place that turns a thrown error into that shape.
 */
export type ActionFailure = { ok: false; message: string }
export type ActionResult<T = void> = { ok: true; data: T } | ActionFailure

const FALLBACK = "Something went wrong. Please try again."

/**
 * An error whose message was written for the shopper (the backend's own answer to a refused request, status below
 * 500). `messageOf` shows ONLY these messages; every other thrown value (a lost connection, a 5xx, "Region not
 * found", "Error retrieving or creating cart") becomes the fallback text.
 */
export class ShopperMessage extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ShopperMessage"
  }
}

/** The text to show for a thrown value (never "Error: ..." and never empty). */
export function messageOf(error: unknown, fallback = FALLBACK): string {
  const status = (error as { status?: unknown } | null)?.status
  // The SDK's FetchError for a refusal (status below 500) carries the server's message for the shopper.
  const refusal = error instanceof Error && typeof status === "number" && status >= 400 && status < 500
  const raw = error instanceof ShopperMessage || refusal ? (error as Error).message : ""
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
