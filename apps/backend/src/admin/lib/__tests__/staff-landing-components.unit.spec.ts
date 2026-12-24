import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"
import { staffGate } from "../../../lib/staff/gate"
import { forgetRole } from "../../../lib/staff/role-lookup"
import { permissionsFor } from "../../../lib/staff/roles"
import { composedAccessSnapshot } from "../../../lib/staff/__tests__/access-snapshot-fixture"

const React = require("react")
const { JSDOM } = require("jsdom")
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/app/staff-pending" })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator })
const { createRoot } = require("react-dom/client")
const { act } = React
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query")
const { getHttpResponseFromError } = require("@medusajs/framework/http")

// Review staff-norole-landing findings 1 and 2. The real pending page, sign-in note, landing guard, sign-out helper and
// staff API client are kept; only network calls, the router and UI primitives are replaced.

const element = (tag: string) => ({ children, isLoading: _l, size: _s, weight: _w, variant: _v, level: _lv, asChild: _a, ...props }: any) => React.createElement(tag, props, children)
const ui = { Button: element("button"), Container: element("div"), Heading: element("div"), Text: element("div") }
const navigate = jest.fn()
let pathname = "/orders"
const router = {
  Link: ({ to, children, ...p }: any) => React.createElement("a", { href: to, ...p }, children),
  useLocation: () => ({ pathname }),
  useNavigate: () => navigate,
}
const realSignOut = require("../staff-sign-out")
const leavePage = jest.fn()
const signOutModule = { ...realSignOut, leavePage: (...a: unknown[]) => leavePage(...a) }

function loadComponent(path: string, overrides: Record<string, any>) {
  const component = { exports: {} as any }
  const source = transformSync(readFileSync(join(__dirname, path), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
  }).code
  new Function("require", "module", "exports", source)((id: string) => {
    if (id === "@medusajs/ui") return ui
    if (id === "react-router-dom") return router
    if (id === "@medusajs/admin-sdk") return { defineRouteConfig: (c: unknown) => c, defineWidgetConfig: (c: unknown) => c }
    return overrides[id] ?? require(id)
  }, component, component.exports)
  return component.exports.default
}

const staffApi = require("../staff-api")
const landing = require("../staff-landing")
const PendingPage = loadComponent("../../routes/staff-pending/page.tsx", { "../../lib/staff-api": staffApi, "../../lib/staff-landing": landing, "../../lib/staff-sign-out": signOutModule })
const LoginBlocked = loadComponent("../../widgets/staff-login-blocked.tsx", { "../lib/staff-api": staffApi, "../lib/staff-landing": landing, "../lib/staff-sign-out": signOutModule })
const LandingGuard = loadComponent("../../widgets/staff-landing-guard.tsx", { "../lib/staff-api": staffApi, "../lib/staff-landing": landing })

const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const staffMe = (role: string | null) => ({ user_id: "user_1", role, role_label: role, unassigned_access: "read_only", permissions: permissionsFor(role, "read_only") })

let sessionDelete: () => Promise<unknown>
let staffMeAnswer: () => unknown
let usersMeAnswer: () => unknown
const fetchMock = jest.fn(async (url: string, init?: { method?: string }) => {
  if (url === "/auth/session" && init?.method === "DELETE") return sessionDelete()
  if (url === "/admin/staff/me") return staffMeAnswer()
  if (url === "/admin/users/me") return usersMeAnswer()
  throw new Error(`unexpected ${url}`)
})

async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

async function mount(Component: unknown) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Component))))
  await settle()
  return { container, unmount: () => act(() => root.unmount()) }
}

const signOutButton = (c: HTMLElement) => [...c.querySelectorAll("button")].find((b) => /sign/i.test(b.textContent ?? "")) as HTMLButtonElement
async function click(button: HTMLButtonElement) {
  await act(async () => { button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })) })
  await settle()
}

beforeAll(() => { (globalThis as any).fetch = fetchMock; (dom.window as any).fetch = fetchMock })
beforeEach(() => {
  fetchMock.mockClear()
  leavePage.mockReset()
  navigate.mockReset()
  delete (dom.window as any).__sdk
  staffMeAnswer = () => json(200, staffMe(null))
  usersMeAnswer = () => json(200, { user: { email: "pending@example.test" } })
  sessionDelete = async () => json(200, {})
})

describe.each([
  ["the pending page", () => PendingPage, ["/app/login"]],
  ["the sign-in page note", () => LoginBlocked, []],
] as const)("Sign out on %s", (_name, component, leaveArgs) => {
  beforeEach(() => {
    // The sign-in note shows only after a confirmed 403 from the own-account read.
    if (component() === LoginBlocked) {
      staffMeAnswer = () => json(200, staffMe("catalog"))
      usersMeAnswer = () => json(403, { message: "forbidden" })
    }
  })

  it("stays put with a retryable error when the server answers a non-success status, then leaves once it succeeds", async () => {
    sessionDelete = async () => json(500, { message: "boom" })
    const { container, unmount } = await mount(component())
    await click(signOutButton(container))
    expect(leavePage).not.toHaveBeenCalled()
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toBe(realSignOut.SIGN_OUT_FAILED)
    const retry = signOutButton(container)
    expect(retry.textContent).toBe("Try signing out again")
    expect(retry.disabled).toBeFalsy()
    sessionDelete = async () => json(200, {})
    await click(retry)
    expect(leavePage).toHaveBeenCalledTimes(1)
    expect(leavePage).toHaveBeenCalledWith(...leaveArgs)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await unmount()
  })

  it("stays put with a retryable error when the logout call rejects", async () => {
    sessionDelete = async () => { throw new TypeError("Failed to fetch") }
    const { container, unmount } = await mount(component())
    await click(signOutButton(container))
    expect(leavePage).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(realSignOut.SIGN_OUT_FAILED)
    await unmount()
  })

  it("stays put when the admin SDK logout rejects, and never falls back to leaving", async () => {
    const logout = jest.fn(async () => { throw new Error("401") })
    ;(dom.window as any).__sdk = { auth: { logout } }
    const { container, unmount } = await mount(component())
    await click(signOutButton(container))
    expect(logout).toHaveBeenCalledTimes(1)
    expect(leavePage).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(realSignOut.SIGN_OUT_FAILED)
    await unmount()
  })
})

// What the real staffGate plus Medusa's own error-to-status mapping answers for GET /admin/staff/me.
async function realGateAnswer(role: string): Promise<{ status: number; body: unknown }> {
  forgetRole()
  const service = {
    listStaffApiKeyRoles: async () => [{ role }],
    pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async () => [{ user_id: "user_1", role }],
    createStaffAuditEntries: async () => ({ id: "stfaud_1" }),
  }
  const scope = { resolve: (key: string) => (key === "staff" ? service : key === "user" ? { listUsers: async () => [{ id: "user_1" }] } : { error: () => undefined, warn: () => undefined, info: () => undefined }) }
  const res = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true, locals: {}, end: () => undefined, json: (b: unknown) => b })
  const req = { method: "GET", originalUrl: "/admin/staff/me", url: "/admin/staff/me", body: {}, scope, headers: {}, socket: { remoteAddress: "127.0.0.1" }, auth_context: { actor_id: "user_1", actor_type: "user" } }
  let outcome: { status: number; body: unknown } = { status: 0, body: null }
  await staffGate(req as never, res as never, ((err?: unknown) => {
    if (!err) outcome = { status: 200, body: staffMe(role) }
    else { const http = getHttpResponseFromError(err); outcome = { status: http.statusCode, body: http.body } }
  }) as never)
  return outcome
}

describe("the landing guard follows the real gate's answer to GET /admin/staff/me", () => {
  it("the gate lets the integration role read /admin/staff/me (owner decision 2026-12-04, staff self-read)", async () => {
    expect((await realGateAnswer("integration")).status).toBe(200)
    expect((await realGateAnswer("content")).status).toBe(200)
    expect((await realGateAnswer("support")).status).toBe(200)
  })

  it.each(["/", "/orders", "/orders/"])("moves the integration role from %s to the pending page", async (path) => {
    pathname = path
    const answer = await realGateAnswer("integration")
    staffMeAnswer = () => json(answer.status, answer.body)
    const { unmount } = await mount(LandingGuard)
    expect(navigate).toHaveBeenCalledWith("/staff-pending", { replace: true })
    await unmount()
  })

  it("never moves the integration role off any other page", async () => {
    pathname = "/products"
    const answer = await realGateAnswer("integration")
    staffMeAnswer = () => json(answer.status, answer.body)
    const { unmount } = await mount(LandingGuard)
    expect(navigate).not.toHaveBeenCalled()
    await unmount()
  })

  it("does not treat a 401, a server error or a network failure as a refusal", async () => {
    pathname = "/orders"
    for (const answer of [() => json(401, {}), () => json(500, {}), () => { throw new TypeError("Failed to fetch") }]) {
      navigate.mockReset()
      staffMeAnswer = answer
      const { unmount } = await mount(LandingGuard)
      expect(navigate).not.toHaveBeenCalled()
      await unmount()
    }
  })

  it("leaves support on orders and moves content to pending, from the real gate's answers", async () => {
    pathname = "/orders"
    for (const [role, expected] of [["support", null], ["content", "/staff-pending"]] as const) {
      navigate.mockReset()
      const answer = await realGateAnswer(role)
      staffMeAnswer = () => json(answer.status, answer.body)
      const { unmount } = await mount(LandingGuard)
      if (expected) expect(navigate).toHaveBeenCalledWith(expected, { replace: true })
      else expect(navigate).not.toHaveBeenCalled()
      await unmount()
    }
  })

  it("the pending page shows the neutral no-pages text, without a role name, after a 403", async () => {
    // Since the self-read change the real gate no longer refuses any role here; a 403 is still possible (for example
    // an unknown role), so the page is checked against a plain 403 answer.
    staffMeAnswer = () => json(403, { type: "not_allowed", message: "Not allowed" })
    const { container, unmount } = await mount(PendingPage)
    expect(container.textContent).toMatch(/Your role has no admin pages to open/)
    expect(container.textContent).not.toMatch(/Open the admin/)
    expect(container.textContent).toMatch(/pending@example\.test/)
    await unmount()
  })
})

describe("the sign-in note follows the server's answer to GET /admin/users/me, not the role's permissions", () => {
  const note = (c: HTMLElement) => c.querySelector('[data-testid="staff-login-blocked"]')

  it("shows nothing for catalog when its own-account read succeeds (after the staff self-read change)", async () => {
    staffMeAnswer = () => json(200, staffMe("catalog"))
    usersMeAnswer = () => json(200, { user: { email: "catalog@example.test" } })
    const { container, unmount } = await mount(LoginBlocked)
    expect(note(container)).toBeNull()
    await unmount()
  })

  it("explains, with the role name, when catalog's own-account read is refused with 403", async () => {
    staffMeAnswer = () => json(200, staffMe("catalog"))
    usersMeAnswer = () => json(403, { message: "forbidden" })
    const { container, unmount } = await mount(LoginBlocked)
    expect(note(container)?.textContent).toMatch(/Your role \(catalog\) cannot open the admin dashboard/)
    await unmount()
  })

  it("shows nothing for a 401, a server error or a network failure", async () => {
    staffMeAnswer = () => json(200, staffMe("catalog"))
    for (const answer of [() => json(401, {}), () => json(500, {}), () => json(503, {}), () => { throw new TypeError("Failed to fetch") }]) {
      usersMeAnswer = answer
      const { container, unmount } = await mount(LoginBlocked)
      expect(note(container)).toBeNull()
      await unmount()
    }
  })

  it("shows nothing while the own-account read is still loading", async () => {
    staffMeAnswer = () => json(200, staffMe("catalog"))
    usersMeAnswer = () => new Promise(() => undefined)
    const { container, unmount } = await mount(LoginBlocked)
    expect(note(container)).toBeNull()
    await unmount()
  })

  it("still explains a 403 when the staff lookup itself fails, without naming a role", async () => {
    staffMeAnswer = () => json(500, {})
    usersMeAnswer = () => json(403, {})
    const { container, unmount } = await mount(LoginBlocked)
    expect(note(container)?.textContent).toMatch(/Your role cannot open the admin dashboard/)
    await unmount()
  })
})
