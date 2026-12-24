"use client"

import { useShell } from "@lib/context/shell-context"
import dynamic from "next/dynamic"

// Linking a visitor to a customer only happens for a signed-in browser with tracking on: fetch its code then.
const VisitorLink = dynamic(() => import("./visitor-link"), { ssr: false })

export default function ShellVisitorLink({ enabled }: { enabled: boolean }) {
  const { signedIn } = useShell()
  return enabled && signedIn ? <VisitorLink enabled /> : null
}
