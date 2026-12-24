"use client"

import { useAgeOk } from "@lib/hooks/use-age-ok"
import dynamic from "next/dynamic"

const InstallCard = dynamic(() => import("./install-card"), { ssr: false })
import { useEffect, useState } from "react"

const VISITS_KEY = "rf:visits"
const COUNTED_KEY = "rf:visit-counted"
const DISMISSED_KEY = "rf:install-dismissed"
const DISMISS_DAYS = 30
const SHOW_AFTER_MS = 2500

type InstallEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>
}

const read = (storage: "local" | "session", key: string) => {
  try {
    return (storage === "local" ? window.localStorage : window.sessionStorage).getItem(key)
  } catch {
    return null
  }
}
const write = (storage: "local" | "session", key: string, value: string) => {
  try {
    ;(storage === "local" ? window.localStorage : window.sessionStorage).setItem(key, value)
  } catch {
    // private mode: the prompt just does not remember
  }
}

const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

const isIos = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)

/**
 * A gentle "Add to Home Screen" card. Rules: only from the second visit (a
 * visit is a browser session), never on a first load, never while the age gate
 * is up (it waits for `useAgeOk`), never inside the installed app, and after
 * "Not now" it stays away for 30 days. Chromium shows the real install dialog
 * from the deferred `beforeinstallprompt`; iOS Safari has no such event, so
 * the card explains Share, then Add to Home Screen.
 */
export default function InstallPrompt() {
  const ageOk = useAgeOk()
  const [event, setEvent] = useState<InstallEvent | null>(null)
  const [eligible, setEligible] = useState(false)
  const [visible, setVisible] = useState(false)
  const [ios, setIos] = useState(false)

  useEffect(() => {
    if (isStandalone()) return
    // Count this browser session once.
    if (!read("session", COUNTED_KEY)) {
      write("session", COUNTED_KEY, "1")
      write("local", VISITS_KEY, String((Number(read("local", VISITS_KEY)) || 0) + 1))
    }
    const visits = Number(read("local", VISITS_KEY)) || 0
    const dismissedAt = Number(read("local", DISMISSED_KEY)) || 0
    const snoozed = Date.now() - dismissedAt < DISMISS_DAYS * 24 * 60 * 60 * 1000
    setEligible(visits >= 2 && !snoozed)
    setIos(isIos())

    const onPrompt = (e: Event) => {
      e.preventDefault()
      setEvent(e as InstallEvent)
    }
    const onInstalled = () => {
      setVisible(false)
      write("local", DISMISSED_KEY, String(Date.now()))
    }
    window.addEventListener("beforeinstallprompt", onPrompt)
    window.addEventListener("appinstalled", onInstalled)
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt)
      window.removeEventListener("appinstalled", onInstalled)
    }
  }, [])

  const canInstall = !!event || ios
  useEffect(() => {
    if (!eligible || !ageOk || !canInstall) {
      setVisible(false)
      return
    }
    const timer = window.setTimeout(() => setVisible(true), SHOW_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [eligible, ageOk, canInstall])

  const dismiss = () => {
    write("local", DISMISSED_KEY, String(Date.now()))
    setVisible(false)
  }

  const install = async () => {
    if (!event) return
    setVisible(false)
    await event.prompt()
    const choice = await event.userChoice.catch(() => null)
    if (choice?.outcome !== "accepted") write("local", DISMISSED_KEY, String(Date.now()))
    setEvent(null)
  }

  if (!visible) return null

  return <InstallCard canPrompt={!!event} onInstall={() => void install()} onDismiss={dismiss} />
}
