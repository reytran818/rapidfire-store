---
name: rapidfire-parallel-lanes
description: Use when more than one agent works in the Rapid Fire tree at once, or before starting work that others might also touch. Covers claiming a lane on the board, shared files that take small append-only edits, when to use a git worktree, ports (backend 9100 shared, worktree storefronts 8100+, never 9000), per-lane scratchpad and Chrome debugging port, the single medusa develop, and the report-back format.
---

# Running lanes in parallel here

A lane is one agent's piece of work with a stated set of paths. This skill is the Rapid Fire layer on top of
`dispatching-parallel-agents` (whether and how to split work) and `using-git-worktrees` (how to create an isolated
checkout). Read those for the general method; this adds only what is specific to this store.

## 1. Claim first

```bash
node .claude/tools/board.mjs context                      # who is working on what (the session hook already printed it)
node .claude/tools/board.mjs claim <lane> --paths apps/backend/src/lib/search,apps/backend/src/api/store/smart-search \
    --note "typo tolerance for short queries" --by <your agent name>
# ... work ...
node .claude/tools/board.mjs release <lane>
```

- Paths are repo-relative; a directory covers everything under it. `claim` warns on overlap with an active claim and when
  your paths include a shared file. A warning is a prompt to talk or narrow the claim, not a block.
- Claims older than 12 hours show as STALE (the agent probably ended). Re-claiming the same lane name refreshes it.
- Release when you finish or abandon the work, including on failure. Claims are local files in `.claude/state/claims/`.
- If the board and the working tree disagree (`git status` shows changes in paths nobody claimed), another agent forgot to claim:
  do not edit those files; ask the coordinator.

## 2. Shared files: small, append-only, re-read first

These are touched by many lanes: `apps/backend/medusa-config.ts`, `apps/backend/src/api/middlewares.ts`,
storefront `middleware.ts`, `src/app/layout.tsx` and `(main)/layout.tsx`, `public/sw.js`, `CLAUDE.md`, `AGENTS.md`,
`DECISIONS.md`, `docs/owner-decisions.md`, `docs/tech-debt.md`, `apps/backend/.env.template`, root `package.json`.

Rules: re-read the file immediately before every edit (another lane may have changed it a minute ago); make the smallest edit
that works, appended near related lines rather than reformatting; never rewrite, reorder or "tidy" a shared file; never
use Write to overwrite one (use Edit with a unique anchor); do not renumber lists in `tech-debt.md` or `owner-decisions.md`
(append the next number). `middlewares.ts` has one route list that everyone spreads into: add your spread line, nothing else.
Medusa allows one handler per workflow hook, so checkout guards go through `runCheckoutGuards` in
`src/lib/checkout-validation.ts`; extend that, never register a second hook.

## 3. Worktree or shared tree

Use the shared tree for small, path-disjoint changes. Use a worktree (see `using-git-worktrees`, prefer the native
`EnterWorktree` tool) when the feature is big, touches many shared files, needs a migration, or must run its own storefront.

- Never symlink or copy `node_modules` into a worktree and never commit it. Install in the worktree (`npm ci`), or if that is
  too heavy, work in the shared tree with a tight claim.
- Pin every git call with `git -C <absolute path>`; the shell cwd persists between tool calls.
- A worktree has its own `.env` needs: copy values from `apps/backend/.env` and `apps/storefront/.env.local` by reading them
  into the new files, never by echoing them to the terminal or a report. Use a separate database only if you must test
  migrations: `createdb rapidfire_<lane>` then `pg_dump | psql` from `rapidfire_medusa`; drop it when finished. Otherwise the
  shared database is shared state: clean up what you create.
- Merging a worktree back is the coordinator's call. Do not merge, push or deploy unless asked.

## 4. Ports and processes

| What | Port | Rule |
|---|---|---|
| Medusa backend + admin (`/app`) | **9100** | Shared by all lanes. Exactly ONE `medusa develop` for the whole repo, started by the coordinator or whoever owns it. Check `lsof -nP -iTCP:9100 -sTCP:LISTEN` before starting anything. |
| Main storefront dev | 8000 | The shared tree's one `next dev`. |
| Worktree storefronts | 8100, 8101, ... | One per worktree lane, `NEXT_DIST_DIR=.next-<lane>`. Point `NEXT_PUBLIC_MEDUSA_BACKEND_URL` at 9100 (it must be allowed by backend CORS: use the env, do not edit `medusa-config.ts` for it). |
| **9000** | never | Belongs to another project. Never bind, probe-kill or restart anything there. |

- Who may restart `medusa develop`: only the lane that owns backend startup (named by the coordinator), and only when a
  change requires it (`medusa-config.ts`, a new module or migration, env changes: the supervisor keeps the env it loaded). Routes,
  workflows and subscribers hot reload. If you need a restart, ask the coordinator in your report-back; do not kill the process
  yourself. Never run a second `medusa develop`; if you need a backend that is not 9100, you are in a worktree lane with its own
  approved port and database.
- Stop only processes you started, by port and by cwd, never by pattern (`pkill node` kills other lanes).
- Production builds for verification use a private dist dir (`npm run verify -- --full` does this); never delete or build over
  the shared `.next`.

## 5. Per-lane scratch and browser

- Scratch files (screenshots, JSON, scripts) go in your own subdirectory of the session scratchpad
  (`<scratchpad>/<lane>/`), never in the repo and never in another lane's folder. Remove anything with PII.
- Chrome: give each lane its own remote debugging port and profile dir (for example lane N uses `--remote-debugging-port=922N`
  and `--user-data-dir=<scratchpad>/<lane>/chrome`), so lanes do not steal each other's tabs, cookies or the age-gate cookie.
  Tabs you open are yours to close. A shared session cookie (bag, login) can make two lanes' checkouts interfere: use a fresh
  profile per lane for cart and checkout work.
- Test accounts, carts and orders carry the lane name in a non-PII field where possible so they can be found and removed.

## 6. Splitting the work (what makes a good lane here)

Good boundaries follow the role agents: payments and checkout; storefront app experience; catalog, inventory and data;
compliance and privacy (read only); ops and admin tools; growth and personalisation. Do not split one workflow, one
module's model plus its migration, or one page across lanes. Lanes that both need `middlewares.ts` or the layout are
sequential at that file.

## 7. Report-back format

```
Lane: <name>   Role: <agent>   Worktree: <path or shared tree>
Files changed: <paths, grouped; mark shared-file edits and what was appended>
Checks run: <exact commands with exit status; npm run verify result or the stages you ran and why>
Browser: <pages, viewports, themes, axe result> or "not applicable"
Reviewer: <rapidfire-reviewer verdict and how findings were handled> or "not required: <why>"
Data: <test data created and removed; any pg_dump taken>
Memory updated: <CLAUDE.md / DECISIONS.md / tech-debt / .env.template lines>
Needs from others: <restart of medusa develop, a migration run, owner decision numbers>
NOT verified: <everything you did not or could not check, plainly>
```

Short is good; "NOT verified" is mandatory, even if it says "nothing beyond the list above".
