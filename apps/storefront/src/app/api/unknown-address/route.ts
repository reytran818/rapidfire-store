// The body of the real 404 the middleware answers for a product, category or brand address the catalog does not
// have (lib/catalog/slug-gate.ts rewrites here). It is a route of our own because Next's prerendered `/_not-found`
// carries `s-maxage=31536000`, which the edge would keep for a year per random address (measured on a built
// server). The handler sets its own Cache-Control and serves one document with the shared pre-paint theme boot.
import { UNKNOWN_SLUG_CACHE_CONTROL } from "@lib/catalog/slug-gate"
import { THEME_BOOT } from "@lib/util/theme"

const BODY = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#FFFFFF">
<script>${THEME_BOOT}</script>
<meta name="robots" content="noindex">
<title>Not found | Rapid Fire</title>
<style>
  :root { color-scheme: light; background: Canvas; color: CanvasText; }
  :root[data-theme="dark"] { color-scheme: dark; }
</style>
</head>
<body>
<main>
<h1>We could not find that page</h1>
<p>It may have sold out, moved or never existed.</p>
<p><a href="/us/store">Back to the menu</a></p>
</main>
</body>
</html>`

const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": UNKNOWN_SLUG_CACHE_CONTROL,
  "X-Robots-Tag": "noindex",
}

export const dynamic = "force-dynamic"

export function GET() {
  return new Response(BODY, { status: 404, headers })
}
