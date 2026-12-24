"use client"

import { unstable_rethrow } from "next/navigation"

/** A returned refusal is already filtered by the server. A lost request gets fixed client copy. */
export function withClientFallback<Args extends unknown[], Result>(
  action: (...args: Args) => Promise<Result>,
  fallback: NoInfer<Result>
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    try {
      return await action(...args)
    } catch (error) {
      unstable_rethrow(error)
      return fallback
    }
  }
}
