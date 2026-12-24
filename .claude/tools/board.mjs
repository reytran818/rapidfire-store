#!/usr/bin/env node
/**
 * Lane board for parallel build agents in this repo. Local only, no network, no accounts.
 * A lane is one agent's (or one worktree's) piece of work. Claiming it tells the others which
 * paths you are about to change, so two agents do not edit the same files blind.
 *
 *   node .claude/tools/board.mjs claim <lane> --paths a,b,c [--note "what"] [--by <agent name>]
 *   node .claude/tools/board.mjs release <lane>
 *   node .claude/tools/board.mjs list [--json]
 *   node .claude/tools/board.mjs context          # for the SessionStart hook: active claims and their paths
 *
 * Claims are one JSON file per lane in .claude/state/claims/ (local only, never shipped). A claim never
 * blocks anything: `claim` warns when your paths overlap an active claim or touch a shared file,
 * and you decide. A claim older than 12 hours is marked STALE (the agent probably ended without
 * releasing); stale claims are listed but do not trigger overlap warnings.
 *
 * Paths are repo-relative. A directory covers everything under it. A claim on `apps/backend/src`
 * overlaps one on `apps/backend/src/lib/search`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const DIR = path.join(ROOT, ".claude", "state", "claims")
const STALE_MS = 12 * 60 * 60 * 1000

/** Files every lane may need. Small append-only edits, re-read before each edit (see .claude/skills/rapidfire-parallel-lanes). */
export const SHARED_FILES = [
  "apps/backend/medusa-config.ts",
  "apps/backend/src/api/middlewares.ts",
  "apps/backend/.env.template",
  "apps/storefront/src/middleware.ts",
  "apps/storefront/src/app/layout.tsx",
  "apps/storefront/src/app/[countryCode]/(main)/layout.tsx",
  "apps/storefront/public/sw.js",
  "CLAUDE.md",
  "AGENTS.md",
  "DECISIONS.md",
  "docs/owner-decisions.md",
  "docs/tech-debt.md",
  "package.json",
]

function parseArgs(argv) {
  const flags = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith("--")) {
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith("--")) {
        flags[a.slice(2)] = next
        i++
      } else flags[a.slice(2)] = "true"
    } else rest.push(a)
  }
  return { flags, rest }
}

function norm(p) {
  let s = String(p).trim().replace(/\\/g, "/")
  if (path.isAbsolute(s)) s = path.relative(ROOT, s).replace(/\\/g, "/")
  return s.replace(/^\.\//, "").replace(/\/+$/, "")
}

/** a covers b, or b covers a. */
function overlaps(a, b) {
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/")
}

function laneFile(lane) {
  return path.join(DIR, lane.replace(/[^a-zA-Z0-9._-]/g, "_") + ".json")
}

function readClaims() {
  if (!fs.existsSync(DIR)) return []
  const out = []
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith(".json")) continue
    try {
      const c = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"))
      if (c && typeof c.lane === "string" && Array.isArray(c.paths)) {
        c.stale = Date.now() - Date.parse(c.claimed_at) > STALE_MS
        out.push(c)
      }
    } catch {
      // a half-written or hand-edited file is ignored, never fatal
    }
  }
  return out.sort((a, b) => Date.parse(a.claimed_at) - Date.parse(b.claimed_at))
}

function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000))
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`
}

function describe(c) {
  const flag = c.stale ? " STALE" : ""
  const by = c.by ? ` (${c.by})` : ""
  const where = c.worktree ? ` worktree=${c.worktree}` : ""
  return `${c.lane}${by}${flag}, claimed ${ago(c.claimed_at)}${where}: ${c.note || "no note"}\n    paths: ${c.paths.join(", ") || "(none)"}`
}

const [cmd, ...argv] = process.argv.slice(2)
const { flags, rest } = parseArgs(argv)

function fail(msg) {
  console.error(msg)
  process.exit(1)
}

if (cmd === "claim") {
  const lane = rest[0]
  if (!lane) fail('usage: node .claude/tools/board.mjs claim <lane> --paths a,b --note "what" [--by name]')
  const paths = String(flags.paths ?? "")
    .split(",")
    .map(norm)
    .filter(Boolean)
  if (paths.length === 0) fail("claim needs --paths a,b,c (repo-relative files or directories)")

  const others = readClaims().filter((c) => c.lane !== lane && !c.stale)
  let warned = false
  for (const c of others) {
    const hits = []
    for (const mine of paths) for (const theirs of c.paths) if (overlaps(mine, theirs)) hits.push(`${mine} ~ ${theirs}`)
    if (hits.length) {
      warned = true
      console.warn(`WARNING: overlaps lane "${c.lane}"${c.by ? ` (${c.by})` : ""}, claimed ${ago(c.claimed_at)}: ${c.note || "no note"}`)
      for (const h of hits.slice(0, 6)) console.warn(`  ${h}`)
      console.warn("  Agree who edits what, work in small append-only edits, or use a worktree for the big change.")
    }
  }
  const shared = paths.filter((p) => SHARED_FILES.some((s) => overlaps(p, s)))
  if (shared.length) {
    console.warn(`NOTE: shared file(s) in your claim: ${shared.join(", ")}. Small append-only edits, re-read the file before each edit.`)
  }

  fs.mkdirSync(DIR, { recursive: true })
  const prev = readClaims().find((c) => c.lane === lane)
  const claim = {
    lane,
    paths,
    note: flags.note && flags.note !== "true" ? String(flags.note).slice(0, 300) : prev?.note ?? "",
    by: flags.by && flags.by !== "true" ? String(flags.by).slice(0, 60) : prev?.by ?? "",
    worktree: flags.worktree && flags.worktree !== "true" ? String(flags.worktree) : prev?.worktree ?? "",
    host: os.hostname(),
    claimed_at: new Date().toISOString(),
  }
  fs.writeFileSync(laneFile(lane), JSON.stringify(claim, null, 2) + "\n")
  console.log(`${prev ? "Refreshed" : "Claimed"} lane "${lane}": ${paths.join(", ")}${warned ? " (with overlap warnings above)" : ""}`)
} else if (cmd === "release") {
  const lane = rest[0]
  if (!lane) fail("usage: node .claude/tools/board.mjs release <lane>")
  const file = laneFile(lane)
  if (fs.existsSync(file)) {
    fs.unlinkSync(file)
    console.log(`Released lane "${lane}".`)
  } else console.log(`No claim named "${lane}" (nothing to release).`)
} else if (cmd === "list") {
  const claims = readClaims()
  if (flags.json) console.log(JSON.stringify(claims, null, 2))
  else if (claims.length === 0) console.log("No active lane claims.")
  else for (const c of claims) console.log(describe(c))
} else if (cmd === "context") {
  // SessionStart hook: must be fast, must never fail the session, prints nothing secret.
  try {
    const claims = readClaims()
    const lines = ["Rapid Fire lane board (node .claude/tools/board.mjs claim <lane> --paths a,b --note \"...\" before editing; release when done)."]
    if (claims.length === 0) lines.push("No active lane claims: nothing else is registered as working in this tree.")
    else {
      lines.push(`${claims.length} lane claim(s):`)
      for (const c of claims) lines.push("  - " + describe(c))
      lines.push("Do not edit paths another live lane has claimed without agreeing; shared files (medusa-config.ts, middlewares.ts, CLAUDE.md, DECISIONS.md, owner-decisions, tech-debt, .env.template) take small append-only edits re-read before each edit.")
    }
    lines.push("Ports: backend 9100 (exactly one `medusa develop`), storefront 8000, worktree storefronts 8100+. Never touch 9000.")
    console.log(lines.join("\n"))
  } catch {
    // fall through: a broken board must not break the session
  }
  process.exit(0)
} else {
  console.error("commands: claim <lane> --paths a,b [--note] [--by] | release <lane> | list [--json] | context")
  process.exit(1)
}
