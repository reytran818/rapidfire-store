// Shared by the role-matrix snapshot and the new-role route tests. A pure mirror of the decision staffGate makes
// (policy lookup, blocked routes, the integration allow-list, roleCan per permission) without
// the request plumbing, and discovers routes the same way route-policy.unit.spec.ts does.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { allowListCanRequest, isAllowListRole } from "../integration"
import { matchRoute, requiredPermissions, ROUTE_POLICIES } from "../route-policy"
import { roleCan, type UnassignedAccess } from "../roles"

export type Actor = { name: string; role: string | null; unassigned: UnassignedAccess }

export const OLD_ACTORS: readonly Actor[] = [
  { name: "owner", role: "owner", unassigned: "read_only" },
  { name: "manager", role: "manager", unassigned: "read_only" },
  { name: "fulfilment", role: "fulfilment", unassigned: "read_only" },
  { name: "support", role: "support", unassigned: "read_only" },
  { name: "accountant", role: "accountant", unassigned: "read_only" },
  { name: "integration", role: "integration", unassigned: "read_only" },
  { name: "unassigned_read_only", role: null, unassigned: "read_only" },
  { name: "unassigned_full", role: null, unassigned: "full" },
  { name: "legacy_full", role: "legacy_full", unassigned: "read_only" },
  { name: "unknown", role: "superuser", unassigned: "read_only" },
]

export function decide(actor: Actor, method: string, path: string, body: unknown): boolean {
  const match = matchRoute(method, path)
  if (match.policy?.blocked) return false
  if (isAllowListRole(actor.role)) return allowListCanRequest(actor.role, method.toUpperCase(), path)
  const needsPermission = match.permission !== null || !!match.policy?.bodyKeyRequires
  const needed = needsPermission ? requiredPermissions(match, body) : []
  return needed.every((p) => roleCan(actor.role, p, actor.unassigned))
}

function routeFiles(dir: string, name: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? routeFiles(p, name) : n === name ? [p] : []
  })
}

/** "METHOD /admin/path" for every admin route Medusa, the OctoCart plugin and this repo register. */
export function discoveredRoutes(): string[] {
  const repo = join(__dirname, "..", "..", "..", "..", "..", "..")
  const roots: Array<{ dir: string; kind: "dist" | "src" }> = [
    { dir: join(repo, "node_modules", "@medusajs", "medusa", "dist", "api", "admin"), kind: "dist" },
    { dir: join(repo, "node_modules", "@octopay", "medusa", ".medusa", "server", "src", "api", "admin"), kind: "dist" },
    { dir: join(__dirname, "..", "..", "..", "api", "admin"), kind: "src" },
  ]
  const out = new Set<string>()
  for (const { dir, kind } of roots) {
    let files: string[] = []
    try {
      files = routeFiles(dir, kind === "dist" ? "route.js" : "route.ts")
    } catch {
      continue
    }
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      const methods = [
        ...text.matchAll(kind === "dist" ? /exports\.(GET|POST|PUT|PATCH|DELETE)\s*=/g : /export (?:async )?function (GET|POST|PUT|PATCH|DELETE)\b/g),
      ].map((m) => m[1])
      const path =
        "/admin/" +
        relative(dir, file)
          .split(sep)
          .slice(0, -1)
          .map((seg) => (/^\[.*\]$/.test(seg) ? "x_000000000000" : seg))
          .join("/")
      for (const m of new Set(methods)) out.add(`${m} ${path.replace(/\/$/, "")}`)
    }
  }
  return [...out]
}

/** Concrete requests for every policy row, so each pattern (including wildcard tails) is exercised. */
export function policyRequests(): string[] {
  const out = new Set<string>()
  for (const policy of ROUTE_POLICIES) {
    const base = policy.pattern.split("/").map((part) => (part.startsWith(":") ? "x_000000000000" : part))
    const head = base.slice(0, -1).join("/")
    const variants = base.at(-1) === "*" ? [head, `${head}/zz`, `${head}/zz/yy`] : [base.join("/")]
    for (const method of policy.methods) for (const v of variants) out.add(`${method} ${v}`)
  }
  return [...out]
}

/** Every request shape: the route plus the bodies that raise its requirement. */
export function requestKeys(): string[] {
  const keys = new Set<string>()
  for (const request of [...discoveredRoutes(), ...policyRequests()]) {
    const [method, path] = request.split(" ")
    const policy = matchRoute(method, path).policy
    const bodies: unknown[] = [
      {},
      ...Object.keys(policy?.actionRequires ?? {}).map((action) => ({ action })),
      ...Object.keys(policy?.bodyKeyRequires ?? {}).map((key) => ({ [key]: [] })),
    ]
    for (const body of bodies) keys.add(`${method} ${path} ${JSON.stringify(body)}`)
  }
  return [...keys].sort()
}

export function decideKey(actor: Actor, key: string): boolean {
  const [method, path, ...rest] = key.split(" ")
  return decide(actor, method, path, JSON.parse(rest.join(" ")))
}
