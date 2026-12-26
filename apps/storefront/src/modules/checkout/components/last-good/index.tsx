"use client"

import { useState } from "react"

/**
 * Every save draws the checkout again on the server. When a read fails then (`failed`), the last page that was good stays, with
 * everything a shopper typed: the press reads and checks it all once more. A page that was never good says what is wrong.
 */
export default function LastGood({ failed, children }: { failed?: boolean; children: React.ReactNode }) {
  const [good, setGood] = useState<React.ReactNode>(null)
  if (!failed && good !== children) setGood(children)
  return failed ? (good ?? children) : children
}
