"use client"

import { useShell } from "@lib/context/shell-context"
import dynamic from "next/dynamic"
import { useEffect, useState } from "react"

// The worker registration and freshness logic is not needed for the first paint: its code is fetched once the page has
// loaded and the browser is idle. Whether this browser is signed in arrives from the shell after hydration (the page
// HTML is shared by everybody), so this wrapper passes it on.
const PwaRegister = dynamic(() => import("./pwa-register"), { ssr: false })

export function ShellPwaRegister() {
  const { signedIn } = useShell()
  const [load, setLoad] = useState(false)
  useEffect(() => {
    let timer: number | undefined
    const start = () => {
      timer = window.setTimeout(() => setLoad(true), 200)
    }
    if (document.readyState === "complete") start()
    else window.addEventListener("load", start, { once: true })
    return () => {
      window.removeEventListener("load", start)
      window.clearTimeout(timer)
    }
  }, [])
  return load ? <PwaRegister signedIn={signedIn} /> : null
}
