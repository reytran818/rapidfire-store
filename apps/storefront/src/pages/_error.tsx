import type { NextPageContext } from "next"
import Head from "next/head"
import { THEME_BOOT } from "@lib/util/theme"
import ServerErrorPage from "@modules/common/components/server-error-page"

/** Every server error answer is personal to that moment: no shared cache, no browser cache, never the edge. */
export const NO_STORE_ERROR = "private, no-cache, no-store, max-age=0, must-revalidate"

type Props = { statusCode: number }

/**
 * No client runtime: the page is plain markup (two links), and the pages runtime would hydrate it with the root's other
 * React copy (React error #31 wiped the page in the browser). The theme boot in <Head> is the only script.
 */
export const config = { unstable_runtimeJS: false }

/**
 * The server's error page under `next start` (base-server renderErrorToResponse). A failed cold catalog render arrives
 * here with status 500: it is answered 503 with Retry-After and no-store, which replaces the catalog route's edge
 * header from next.config.js, so neither Next's page cache nor Cloudflare keeps it and the next visit renders again.
 */
function ErrorPage(_props: Props) {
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

ErrorPage.getInitialProps = async ({ res, err }: NextPageContext): Promise<Props> => {
  const status = res?.statusCode ?? (err as { statusCode?: number } | undefined)?.statusCode ?? 500
  const statusCode = status >= 500 ? 503 : status
  if (res) {
    res.statusCode = statusCode
    res.setHeader("Cache-Control", NO_STORE_ERROR)
    if (statusCode === 503) res.setHeader("Retry-After", "30")
  }
  return { statusCode }
}

export default ErrorPage
