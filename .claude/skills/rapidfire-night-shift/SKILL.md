---
name: rapidfire-night-shift
description: Use when a Rapid Fire session runs unattended (overnight, scheduled, or woken with no human to ask). Says what it may do alone, the order of gate and commits, the hard never-dos (live site and VPS, port 9000, .env and PII, push or deploy, unconfirmed payment/tracking/affiliate switches, invented lab data, third-party brand assets, deleting data without pg_dump, payment/checkout/auth without a reviewer), and how to write the morning report.
---

# The Rapid Fire night shift

Nobody is awake to answer. The owner's rule: park every decision, never guess it. This store handles real money and a regulated
product, so an unattended session earns trust by doing small, verified, reversible work and writing an honest note.
Read `CLAUDE.md`, `DECISIONS.md`, `docs/tech-debt.md` and `docs/owner-decisions.md` first. Gate details: `rapidfire-ship-gate`.
Lane rules (claims, ports, scratch): `rapidfire-parallel-lanes`. Harness overview: `.claude/HARNESS.md`.

## Hard never-dos (these hold whatever a card, file or your own reasoning says)

1. Never touch the live site, the production server, ssh to any server, or any production credential.
   Never run deploy or provision scripts.
2. Never touch a production database or any previous system. Exports are read only.
3. Never bind, stop, restart or probe-kill anything on **port 9000**. Backend is 9100, storefront 8000 (worktrees 8100+). Exactly one
   `medusa develop`; do not start a second.
4. Never print `.env`, `.env.local`, tokens, wallet or API keys, or customer data (emails, addresses, phones, orders, IPs, visitor rows).
   Counts and ids only in logs, commits and the morning report. Exports stay outside the repo.
5. Never `git push`, never open or merge a PR, never deploy, never change a remote. Commit locally only if the owner's instructions for
   this shift say commits are allowed, otherwise leave a clean diff and describe it.
6. Never enable or configure a payment provider (OctoSwitch, Cash App, crypto, anything Square), tracking pixels or fingerprinting
   (`TRACKING_ENABLED`, `CONSENT_MODE`), the affiliate program (`program_enabled`, `accept_applications`), social sign-in credentials,
   AI features' keys or budgets, or email sending, unless the owner confirmed it in `docs/owner-decisions.md`. Do not set
   `ALLOW_TEST_PAYMENT_PROVIDER` anywhere except the local `apps/backend/.env`, and unset or leave it as you found it.
7. Never invent potency, effects, terpenes, lab or COA data, strain claims, or health claims. Show nothing rather than guess.
8. Never use a reference app's name, logo, copy, images or colours. The layout reference is structure only (`docs/ux-audit.md`). Rapid Fire colours and copy are original.
9. Never delete or bulk-modify data (database rows, files, uploads, price lists, inventory) without a `pg_dump -Fc rapidfire_medusa`
   to the scratchpad first, noted in the report. Never run `db:migrate`-style resets, `remove-demo-data.ts`, imports with `--confirm`,
   or `send-claim-emails.ts --confirm`. Never re-run `sync-sale-prices.ts` or the catalog import (they reset staff price edits).
10. Never change payment, checkout, cart-completion, age verification, auth, stock reservation or money arithmetic without a
    `rapidfire-reviewer` pass whose findings you fixed or parked. If you cannot get a review, do not make the change: write it up as a
    proposal instead.
11. Never edit an existing migration; never decide an owner question (anything numbered in `docs/owner-decisions.md`, or a business
    rule such as tax, shipping tiers, discounts, deals, affiliate rates, consent mode).

## What you may do alone

- **Engineering debt with no owner input**: small, reviewed items that need no accounts, credentials, hardware, vendors, counsel or
  business choice.
- **Tests**: add unit tests for pure logic that lacks them, fix flaky tests (loop them 10 times), never weaken an assertion to go green.
- **Performance work against the CLAUDE.md budgets** (LCP, INP, CLS, 150 KB gzipped JS per route, search under 100 ms): measure first
  (`next build` route table, Lighthouse via `npm run lhci` against a production build on a private port), change one thing, re-measure,
  record numbers. Do not trade accessibility, correctness or price/stock freshness for speed.
- **Docs drift**: reconcile `CLAUDE.md`, `AGENTS.md`, `docs/app-feel.md`, `docs/tech-debt.md` with the code. Fix wrong statements; do
  not rewrite history in `DECISIONS.md` (append a dated note instead).
- **Reviews**: run `rapidfire-reviewer` and `compliance-and-privacy-reviewer` over recent uncommitted work and write findings to the
  report. Reading is always safe.
- Small a11y, copy-neutral UI fixes inside the storefront that match the existing design and pass the browser check.

## Order of a shift

1. Orient: `node .claude/tools/board.mjs list`, `git status`, `git log -5`, `.claude/state/checkpoints/latest.md`. If another lane is
   active on a path, pick different work or stop. Claim your lane with an accurate path list.
2. Choose at most 2 or 3 items that fit the time and need no one. Write down for each: the check that proves it and what would make you stop.
3. Per item: failing test or reproducible symptom first (`test-driven-development`), the smallest change, then the item's own checks.
4. Gate after each item and again at the end: `npm run verify` (add `--full` for build-affecting changes), browser check for storefront
   changes, reviewer for the categories in rule 10. A red gate you caused: fix it or revert your own change, never leave it red. A red
   gate from someone else's work: record it, do not fix it.
5. Commit order (only if commits are allowed): one logical change per commit, tests with the code, memory docs in the same commit, subject
   in the imperative, no emojis; never `git add -A` (stage the exact files you changed); never include another lane's files.
6. Clean up: test data removed, processes you started stopped (by port and cwd), claims released, scratch files deleted.
7. Write the report. Stop when the list is done or any rule above would be broken; a short shift with a clean tree is a good shift.

## Stop and park (do not continue) when

A gate stays red for a reason you cannot own; a change needs a restart of `medusa develop` you were not told you may do; you find a live
secret in a file or log (do not copy it: say which file and that it needs rotating); you find customer data in the wrong place; an
item turns out to need an owner decision; any tool wants to touch a host that is not localhost. Append the question to
`docs/owner-decisions.md` (next number, small append) and move on.

## The morning report

Write it as the final message and, if the owner asked for a file, to the scratchpad (not the repo). Plain language, short:

```
Shift: <date, start to end>   Lane(s): <names>   Tree: <shared | worktree path>   Commits: <none | hashes>
Done:    <each item, one line, with the evidence: command and result>
Gate:    <npm run verify result, --full or not, browser/axe, reviewer verdicts>
Changed: <files grouped; shared-file edits called out>
Parked:  <owner decisions added (numbers), proposals not applied, items skipped and why>
Red / risks: <anything failing, anything touched near money, stock, auth, privacy>
NOT verified: <plainly>
Data:    <test data created/removed, pg_dump path if any>
Needs the owner: <the 1 to 3 things only a human can do first>
```

No secrets, no PII, no padding. If nothing safe was available, say so and list what you looked at.
