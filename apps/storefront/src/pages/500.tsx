import Head from "next/head"
import { THEME_BOOT } from "@lib/util/theme"
import ServerErrorPage from "@modules/common/components/server-error-page"

/**
 * Static branded 500 page. Next builds it once (`500.html`); the hosted preview's platform serves it for a function
 * that failed (its `error` route sends `/500`), and `next start` uses it as the fallback when /_error does not answer.
 * No runtime JS: the theme boot is the only script, so a saved dark choice still applies.
 */
export const config = { unstable_runtimeJS: false }

export default function Page500() {
  return (
    <>
      <Head>
        <title>Not available right now | Rapid Fire</title>
        <meta name="robots" content="noindex, nofollow" />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </Head>
      <ServerErrorPage />
    </>
  )
}
