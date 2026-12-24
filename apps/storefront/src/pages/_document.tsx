import { Head, Html, Main, NextScript } from "next/document"

// The server error pages (500, _error) are the only pages-router pages: same language as the app's root layout.
export default function ErrorPagesDocument() {
  return (
    <Html lang="en">
      <Head />
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  )
}
