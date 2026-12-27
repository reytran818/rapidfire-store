import type { Page } from "@playwright/test"

/**
 * WebKit ends every running request when a page is left. When the old page was just being asked for again (a changed cart,
 * or the development server's own update), Next loads it with the browser, over the page the test asked for. The shop's
 * build repairs that (scripts/next-lost-request-patch.cjs), the development server has no such step. So here, and only
 * then, the page is opened again, and the log names the address that came in between.
 */
function openAgain(page: Page) {
  const open = page.goto.bind(page)
  page.goto = async (route, options) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await open(route, options)
      } catch (error) {
        const reason = String(error).split("\n")[0]
        if (attempt === 3 || !/interrupted by another navigation/.test(reason)) throw error
        console.log(`opened again: ${reason}`)
        // WebKit may still be loading that other page.
        await page.waitForLoadState("load")
      }
    }
  }
}

/**
 * The development server puts its own badge over a corner of the page as soon as anything is logged. Customers never see
 * it, and it can lie on a button, so it is hidden. Without it a script error of the shop would go unnoticed: they are
 * collected in the returned list, and a test fails when it is not empty. WebKit also reports requests that a page change
 * cut off; those are none, as long as the visitor sees nothing of them.
 */
export async function watchPage(page: Page): Promise<string[]> {
  openAgain(page)
  await page.addInitScript(() => {
    const hide = document.createElement("style")
    hide.textContent = "nextjs-portal { display: none }"
    document.addEventListener("DOMContentLoaded", () => document.head.append(hide))
    let left = -Infinity
    for (const name of ["beforeunload", "pagehide"]) addEventListener(name, () => (left = performance.now()))
    // A page that is still here after 5 seconds was not left: the visitor loaded a file, for example.
    const leaving = () => performance.now() - left < 5000
    // Safari fails every request that still runs when a page is left, files too. When a part of the page was on its way,
    // the shop's error page takes its place, and that must be empty until the next page is there (src/lib/util/cut-off.ts).
    const cutOff = (error: unknown) => leaving() && error instanceof Error && error.message === "Load failed"
    addEventListener("error", (event) => {
      if (!cutOff(event.error)) return
      event.preventDefault()
      setTimeout(() => {
        const visible = document.body.innerText
        const heading = document.querySelector('[data-testid="catalog-read-error"] h1, [data-testid="server-error-page"] h1')?.textContent
        const text = visible.match(/Application error: a client-side.*/)?.[0] ?? (heading && visible.includes(heading) ? heading : null)
        if (text) throw new Error(`a visitor who leaves the page reads: ${text}`)
      })
    })
    addEventListener("unhandledrejection", (event) => {
      if (cutOff(event.reason)) return event.preventDefault()
      // A stylesheet or script that did not arrive is reported as a bare "[object Event]": name the file.
      const file = event.reason instanceof Event ? event.reason.target : null
      if (!(file instanceof HTMLLinkElement || file instanceof HTMLScriptElement)) return
      event.preventDefault()
      if (!leaving()) throw new Error(`not loaded: ${file instanceof HTMLLinkElement ? file.href : file.src}`)
    })
  })
  const errors: string[] = []
  page.on("pageerror", (error) => {
    if (!/due to access control checks/.test(error.message)) errors.push(`${error.message} on ${page.url()}`)
  })
  return errors
}
