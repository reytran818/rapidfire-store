import type { AppProps } from "next/app"
import "styles/fonts.css"
import "styles/globals.css"

// Only the server error pages (500, _error) use the pages router; they share the app's fonts and design tokens.
export default function ErrorPagesApp({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />
}
