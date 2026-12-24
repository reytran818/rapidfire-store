import type { ExecArgs } from "@medusajs/framework/types"
import { randomBytes } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { laneBackupEnv } from "../lib/data-requests/fixture-backup"

// Browser verification of the default-off admin screen. The test admin password lives only in
// memory. Requires this lane's backend and Chrome on their assigned loopback ports; never starts a service.
export default async function verifyDataRequestsAdmin({ container }: ExecArgs) {
  const databaseUrl = container.resolve<any>("configModule").projectConfig.databaseUrl
  const database = new URL(databaseUrl)
  if (database.pathname !== "/rl_data_requests_ccpa_3" || database.hostname !== "127.0.0.1" || database.port !== "5432") throw new Error("Refusing browser fixtures outside the lane database")
  if (process.env.EMAIL_PROVIDER !== "none") throw new Error("Browser fixtures require email sending disabled")
  const auth = container.resolve<any>("auth")
  const user = container.resolve<any>("user")
  const staff = container.resolve<any>("staff")
  const out = process.env.LANE_OUT
  if (!out) throw new Error("Lane output directory required")
  for (const [service, entity] of [[user, "Users"], [auth, "AuthIdentities"]]) {
    const [, count] = await service[`listAndCount${entity}`]({}, { take: 1, withDeleted: true })
    if (count) throw new Error(`Unexpected records in ${entity}; browser fixtures stopped without reading values`)
  }
  try {
    const backup = join(out, "catalog-only-before-admin.dump")
    execFileSync("pg_dump", ["-Fc", "-f", backup], { env: { ...process.env, ...laneBackupEnv(databaseUrl) }, stdio: ["ignore", "ignore", "pipe"] })
    chmodSync(backup, 0o600)
  } catch { throw new Error("Lane database backup failed; no browser fixtures created") }
  const email = `data-request-admin-${randomBytes(8).toString("hex")}@example.com`
  const password = randomBytes(32).toString("base64url")
  let userId: string | null = null
  let identityId: string | null = null
  let roleId: string | null = null
  let socket: WebSocket | null = null
  let sessionCookie: string | null = null
  let stage = "admin setup"
  try {
    const created = await user.createUsers({ email })
    userId = created.id
    const registration = await auth.register("emailpass", { body: { email, password } })
    if (!registration.authIdentity) throw new Error("Test admin registration unavailable")
    identityId = registration.authIdentity.id
    await auth.updateAuthIdentities({ id: identityId, app_metadata: { user_id: userId } })
    roleId = (await staff.createStaffRoleAssignments({ user_id: userId, role: "owner" })).id
    const origin = "http://127.0.0.1:12010"
    const login = await fetch(`${origin}/auth/user/emailpass`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) })
    const loginData = await login.json() as { token?: string }
    if (!login.ok || !loginData.token) throw new Error("Test admin sign-in unavailable")
    const session = await fetch(`${origin}/auth/session`, { method: "POST", headers: { Authorization: `Bearer ${loginData.token}` } })
    const cookie = session.headers.get("set-cookie")?.split(";")[0]
    if (!session.ok || !cookie) throw new Error("Test admin session unavailable")
    sessionCookie = cookie
    const target = await (await fetch("http://127.0.0.1:12012/json/new?about:blank", { method: "PUT" })).json() as { webSocketDebuggerUrl: string }
    socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise<void>((resolve, reject) => { socket!.addEventListener("open", () => resolve(), { once: true }); socket!.addEventListener("error", () => reject(new Error("Lane Chrome unavailable")), { once: true }) })
    let counter = 0
    const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
    const networkErrors: string[] = []
    let consoleErrors = 0
    let pageViolations = 0
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id) {
        const task = pending.get(message.id)
        pending.delete(message.id)
        if (message.error) task?.reject(new Error("Chrome command failed"))
        else task?.resolve(message.result)
      }
      if (message.method === "Network.loadingFailed" && !message.params.canceled) networkErrors.push(message.params.errorText)
      if (message.method === "Runtime.exceptionThrown" || (message.method === "Runtime.consoleAPICalled" && message.params.type === "error")) consoleErrors++
      if (message.method === "Fetch.requestPaused") {
        if (message.params.request.method === "POST") {
          // A browser-only blocked preview displays the retention screen without inserting immutable
          // audit fixtures or touching a customer. The runtime script separately checks the real engine.
          const preview = { customer_id: "cus_fixture", counts: { customer: 1, orders: 1, order_addresses: 1 }, blockers: ["Delivery receipts and addresses require an approved enforceable retention or archive policy"], preview_token: "synthetic", expires_in_seconds: 900, settings: { export_enabled: false, deletion_enabled: false, staff_notes_included: false } }
          void call("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify(preview)).toString("base64") }).catch(() => { consoleErrors++ })
        } else void call("Fetch.continueRequest", { requestId: message.params.requestId }).catch(() => { consoleErrors++ })
      }
    })
    const call = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
      const id = ++counter
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("Chrome command timed out")) }, 30_000)
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      socket!.send(JSON.stringify({ id, method, params }))
    })
    const evaluate = async (expression: string) => {
      const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) throw new Error("Admin browser evaluation failed")
      return result.result.value
    }
    await call("Page.enable")
    await call("Runtime.enable")
    await call("Network.enable")
    await call("Fetch.enable", { patterns: [{ urlPattern: `${origin}/admin/data-requests` }] })
    const separator = cookie.indexOf("=")
    await call("Network.setCookie", { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin, httpOnly: true, sameSite: "Lax" })
    const shots = join(out, "shots")
    mkdirSync(shots, { recursive: true })
    const axe = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8")
    for (const width of [375, 1440]) {
      for (const theme of ["light", "dark"]) {
        stage = `page load ${width} ${theme}`
        await call("Emulation.setDeviceMetricsOverride", { width, height: width === 375 ? 812 : 900, deviceScaleFactor: 1, mobile: width === 375 })
        await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] })
        await call("Page.navigate", { url: `${origin}/app/data-requests` })
        let ready = false
        for (let attempt = 0; attempt < 60; attempt++) {
          if (await evaluate('document.querySelector("#data-customer") !== null')) { ready = true; break }
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
        if (!ready) throw new Error("Data requests page did not render")
        await evaluate(`document.documentElement.classList.toggle("dark", ${theme === "dark"}); document.documentElement.style.colorScheme = ${JSON.stringify(theme)}`)
        for (const state of ["default", "blocked-preview"]) {
          stage = `${state} ${width} ${theme}`
          if (state === "blocked-preview") {
            await evaluate('Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(document.querySelector("#data-customer"), "cus_fixture"); document.querySelector("#data-customer").dispatchEvent(new Event("input", { bubbles: true }))')
            let previewReady = false
            for (let attempt = 0; attempt < 60; attempt++) {
              if (await evaluate('Array.from(document.querySelectorAll("button")).find(button => button.textContent.includes("Run dry run"))?.disabled === false')) { previewReady = true; break }
              await new Promise((resolve) => setTimeout(resolve, 500))
            }
            if (!previewReady) throw new Error("Preview form unavailable")
            await evaluate('Array.from(document.querySelectorAll("button")).find(button => button.textContent.includes("Run dry run")).click()')
            previewReady = false
            for (let attempt = 0; attempt < 60; attempt++) {
              if (await evaluate('document.querySelector("#data-confirm") !== null')) { previewReady = true; break }
              await new Promise((resolve) => setTimeout(resolve, 500))
            }
            if (!previewReady || !await evaluate('document.body.textContent.includes("Delivery receipts") && Array.from(document.querySelectorAll("button")).find(button => button.textContent.includes("Delete personal data"))?.disabled')) throw new Error("Retention screen unavailable")
          }
          await evaluate(axe)
          const result = await evaluate('(async () => { const options = { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } }; const page = await axe.run(document, options); const surface = await axe.run(document.querySelector("#data-requests-surface"), options); return { violations: page.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })), surface_violations: surface.violations.map(item => item.id), overflow: document.documentElement.scrollWidth > innerWidth } })()')
          const shot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })
          writeFileSync(join(shots, `data-requests-${width}-${theme}-${state}.png`), Buffer.from(shot.data, "base64"))
          pageViolations += result.violations.length
          console.log(`ADMIN BROWSER width=${width} theme=${theme} state=${state} page-axe=${result.violations.length} surface-axe=${result.surface_violations.length} overflow=${result.overflow} rules=${JSON.stringify(result.violations)}`)
          if (result.surface_violations.length || result.overflow) throw new Error("Data requests accessibility check failed")
          if (state === "blocked-preview") {
            await evaluate('document.querySelector("#data-confirm").scrollIntoView({ block: "end" })')
            const details = await evaluate('axe.run(document.querySelector("#data-requests-surface"), { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } }).then(result => ({ violations: result.violations.map(item => item.id), overflow: document.documentElement.scrollWidth > innerWidth }))')
            const detailShot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })
            writeFileSync(join(shots, `data-requests-${width}-${theme}-retention.png`), Buffer.from(detailShot.data, "base64"))
            console.log(`ADMIN RETENTION width=${width} theme=${theme} surface-axe=${details.violations.length} overflow=${details.overflow}`)
            if (details.violations.length || details.overflow) throw new Error("Retention screen accessibility check failed")
          }
        }
      }
    }
    console.log(`ADMIN BROWSER ${pageViolations ? "RED in shared shell" : "GREEN"}; twelve captures; network failures=${networkErrors.length}; console errors=${consoleErrors}`)
    if (networkErrors.length || consoleErrors) throw new Error("Admin browser errors found")
    if (pageViolations) throw new Error("Shared admin shell accessibility check failed")
  } catch {
    throw new Error(`Admin browser check failed at ${stage}; test credentials were not logged`)
  } finally {
    socket?.close()
    const logout = sessionCookie ? await fetch("http://127.0.0.1:12010/auth/session", { method: "DELETE", headers: { Cookie: sessionCookie } }).catch(() => null) : null
    if (roleId) await staff.deleteStaffRoleAssignments(roleId)
    if (identityId) {
      const identity = await auth.retrieveAuthIdentity(identityId, { relations: ["provider_identities"] })
      if (identity.provider_identities?.length) await auth.deleteProviderIdentities(identity.provider_identities.map((row: any) => row.id))
      await auth.deleteAuthIdentities([identityId])
    }
    if (userId) await user.deleteUsers([userId])
    for (const [service, entity] of [[user, "Users"], [auth, "AuthIdentities"]]) {
      const [, count] = await service[`listAndCount${entity}`]({}, { take: 1, withDeleted: true })
      if (count) throw new Error(`${entity}: browser fixture cleanup incomplete`)
    }
    if (sessionCookie && !logout?.ok) throw new Error("Test admin session cleanup failed")
    console.log("ADMIN BROWSER fixtures removed")
  }
}
