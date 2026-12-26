# Rapid Fire storefront

An online store built on [Medusa v2](https://docs.medusajs.com) (`apps/backend`) and Next.js (`apps/storefront`).

This is a code-only copy. It does not include product or brand artwork, licensed fonts, catalog or customer data, or
the hosted card payment plugin. `stubs/` holds placeholders so the workspace installs; card payments do not work
without the real plugin. Pages that expect artwork show missing images until you add your own under
`apps/storefront/public`.

## Setup

Needs Node.js 22.22 or newer and PostgreSQL.

```bash
npm install
cp apps/backend/.env.template apps/backend/.env
```

Set the database connection and replace the placeholder `JWT_SECRET` and `COOKIE_SECRET` in `apps/backend/.env`. Then:

```bash
cd apps/backend
npx medusa db:migrate
npx medusa user -e you@example.com -p <password>
```

Start both apps from the root with `npm run dev`. Create a publishable API key in the admin, then set
`NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` and `NEXT_PUBLIC_MEDUSA_BACKEND_URL` in `apps/storefront/.env.local`.

## Agent harness

`.claude/` holds the Claude Code setup used to build the store: agents, skills, a lane board and session hooks. Opening the
repo in Claude Code can run two local hook scripts from `.claude/tools`; they make no network calls. See
[.claude/HARNESS.md](.claude/HARNESS.md).

## Tests

Run `npm run test:unit` in `apps/backend` and `npx jest` in `apps/storefront`. Some backend cases in `coverage`,
`agent-roles`, `mutation-inventory`, `route-policy`, `medusa-upgrade-guard`, `payment-shipping-memory`,
`hand-over` and `fulfillment-routes` read the real payment plugin or internal documents and fail here.

Based on the Medusa DTC starter (MIT). See `LICENSE`.
