"use client"

import { useEffect, useState } from "react"
import { useShell } from "@lib/context/shell-context"
import { visitFriend, type Offer } from "@lib/data/friends"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { Condition, count, days, dollars, Flight } from "./details"

export default function FriendWelcome() {
  const friendReceipt = !!useShell().friendReceipt
  const [offer, setOffer] = useState<Offer | null>(null)
  useEffect(() => {
    const root = document.documentElement
    let active = true
    let started = false
    const check = () => {
      if (started || root.dataset.ageGate !== "ok") return
      started = true
      observer.disconnect()
      const code = /^#invite=([a-zA-Z0-9]{1,64})$/.exec(location.hash)?.[1]

      if (!code && !friendReceipt) return
      if (code) history.replaceState(history.state, "", location.pathname + location.search)
      visitFriend(code).then(result => {
        if (active) setOffer(result)
      }).catch(() => {})
    }
    const observer = new MutationObserver(check)
    observer.observe(root, { attributes: true, attributeFilter: ["data-age-gate"] })
    const start = window.setTimeout(check, 0)
    return () => {
      active = false
      window.clearTimeout(start)
      observer.disconnect()
    }
  }, [friendReceipt])
  if (!offer) return null
  return (
    <aside className="rf-refer rf-welcome content-container">
      <div className="rf-invite-panel">
        <div className="rf-invite-title"><h2>A friend sent you</h2><Flight /></div>
        <p>{offer.friend ? `Eligible new members can earn ${count(offer.friend)} points (${dollars(offer.friend)} store credit). Your friend may earn points too.` : "Only the sender can earn points with this invitation."} <Condition terms={offer} /></p>
        <p className="rf-invite-muted">Join within {days(offer.window)} of your invitation. Adults 21+ only. Eligibility and limits apply.</p>
        <div className="rf-invite-tools">
          <LocalizedClientLink className="rf-send" href="/account">Create an account</LocalizedClientLink>
          <button onClick={() => setOffer(null)}>Keep shopping</button>
        </div>
      </div>
    </aside>
  )
}
