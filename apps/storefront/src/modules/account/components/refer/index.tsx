"use client"

import { useEffect, useState } from "react"
import type { FriendAccount } from "@lib/data/friends"
import { activity, dollars, howItWorks, offerLine, plural, sortEvents, steps } from "./copy"
import { Flight } from "./details"

export default function Refer({ account }: { account: FriendAccount }) {
  const { code, terms, balance, available, events } = account
  const [link, setLink] = useState("")
  const [canShare, setCanShare] = useState(false)
  const [feedback, setFeedback] = useState("")
  useEffect(() => {
    setLink(window.location.origin + "/us#invite=" + code)
    setCanShare(typeof navigator.share === "function")
  }, [code])

  async function send(kind: "code" | "link" | "share") {
    setFeedback("")
    try {
      if (kind === "share") {
        await navigator.share({
          text: "An invitation to Rapid Fire for adults 21+ only. I may earn points if you join and make a qualifying purchase.",
          url: link,
        })
      } else {
        await navigator.clipboard.writeText(kind === "code" ? code : link)
        setFeedback(kind === "code" ? "Code copied." : "Link copied.")
      }
    } catch (error) {
      if ((error as Error)?.name !== "AbortError") setFeedback("Select the link or code and copy it manually.")
    }
  }

  const list = sortEvents(events)
  return (
    <section className="rf-refer" aria-labelledby="invite-title">
      <div className="rf-invite-panel">
        <div className="rf-invite-title">
          <div>
            <p className="rf-invite-kicker">Refer a friend · 21+</p>
            <h1 id="invite-title">{offerLine(terms)}</h1>
          </div>
          <Flight />
        </div>
        <ol className="rf-invite-steps">
          {steps(terms).map(step => <li key={step}>{step}</li>)}
        </ol>
        <p className="rf-invite-muted">Limits and conditions are under How it works.</p>
        <div className="rf-invite-tools">
          <div><span className="rf-invite-kicker">Your link</span><code>{link.slice(0, -code.length)}<wbr />{link && code}</code></div>
          <button className="rf-send" disabled={!link} onClick={() => send("link")}>Copy link</button>
          {canShare && <button onClick={() => send("share")}>Share</button>}
        </div>
        <div className="rf-invite-tools">
          <div><span className="rf-invite-kicker">Your code</span><code>{code}</code></div>
          <button onClick={() => send("code")}>Copy code</button>
        </div>
        <p role="status">{feedback}</p>
      </div>
      <div className="rf-invite-balance">
        <h2>Your store credit</h2>
        <strong>{dollars(balance)}</strong>
        <p>{dollars(available)} ready to use. Choose Store credit in your cart or at checkout. Order limits apply.</p>
      </div>
      <div>
        <h2>Friend activity</h2>
        {list.length === 0 ? <p className="rf-invite-muted">When someone joins with your link, their progress shows up here. Names stay private.</p> :
          <ul>{list.map((event, i) => {
            const row = activity(event)
            return (
              <li key={i}>
                <div><strong>{row.title}</strong><span>{row.detail}</span></div>
                {event.points > 0 && <strong>{event.state === "earned" ? "+" : ""}{plural(event.points, "point")}</strong>}
              </li>
            )
          })}</ul>}
      </div>
      <details>
        <summary>How it works</summary>
        {howItWorks(terms).map(text => <p key={text}>{text}</p>)}
      </details>
    </section>
  )
}
