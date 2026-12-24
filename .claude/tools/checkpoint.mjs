#!/usr/bin/env node
/**
 * Short session checkpoint for Claude Code hooks. Local only.
 *
 *   node .claude/tools/checkpoint.mjs bank      PreCompact hook: save .claude/state/checkpoints/latest.md
 *   node .claude/tools/checkpoint.mjs context   SessionStart hook: print the saved checkpoint (or a fresh one)
 *   node .claude/tools/checkpoint.mjs show      print a fresh snapshot without saving
 *
 * The checkpoint holds: branch, last commits, uncommitted file names (names only, capped), active
 * lane claims, and how many owner decisions are still open. It never reads or prints .env files,
 * file contents or customer data. Fast (a few git calls with a 1.5 s cap each) and it never fails
 * the session: every error ends in exit 0.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const DIR = path.join(ROOT, ".claude", "state", "checkpoints")
const LATEST = path.join(DIR, "latest.md")
const CLAIMS = path.join(ROOT, ".claude", "state", "claims")
const MAX_FILES = 15

function git(args) {
  try {
    const r = spawnSync("git", ["--no-optional-locks", "-C", ROOT, ...args], { encoding: "utf8", timeout: 1500 })
    return r.status === 0 ? r.stdout.trimEnd() : ""
  } catch {
    return ""
  }
}

function openOwnerDecisions() {
  try {
    const text = fs.readFileSync(path.join(ROOT, "docs", "owner-decisions.md"), "utf8")
    // numbered items are the decisions; a struck-through or DECIDED item is closed
    const items = text.split("\n").filter((l) => /^\d+\.\s/.test(l))
    const open = items.filter((l) => !/~~|\bDECIDED\b/.test(l)).length
    return { open, total: items.length }
  } catch {
    return null
  }
}

function claims() {
  try {
    return fs
      .readdirSync(CLAIMS)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(CLAIMS, f), "utf8")))
      .filter((c) => c && c.lane)
  } catch {
    return []
  }
}

function snapshot() {
  const out = []
  out.push(`# Rapid Fire checkpoint (${new Date().toISOString().slice(0, 19)}Z)`)
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]) || "(no git)"
  out.push(`Branch: ${branch}`)
  const log = git(["log", "--oneline", "-5"])
  out.push("Last commits:")
  out.push(log ? log.split("\n").map((l) => "  " + l.slice(0, 110)).join("\n") : "  (none)")
  const status = git(["status", "--porcelain"])
  const files = status ? status.split("\n") : []
  out.push(`Uncommitted: ${files.length} file(s)`)
  for (const l of files.slice(0, MAX_FILES)) out.push("  " + l.slice(0, 140))
  if (files.length > MAX_FILES) out.push(`  ... and ${files.length - MAX_FILES} more`)
  const cl = claims()
  out.push(`Active lane claims: ${cl.length}`)
  for (const c of cl) out.push(`  ${c.lane}: ${(c.paths || []).join(", ")}${c.note ? " (" + c.note + ")" : ""}`)
  const od = openOwnerDecisions()
  if (od) out.push(`Open owner decisions: ${od.open} of ${od.total} numbered items in docs/owner-decisions.md (never guess them)`)
  return out.join("\n") + "\n"
}

const cmd = process.argv[2]
try {
  if (cmd === "bank") {
    fs.mkdirSync(DIR, { recursive: true })
    fs.writeFileSync(LATEST, snapshot())
    console.log("checkpoint: saved .claude/state/checkpoints/latest.md before compaction")
  } else if (cmd === "context") {
    let text = ""
    let note = ""
    try {
      text = fs.readFileSync(LATEST, "utf8")
      const mins = Math.round((Date.now() - fs.statSync(LATEST).mtimeMs) / 60000)
      note = `Saved checkpoint from ${mins < 90 ? mins + " min" : Math.round(mins / 60) + " h"} ago (the working tree may have moved since; the live state is git status):`
    } catch {
      text = snapshot()
      note = "No saved checkpoint yet; current state:"
    }
    console.log(note + "\n" + text.trimEnd())
  } else if (cmd === "show") {
    process.stdout.write(snapshot())
  } else {
    console.error("commands: bank | context | show")
  }
} catch {
  // never fail the session
}
process.exit(0)
