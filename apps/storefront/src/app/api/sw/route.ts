import { readFile } from "node:fs/promises"
import path from "node:path"
import { serviceWorkerSource } from "@lib/pwa/sw-source"

// /sw.js is rewritten here (next.config.js, beforeFiles) so the worker carries this build's id in its body.
export const dynamic = "force-dynamic"

let template: Promise<string> | undefined

export async function GET() {
  template ??= readFile(path.join(process.cwd(), "public", "sw.js"), "utf8")
  try {
    const body = serviceWorkerSource(await template, process.env.NEXT_PUBLIC_BUILD_ID ?? "dev")
    return new Response(body, {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-cache, no-store, must-revalidate",
        "service-worker-allowed": "/",
      },
    })
  } catch {
    template = undefined
    return new Response("", { status: 503, headers: { "cache-control": "no-store" } })
  }
}
