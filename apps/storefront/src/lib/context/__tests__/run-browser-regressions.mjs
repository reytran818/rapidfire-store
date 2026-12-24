import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import * as esbuild from "esbuild"

const directory = path.dirname(fileURLToPath(import.meta.url))

const args = process.argv.slice(2)
const option = (name) => args[args.indexOf(name) + 1]
const port = Number(option("--port"))
const output = option("--out")
const repeats = Number(args.includes("--repeat") ? option("--repeat") : 1)
if (!args.includes("--port") || port < 12000 || port > 12999 || !Number.isInteger(port) || !args.includes("--out") || !output || !Number.isInteger(repeats) || repeats < 1) {
  throw new Error("Usage: node run-browser-regressions.mjs --port <lane Chrome port> --out <scratch directory> [--repeat <count>]")
}
let repo = directory
while (!fs.existsSync(path.join(repo, "turbo.json"))) {
  const parent = path.dirname(repo)
  if (parent === repo) throw new Error("Workspace root not found")
  repo = parent
}
const out = path.resolve(output)
if (out === repo || out.startsWith(repo + path.sep)) throw new Error("Browser artifacts must stay outside the repository")
fs.mkdirSync(out, { recursive: true })
const storefront = path.join(repo, "apps/storefront")
const mocks = {
  "@lib/bag/queue": "export {setBagQuantity} from '@lib/data/cart'; export class CartWriteCancelled extends Error {}; const snapshot={revision:0,active:0,unresolved:false,cart:undefined}; export const cartSettlement={subscribe:()=>()=>{},getSnapshot:()=>snapshot,getServerSnapshot:()=>snapshot,refresh:async()=>{},reconcile:async()=>{}}",
  "@lib/bag/actions": "export {setBagQuantity,cartSettlement} from '@lib/bag/queue'; export {getCartStoreCredit,applyCartStoreCredit,removeCartStoreCredit} from '@lib/data/loyalty'; export const transferCart=async()=>({ok:false})",
  "@lib/data/loyalty": "export const getCartStoreCredit=async()=>({enabled:false,cart_repaired:true});export const applyCartStoreCredit=async()=>({ok:false});export const removeCartStoreCredit=async()=>({ok:false})",
  "@modules/common/components/ui": "export const Button=()=>null;export const Input=()=>null",
  "@modules/common/components/localized-client-link": "export default ()=>null",
  "next/navigation": "export const useParams=()=>({countryCode:'us'});export const useRouter=()=>({refresh(){window.refreshes=(window.refreshes||0)+1}});export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>'/us/store'",
  "@lib/data/cart": "export const setBagQuantity=()=>new Promise(r=>{window.releaseQuantity=()=>r({ok:true})})",
  "@lib/hooks/use-url-overlay": "export const BAG_PARAM='bag';export const ADDRESS_PARAM='address';export const FILTER_PARAM='filters';export const MENU_PARAM='menu';export const PRODUCT_PARAM='product';export const SEARCH_PARAM='search';export const useUrlOverlay=()=>({open(){},close(){}})",
  "@lib/hooks/use-age-ok": "export const useAgeOk=()=>true",
  "@lib/context/toast-context": "export const useToast=()=>({show(){}})",
  "@lib/tracking/use-add-tracking": "export const useAddTracking=()=>()=>{}",
  "@lib/motion/tokens": "export const haptic=()=>{}",
  "@modules/design": "export const BagIcon=()=>null",
  "@modules/common/components/tick-number": "import React from 'react';export default function TickNumber(p){return <span {...p} value={undefined} format={undefined}>{p.format(p.value)}</span>}",
}

async function run() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const target = targets.find((t) => t.type === "page")
  if (!target) throw new Error("Start the lane browser with a page before running the regressions")
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true })
    socket.addEventListener("error", reject, { once: true })
  })
  const pending = new Map()
  let nextId = 0
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data)
    if (!message.id) return
    const request = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) request?.reject(new Error(message.error.message))
    else request?.resolve(message.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  try {
    await send("Page.enable")
    for (const [file, hook, count] of [
      ["bag-context.browser.spec.tsx", "runBagRegressions", repeats],
      ["store-credit.browser.spec.tsx", "runCreditRegression", 1],
    ]) {
      await esbuild.build({
        entryPoints: [path.join(directory, file)], bundle: true, jsx: "automatic", platform: "browser",
        outfile: path.join(out, "rewards-browser.js"),
        alias: { react: path.join(storefront, "node_modules/react"), "react-dom": path.join(storefront, "node_modules/react-dom") },
        plugins: [{ name: "external-test-dependencies", setup(build) {
          build.onResolve({ filter: /.*/ }, (a) => mocks[a.path] ? { path: a.path, namespace: "test" } : undefined)
          build.onLoad({ filter: /.*/, namespace: "test" }, (a) => ({ contents: mocks[a.path], loader: "tsx", resolveDir: storefront }))
        } }], logLevel: "silent",
      })
      const html = path.join(out, "rewards-browser.html")
      fs.writeFileSync(html, '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Rewards regression</title></head><body><main id="root"></main><script src="rewards-browser.js"></script></body></html>')
      for (let n = 0; n < count; n++) {
        await send("Page.navigate", { url: pathToFileURL(html).href })
        let ready = false
        for (let attempt = 0; attempt < 100; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 30))
          if (await evaluate(`typeof window.${hook} === 'function'`)) { ready = true; break }
        }
        if (!ready) throw new Error("Browser harness did not load")
        console.log(`PASS ${file} ${n + 1}/${count}: ${JSON.stringify(await evaluate(`window.${hook}()`))}`)
      }
    }
  } finally {
    socket.close()
  }
}
run().catch((error) => { console.error(error.message); process.exitCode = 1 })
