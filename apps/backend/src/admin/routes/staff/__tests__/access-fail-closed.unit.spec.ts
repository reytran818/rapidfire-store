import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"

const React = require("react")
const { JSDOM } = require("jsdom")
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/app/staff" })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator })
const { createRoot } = require("react-dom/client")
const { act } = React
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query")

// Review staff-approvals finding 1: until the caller's own permissions (GET /admin/staff/me) have loaded, the Staff page
// must not offer any role. A slow or failed /me with a successful /roles used to make Owner/admin, Manager and Accountant
// selectable for a manager, in the picker and in the invite form. The real page, the real useStaffMe and the real query
// cache are used; only fetch and the UI primitives are replaced.

const element = (tag: string) => ({ children, isLoading: _l, size: _s, weight: _w, variant: _v, level: _lv, asChild: _a, color: _c, ...props }: any) =>
  React.createElement(tag, props, children)
const Select = Object.assign(
  ({ children, disabled, value: _v, onValueChange: _o, size: _s }: any) => React.createElement("div", { "data-select": "", "data-disabled": disabled ? "true" : "false" }, children),
  {
    Trigger: ({ children, ...p }: any) => React.createElement("div", { "data-trigger": "", ...p }, children),
    Value: ({ placeholder }: any) => placeholder ?? null,
    Content: element("div"),
    Item: ({ children, value, disabled }: any) => React.createElement("button", { role: "option", "data-value": value, disabled: !!disabled }, children),
  },
)
const ui = Object.fromEntries(["Alert", "Badge", "Container", "Heading", "Text"].map((name) => [name, element("div")])) as any
Object.assign(ui, {
  Button: element("button"),
  Input: element("input"),
  Label: element("label"),
  Select,
  Table: Object.assign(element("table"), { Header: element("thead"), Body: element("tbody"), Row: element("tr"), HeaderCell: element("th"), Cell: element("td"), Pagination: () => null }),
  toast: { success: jest.fn(), error: jest.fn() },
  Toaster: () => null,
})

function load(path: string, overrides: Record<string, any> = {}) {
  const mod = { exports: {} as any }
  const source = transformSync(readFileSync(join(__dirname, path), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" },
    module: { type: "commonjs" },
  }).code
  new Function("require", "module", "exports", source)((id: string) => {
    if (id === "@medusajs/ui") return ui
    return overrides[id] ?? require(id)
  }, mod, mod.exports)
  return mod.exports
}
const staffApi = load("../../../lib/staff-api.ts")
const Page = load("../page.tsx", {
  "../../lib/staff-api": staffApi,
  "../../../lib/admin/paging": require("../../../../lib/admin/paging"),
  "@medusajs/admin-sdk": { defineRouteConfig: (c: unknown) => c },
}).default

const ROLES = {
  unassigned_access: "read_only",
  roles: ["owner", "manager", "accountant", "fulfilment", "support"].map((key) => ({ key, label: key, description: "", permissions: [] })),
  permissions: [],
  summary: { legacy_full: 0, unassigned: 0 },
  manager_assignable_roles: ["fulfilment", "support"],
  owner_only_roles: { accountant: "Only an owner can give the accountant role." },
  count: 2,
  limit: 50,
  offset: 0,
  users: [
    { id: "user_me", email: "me@example.com", name: null, role: "manager", assigned_by: null, assigned_at: null },
    { id: "user_2", email: "staff@example.com", name: null, role: "support", assigned_by: null, assigned_at: null },
  ],
}
const MANAGER = { user_id: "user_me", role: "manager", role_label: "Manager", unassigned_access: "read_only", permissions: ["staff.invite", "admin.read"] }
const OWNER = { user_id: "user_me", role: "owner", role_label: "Owner", unassigned_access: "read_only", permissions: ["staff.invite", "staff.manage", "admin.read"] }
const PRIVILEGED = ["owner", "manager", "accountant"]

type MeMode = { kind: "pending" } | { kind: "fail" } | { kind: "ok"; body: unknown }
let meMode: MeMode = { kind: "pending" }
const fetchMock = jest.fn()
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation((url: string) => {
    if (url.startsWith("/admin/staff/me")) {
      if (meMode.kind === "pending") return new Promise(() => undefined)
      if (meMode.kind === "fail") return Promise.resolve(json({ message: "Server error RAW-DETAIL-xyz" }, 500))
      return Promise.resolve(json(meMode.body))
    }
    if (url.startsWith("/admin/staff/roles")) return Promise.resolve(json(ROLES))
    if (url.startsWith("/admin/staff/invites")) return Promise.resolve(json({ invites: [] }))
    return Promise.resolve(json({}, 404))
  })
  ;(globalThis as any).fetch = fetchMock
})

async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Page))))
  await settle()
  return { container, client, unmount: () => act(() => root.unmount()) }
}

const selectFor = (c: HTMLElement, label: string) => {
  const trigger = [...c.querySelectorAll("[data-trigger]")].find((t) => t.getAttribute("aria-label") === label)
  return trigger?.closest("[data-select]") as HTMLElement | undefined
}
const options = (select: HTMLElement | undefined) => [...(select?.querySelectorAll("[role=option]") ?? [])] as HTMLButtonElement[]
const enabledValues = (select: HTMLElement | undefined) => options(select).filter((o) => !o.disabled).map((o) => o.getAttribute("data-value"))
const inviteSelect = (c: HTMLElement) => selectFor(c, "Role for the new staff member")
const sendButton = (c: HTMLElement) => [...c.querySelectorAll("button")].find((b) => b.textContent === "Send invite") as HTMLButtonElement | undefined

function expectNothingOffered(c: HTMLElement) {
  for (const label of ["Role for me@example.com", "Role for staff@example.com"]) {
    const picker = selectFor(c, label)
    expect(picker).toBeDefined()
    expect(picker!.getAttribute("data-disabled")).toBe("true")
    expect(enabledValues(picker)).toEqual([])
  }
  // The invite form, if shown at all, offers no role and cannot be sent.
  const invite = inviteSelect(c)
  if (invite) {
    expect(enabledValues(invite)).toEqual([])
    expect(invite.getAttribute("data-disabled")).toBe("true")
    expect(sendButton(c)?.disabled).toBe(true)
  }
}

describe("Staff page: permissions fail closed", () => {
  it("offers no role, in the picker or the invite form, while /admin/staff/me is still loading", async () => {
    meMode = { kind: "pending" }
    const { container, unmount } = await mount()
    expect(container.textContent).toMatch(/Checking your access\.\.\./)
    expectNothingOffered(container)
    await unmount()
  })

  it("offers no role when /admin/staff/me failed but /roles succeeded, and shows an error with Retry", async () => {
    meMode = { kind: "fail" }
    const { container, unmount } = await mount()
    expect(container.textContent).toMatch(/Could not check your access/)
    expect(container.textContent).not.toMatch(/Checking your access/)
    expectNothingOffered(container)
    const retry = [...container.querySelectorAll("button")].find((b) => b.textContent === "Retry")
    expect(retry).toBeDefined()
    const before = fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/admin/staff/me")).length
    meMode = { kind: "ok", body: MANAGER }
    await act(async () => retry!.click())
    await settle()
    expect(fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/admin/staff/me")).length).toBe(before + 1)
    expect(container.textContent).not.toMatch(/Could not check your access/)
    expect(enabledValues(selectFor(container, "Role for staff@example.com"))).toEqual(["fulfilment", "support"])
    await unmount()
  })

  it("makes the sideways-scrolling roles table reachable by keyboard and gives it a name", async () => {
    meMode = { kind: "ok", body: MANAGER }
    const { container, unmount } = await mount()
    const region = container.querySelector('[role="region"]') as HTMLElement | null
    expect(region).not.toBeNull()
    expect(region!.getAttribute("tabindex")).toBe("0")
    expect(region!.getAttribute("aria-label")).toMatch(/What each role can do/)
    expect(region!.className).toContain("overflow-x-auto")
    await unmount()
  })

  it("shows only a plain message when the access check fails, never the server's own text", async () => {
    meMode = { kind: "fail" }
    const { container, unmount } = await mount()
    expect(container.textContent).toContain("Could not check your access, so nothing can be changed here yet.")
    expect(container.textContent).not.toMatch(/RAW-DETAIL|Server error/)
    await unmount()
  })

  it("draws every locked control with Medusa UI's disabled styling (the invite role placeholder included)", async () => {
    meMode = { kind: "fail" }
    const { container, unmount } = await mount()
    const placeholder = [...inviteSelect(container)!.querySelectorAll("span")].find((s) => s.textContent === "Choose a role")!
    expect(placeholder.className).toBe("text-ui-fg-disabled")
    for (const trigger of container.querySelectorAll("[data-trigger]")) expect(trigger.className).toContain("disabled:cursor-not-allowed")
    await unmount()
  })

  it("a loaded manager cannot pick owner, manager or accountant anywhere, and cannot change their own row", async () => {
    meMode = { kind: "ok", body: MANAGER }
    const { container, unmount } = await mount()
    expect(container.textContent).not.toMatch(/Checking your access/)
    const other = selectFor(container, "Role for staff@example.com")
    expect(other!.getAttribute("data-disabled")).toBe("false")
    const enabled = enabledValues(other)
    expect(enabled).toEqual(["fulfilment", "support"])
    for (const key of PRIVILEGED) expect(enabled).not.toContain(key)
    expect(selectFor(container, "Role for me@example.com")!.getAttribute("data-disabled")).toBe("true")
    const invite = inviteSelect(container)
    expect(invite).toBeDefined()
    for (const key of PRIVILEGED) expect(enabledValues(invite)).not.toContain(key)
    expect(enabledValues(invite)).toEqual(["fulfilment", "support"])
    await unmount()
  })

  it("a loaded owner can pick every role, in the picker and the invite form", async () => {
    meMode = { kind: "ok", body: OWNER }
    const { container, unmount } = await mount()
    const other = selectFor(container, "Role for staff@example.com")
    for (const key of PRIVILEGED) expect(enabledValues(other)).toContain(key)
    for (const key of PRIVILEGED) expect(enabledValues(inviteSelect(container))).toContain(key)
    await unmount()
  })
})

describe("useStaffMe().can fails closed", () => {
  it("answers false for every permission until /admin/staff/me has loaded", async () => {
    meMode = { kind: "pending" }
    const seen: Array<{ can: boolean; checking: boolean; ready: boolean }> = []
    const Probe = () => {
      const me = staffApi.useStaffMe()
      seen.push({ can: me.can("staff.manage"), checking: me.checking, ready: me.ready })
      return null
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const root = createRoot(document.createElement("div"))
    await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))))
    await settle()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((s) => s.can === false && s.ready === false && s.checking === true)).toBe(true)
    await act(async () => root.unmount())
  })
})

// Review staff-approvals-3 finding 1: React Query keeps the last good data when a refetch fails, so permissions read from
// `query.data` alone stayed live after a failed refresh of /admin/staff/me: the page said nothing could be changed while
// the pickers and the invite form stayed enabled, and a demoted owner kept owner options. The hook now trusts data only
// while the query is in a success state.
describe("Staff page: a failed refresh of /admin/staff/me locks every control", () => {
  async function refetchMe(client: any) {
    await act(async () => {
      await client.refetchQueries({ queryKey: ["staff-me"] }).catch(() => undefined)
    })
    await settle()
  }

  it("locks the pickers and the invite form after a failed refetch, and unlocks after a successful retry", async () => {
    meMode = { kind: "ok", body: OWNER }
    const { container, client, unmount } = await mount()
    for (const key of PRIVILEGED) expect(enabledValues(selectFor(container, "Role for staff@example.com"))).toContain(key)
    expect(sendButton(container)).toBeDefined()

    meMode = { kind: "fail" }
    await refetchMe(client)
    expect(container.textContent).toMatch(/Could not check your access/)
    expectNothingOffered(container)
    // The invite form must be present and locked, not merely absent.
    expect(inviteSelect(container)).toBeDefined()

    meMode = { kind: "ok", body: OWNER }
    const retry = [...container.querySelectorAll("button")].find((b) => b.textContent === "Retry")
    expect(retry).toBeDefined()
    await act(async () => retry!.click())
    await settle()
    expect(container.textContent).not.toMatch(/Could not check your access/)
    for (const key of PRIVILEGED) expect(enabledValues(selectFor(container, "Role for staff@example.com"))).toContain(key)
    for (const key of PRIVILEGED) expect(enabledValues(inviteSelect(container))).toContain(key)
    await unmount()
  })

  it("a demoted owner loses owner options: a failed refetch locks everything, a refetch answering manager keeps only manager roles", async () => {
    meMode = { kind: "ok", body: OWNER }
    const { container, client, unmount } = await mount()
    for (const key of PRIVILEGED) expect(enabledValues(inviteSelect(container))).toContain(key)

    meMode = { kind: "fail" }
    await refetchMe(client)
    expectNothingOffered(container)
    for (const key of PRIVILEGED) expect(enabledValues(inviteSelect(container))).not.toContain(key)

    meMode = { kind: "ok", body: MANAGER }
    await refetchMe(client)
    expect(container.textContent).not.toMatch(/Could not check your access/)
    expect(enabledValues(selectFor(container, "Role for staff@example.com"))).toEqual(["fulfilment", "support"])
    expect(enabledValues(inviteSelect(container))).toEqual(["fulfilment", "support"])
    expect(selectFor(container, "Role for me@example.com")!.getAttribute("data-disabled")).toBe("true")
    await unmount()
  })
})

describe("useStaffMe trusts data only in a success state", () => {
  it("keeps working during a normal background refetch, fails closed while the last refetch is in error", async () => {
    meMode = { kind: "ok", body: OWNER }
    const seen: Array<{ can: boolean; ready: boolean; checking: boolean; data: unknown; fetching: boolean; isError: boolean }> = []
    const Probe = () => {
      const me = staffApi.useStaffMe()
      seen.push({ can: me.can("staff.manage"), ready: me.ready, checking: me.checking, data: me.data, fetching: me.isFetching, isError: me.isError })
      return null
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const root = createRoot(document.createElement("div"))
    await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))))
    await settle()
    expect(seen.at(-1)).toMatchObject({ can: true, ready: true, checking: false })

    // A background refetch in flight after a good answer: still trusted.
    let release: (v: unknown) => void = () => undefined
    fetchMock.mockImplementationOnce(() => new Promise((r) => { release = r }))
    seen.length = 0
    const pending = client.refetchQueries({ queryKey: ["staff-me"] })
    await settle()
    const inFlight = seen.filter((s) => s.fetching)
    expect(inFlight.length).toBeGreaterThan(0)
    expect(inFlight.every((s) => s.can && s.ready)).toBe(true)
    await act(async () => { release(json(OWNER)); await pending })
    await settle()

    // A failed refetch: nothing is trusted, `data` included, although React Query still holds the old answer.
    meMode = { kind: "fail" }
    await act(async () => { await client.refetchQueries({ queryKey: ["staff-me"] }).catch(() => undefined) })
    await settle()
    expect(client.getQueryData(["staff-me"])).toBeDefined()
    expect(seen.at(-1)).toMatchObject({ can: false, ready: false, checking: false, data: undefined, isError: true })

    // While a retry after that failure is in flight the error still stands: still closed.
    fetchMock.mockImplementationOnce(() => new Promise((r) => { release = r }))
    seen.length = 0
    const retry = client.refetchQueries({ queryKey: ["staff-me"] })
    await settle()
    expect(seen.filter((s) => s.fetching).every((s) => !s.can && !s.ready)).toBe(true)
    await act(async () => { release(json(OWNER)); await retry })
    await settle()
    expect(seen.at(-1)).toMatchObject({ can: true, ready: true, isError: false })
    await act(async () => root.unmount())
  })
})
