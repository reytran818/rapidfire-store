"use client"

import { useLayoutEffect, useRef } from "react"
import { createRequestGeneration } from "@lib/util/request-generation"

/** Check the predicate on success, failure and finally before publishing.
 * Dependencies follow React's fixed-length dependency-list contract.
 * Cleanup invalidates every token, including when no replacement starts.
 */
export function useRequestGeneration(dependencies: readonly unknown[] = []) {
  const requests = useRef(createRequestGeneration(false))
  useLayoutEffect(requests.current.activate, dependencies)
  return requests.current
}
