"use client"

import { useEffect, useState } from "react"
import { acceptsInvites } from "@lib/data/friends"

export default function InvitationCode() {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => { acceptsInvites().then(setEnabled).catch(() => {}) }, [])
  if (!enabled) return null
  return (
    <details className="mt-3">
      <summary className="min-h-11 cursor-pointer py-3 text-fg">Have an invitation code?</summary>
      <label className="flex flex-col gap-2 text-fg">
        Friend’s code (optional)
        <input name="invitation" autoComplete="off" maxLength={64} className="min-h-11 rounded-btn border border-hairline-strong bg-panel px-3" />
      </label>
    </details>
  )
}
