# Rapid Fire agent harness

The agent setup used to build this store with Claude Code: a coordinating session, segment heads, specialist engineers, a
read-only reviewer, skills, a lane board and session hooks. The app does not depend on this folder.

This is a public, trimmed copy. Internal documents the manuals mention (the root `CLAUDE.md`, `DECISIONS.md` and most of
`docs/`) are not in this repository, so write your own equivalents before relying on those references. Generic and marketing
skills named in the manuals, such as `test-driven-development`, `systematic-debugging` and `copywriting`, are not included either.

## What is here

| Piece | Path | Why this store needs it |
|---|---|---|
| Ship gate script | `tools/verify.mjs`, `npm run verify [-- --full]` | One definition of "typechecks, lints, unit tests pass" for backend and storefront |
| Ship gate skill | `skills/rapidfire-ship-gate` | What counts as done for money, checkout, stock, compliance and app-feel work; the ways work here claimed done and was wrong |
| Parallel lanes skill | `skills/rapidfire-parallel-lanes` | Several agents share one tree, one Postgres, one `medusa develop` on 9100 |
| Night shift skill | `skills/rapidfire-night-shift` | What an unattended session may and may not do on a store with live-payment code |
| Lane board | `tools/board.mjs` | `claim`, `release`, `list`, `context`; claims in `state/claims/` |
| Checkpoint | `tools/checkpoint.mjs` | Branch, commits, dirty files, claims and open owner decisions survive compaction; `state/checkpoints/latest.md` |
| Hooks | `settings.json` | SessionStart prints claims and the checkpoint; PreCompact banks the checkpoint |
| COO manual | `CLAUDE.md` (this folder) | Loaded as project memory beside the repo `CLAUDE.md`; says how the main session runs the org |
| Executives | `agents/head-of-*.md` | Four segment heads (see Org) |
| Hires | `agents/*.md` (the other ten) | Builders on Sonnet, reviewers on Opus and read-only |
| Other skills | `skills/medusa-module-and-workflow`, `lab-data-honesty`, `delivery-app-ux-check`, `storefront-browser-qa` | Written for this repo |

## Using it

```bash
npm run verify                      # the gate (about a minute or two)
npm run verify -- --full            # plus a storefront production build in a private dist dir
node .claude/tools/board.mjs claim <lane> --paths apps/backend/src/lib/search --note "what you are doing"
node .claude/tools/board.mjs list
node .claude/tools/board.mjs release <lane>
node .claude/tools/checkpoint.mjs show
```

Hooks run `board.mjs context` and `checkpoint.mjs context` at session start and `checkpoint.mjs bank` before compaction.
They exit 0 on any error and print no secrets (file names only, no contents, no env).

## Org

The main session is the COO (`CLAUDE.md` in this folder). The user is the CEO. Work is delegated COO to head to hire, never deeper; a hire never spawns.

```
CEO (the user)
 |
COO (main session, .claude/CLAUDE.md)
 |
 +-- head-of-product-experience
 |     +-- storefront-app-experience-engineer   (sonnet)
 |     +-- qa-checkout-tester                   (sonnet)
 |
 +-- head-of-commerce-operations
 |     +-- catalog-inventory-and-data-engineer          (sonnet)
 |     +-- lab-data-and-catalog-content-specialist      (sonnet)
 |     +-- ops-and-admin-tools-engineer                 (sonnet)
 |
 +-- head-of-platform-engineering
 |     +-- payments-and-checkout-engineer       (sonnet)
 |     +-- rapidfire-reviewer                   (opus, read-only)
 |
 +-- head-of-growth-retention
 |     +-- search-and-recommendations-engineer  (sonnet)
 |     +-- growth-and-personalisation-engineer  (sonnet)
 |     +-- email-and-lifecycle-engineer         (sonnet)
```

Heads inherit the COO's model and may do segment work themselves when a hire is not needed. `rapidfire-reviewer` is a shared bench: any head (or the COO) may call it for its work. The claims, consent and privacy sign-off is the owner's and counsel's (an owner question in `docs/owner-decisions.md`); agents do not sign off on it.

### Who reviews what

| Change | Reviewer before it lands |
|---|---|
| Payments, cart completion, checkout hooks, 21+ record, shipping and promotion pricing | `rapidfire-reviewer` |
| Stock, inventory kits, imports, sale price list, what the store API exposes | `rapidfire-reviewer` |
| Auth, social sign-in, customer data, `metadata`, deploy scripts, nginx, env handling | `rapidfire-reviewer` |
| Product copy, descriptions, rail reasons, emails, microcopy, legal-page layout | the owner and counsel sign off the claims (owner question; agents do not) |
| Tracking, pixels, consent, fingerprinting, visitor and affiliate screens, incentives, referral copy | the owner and counsel sign off consent and privacy (owner question; agents do not), plus `rapidfire-reviewer` for money maths |
| Lab data display, COA and listing output | the owner and counsel sign off the claims (owner question; agents do not), plus `rapidfire-reviewer` when the store API changes |
| Storefront pages | the builder's own captures and `qa-checkout-tester`; the reviewers above when a row above applies |
| Everything | the head audits the hire's evidence; the COO audits the head's (gate output, test lines, captures at 375 and 1440 in light and dark with axe zero, counts, verdicts) |

### Skills each hire loads

Every builder loads `rapidfire-ship-gate` and, when sharing the tree, `rapidfire-parallel-lanes`. Core set beyond those (each manual lists the full set):

| Hire | Skills |
|---|---|
| storefront-app-experience-engineer | delivery-app-ux-check, storefront-browser-qa, debug-optimize-lcp, ecommerce-app-cro, cro-audit, california-cannabis-copy, lab-data-honesty |
| qa-checkout-tester | storefront-browser-qa, delivery-app-ux-check, systematic-debugging, test-driven-development |
| catalog-inventory-and-data-engineer | medusa-module-and-workflow, lab-data-honesty, test-driven-development, systematic-debugging |
| lab-data-and-catalog-content-specialist | lab-data-honesty, california-cannabis-copy, verifying-a-public-claim, medusa-module-and-workflow, copywriting |
| ops-and-admin-tools-engineer | medusa-module-and-workflow, storefront-browser-qa, test-driven-development |
| payments-and-checkout-engineer | medusa-module-and-workflow, systematic-debugging, test-driven-development, verifying-a-public-claim |
| search-and-recommendations-engineer | lab-data-honesty, medusa-module-and-workflow, ecommerce-app-cro, storefront-browser-qa |
| growth-and-personalisation-engineer | analytics-tracking, retention, seo-strategy, cro-audit, marketing-psychology, verifying-a-public-claim |
| email-and-lifecycle-engineer | email-sequence, retention, copywriting, california-cannabis-copy, verifying-a-public-claim |
| rapidfire-reviewer | rapidfire-ship-gate, medusa-module-and-workflow, systematic-debugging |

Unattended sessions follow `rapidfire-night-shift`.

### Local only, no outside links

The org has no connection to any external dashboard or service: nothing here makes a network call, pulls a definition, or reports out. The lane board (`tools/board.mjs`) is a local file-claim tool for parallel work, not a reporting system.

## Rebuilding on another machine

Copy the `.claude/` folder. Nothing else is needed; the hooks use `$CLAUDE_PROJECT_DIR`.

## Hard rules that every harness piece repeats

- Port 9000 on this machine belongs to another project: never bind, stop or restart it. Backend is 9100, storefront 8000.
- Exactly one `medusa develop` for this repo.
- Never print `.env` or customer PII. Do not commit or push unless asked.
- Owner decisions (`docs/owner-decisions.md`) are parked, never guessed.
