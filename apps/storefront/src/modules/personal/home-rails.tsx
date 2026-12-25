"use client"

import { useShell } from "@lib/context/shell-context"
import { Suspense, useEffect, useState } from "react"
import ForYouSection from "./for-you-section"

type BuyAgainSectionComponent = typeof import("./buy-again-section").default

/**
 * The signed-in rails below the home collections ("Buy again", "For you"). The page HTML is one shared copy, so they are
 * loaded after hydration from /api/shell/rails. A browser that was signed in on its last visit (html[data-signed-in],
 * set before first paint from the rf_si hint cookie) keeps room for them while they load (see globals.css), so content
 * below does not jump; a guest never sees a placeholder.
 *
 * The Buy again code shares the home personal-rails chunk, loaded after hydration. It mounts only once the answer says
 * there is a rail to show. The reserved room stays until
 * that chunk has mounted the rail, not just until the answer arrived, so the rail does not pop in over the content below.
 *
 * The cards have a script of their own too, asked for when the first rail is drawn. Its boundary is here: the next one above is the
 * page's, and the whole home page turned into its skeleton until the script was there.
 */
export function HomeRails() {
  const { signedIn, railsReady, rails } = useShell()
  const buyAgain = signedIn ? rails?.buyAgain : null
  const forYou = signedIn ? rails?.forYou : null
  const wantsBuyAgain = Boolean(buyAgain && buyAgain.items.length > 0)
  const [BuyAgainSection, setBuyAgainSection] = useState<BuyAgainSectionComponent | null>(null)
  const [chunkFailed, setChunkFailed] = useState(false)
  useEffect(() => {
    if (!wantsBuyAgain) return
    let live = true
    // A chunk that cannot load (offline, a deploy replaced it) must not leave the reserved room blank below the collections:
    // the rail is simply not shown, and the room is given back.
    import(/* webpackMode: "eager" */ "./buy-again-section")
      .then((module) => {
        if (live) setBuyAgainSection(() => module.default)
      })
      .catch(() => {
        if (live) setChunkFailed(true)
      })
    return () => {
      live = false
    }
  }, [wantsBuyAgain])
  const pending = !railsReady || (wantsBuyAgain && !BuyAgainSection && !chunkFailed)
  return (
    <div data-testid="home-rails" data-rails-pending={pending ? "" : undefined}>
      <Suspense fallback={<div data-rails-pending="" />}>
        {buyAgain && BuyAgainSection && wantsBuyAgain && (
          <BuyAgainSection cards={buyAgain.items} recentOrders={buyAgain.recent_orders} />
        )}
        {forYou && forYou.items.length > 0 && <ForYouSection initial={forYou} />}
      </Suspense>
    </div>
  )
}

/** Returning guests who have browsed: a client rail further down the page (decided once the shell knows who this is). */
export function GuestForYou() {
  const { ready, signedIn } = useShell()
  if (!ready || signedIn) return null
  return <Suspense><ForYouSection /></Suspense>
}
