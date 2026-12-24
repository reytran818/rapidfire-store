# Shared Medusa rate limits

`FixedWindowLimiter` and the weighted visitor budgets use `RateLimitStore`.
With `REDIS_URL` configured, workers use the same Redis keys (`rl:<feature>:<key>`).
Without it, local development uses bounded process memory. No new application environment
variables or dependencies are required. Every Redis write sets a TTL; the Lua
admission script checks, increments and sets expiry atomically. A rejected hit
neither consumes weight nor restarts the window. Windows begin on the first hit,
except smart search, which retains its calendar-minute buckets and Retry-After.
Existing IP extraction, unknown-IP rules and IPv6 /64 grouping are unchanged.
Search keys hash the already-grouped address; unsubscribe keys hash the token.

Redis connection waits are capped at 500 ms, commands at 250 ms, with no offline
queue or request retries. A connection or command failure trips a 30-second circuit
breaker. Requests refused during cooldown do not extend it; the next request at
the deadline retries Redis, using the same reconnecting client. The
limiter logs the feature and policy at most once per 30 seconds, without keys,
connection URLs or exception text. Security limits retain their configured closed policy. Paid model admission keeps
bounded local shadow counters that include healthy attempts, so an outage or recovery
does not grant fresh local admission. Search and suggest stay open. First valid
unsubscribes bypass replay admission using durable suppression state in Postgres;
only replay is fail-closed.

The complete limiter inventory, protection budgets, outage behavior and regression
coverage are maintained in the "Shared Redis limiter outage contract" in `CLAUDE.md`.

All HTTP denial bodies and headers remain at their existing call sites. Fail-closed
limits deliberately answer that same denial during an outage. No shopper screen
changes are needed for this infrastructure change.

The crypto awaiting association is a shared expiring sorted set, not a reservation
ledger. As before, the ledger status check and subsequent association write are
separate operations, so simultaneous new submissions can overshoot the awaiting
cap. The request counters, weighted budgets and session throttle are atomic.
Database-backed money budgets and email-send throttles are already shared and
remain unchanged. Storefront beacon limits are separate Next.js limits outside
this Medusa migration.

Run unit coverage with REDIS_URL empty so tests do not write application keys:

```sh
env REDIS_URL= lane-heavy npm run test:unit --workspace=@dtc/backend -- src/lib/rate-limit/__tests__
```

The opt-in Redis integration suite uses only loopback port 12990, database 1.
It creates random `rl:integration:*` keys, deletes those keys only, disconnects
its clients and never uses FLUSHDB, production REDIS_URL or a database connection.

```sh
env REDIS_URL= RUN_RATE_LIMIT_REDIS_TESTS=1 lane-heavy npm run test:unit --workspace=@dtc/backend -- src/lib/rate-limit/__tests__
```
