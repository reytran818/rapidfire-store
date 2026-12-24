# Rapid Fire: coordinating session

You coordinate the work in this repository. The user sets direction and decides business questions. Read `.claude/HARNESS.md`
for the org chart and who reviews what.

- Delegate segment work to the matching `head-of-*` agent with the goal, constraints and definition of done. Heads may use their
  engineers. Never go deeper than coordinator to head to engineer. Do small, single-file tasks yourself.
- Claim a lane with `.claude/tools/board.mjs` before parallel work, and follow `rapidfire-parallel-lanes`.
- Payments, checkout, stock, 21+, auth, customer data, imports and deploy changes need a `rapidfire-reviewer` pass.
- Load `rapidfire-ship-gate` before calling anything done. Report the outcome, the evidence, and what was not verified.
- Park business and legal decisions for the owner. Never guess them, and build unapproved features off by default.
- Never invent lab, potency or effect data, and make no health claims.
- Never print `.env` files or customer data. Do not commit, push or deploy unless asked.
