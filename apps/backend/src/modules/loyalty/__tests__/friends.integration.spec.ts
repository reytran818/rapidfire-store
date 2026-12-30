import { reconcileFriend } from "../../../lib/friend-rewards/reconcile"
import { prepareAllocatedRefund } from "../../../lib/loyalty/refund"
import { makeOrder } from "../../../lib/loyalty/__tests__/fakes"
import { allocationNote } from "../lib/refund-allocation"
import { fork } from "node:child_process"
import { once } from "node:events"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { LOYALTY_MODULE } from ".."
import LoyaltyModuleService from "../service"
import LoyaltyAccount from "../models/loyalty-account"
import LoyaltyLedgerEntry from "../models/loyalty-ledger-entry"
import LoyaltyEarning from "../models/loyalty-earning"
import LoyaltyHold from "../models/loyalty-hold"
import LoyaltySetting from "../models/loyalty-setting"
import { Migration20261230123000 } from "../migrations/Migration20261230123000"
import { suggestions } from "../../../lib/friend-rewards/rules"
import { bind, settle, capture, save, personalCode, historyPage } from "../lib/friends"

jest.setTimeout(180000)
if (!/^rf_itest_[a-z0-9_]+$/.test(process.env.DB_TEMP_NAME ?? "")) throw new Error("Disposable database required")

moduleIntegrationTestRunner<LoyaltyModuleService>({
  dbName: process.env.DB_TEMP_NAME,
  schema: "public",
  moduleName: LOYALTY_MODULE,
  moduleModels: [LoyaltyAccount, LoyaltyLedgerEntry, LoyaltyEarning, LoyaltyHold, LoyaltySetting],
  resolve: "./src/modules/loyalty",
  testSuite: ({ service }) => {
    async function fixture() {
      const terms = { ...suggestions, enabled: true, hold: 0 }
      await service.friendTransaction(async db => {
        const migration = new Migration20261230123000(db.getDriver(), db.config)
        await migration.up()
        for (const sql of migration.getQueries()) await db.execute(sql)
        await db.execute("create table customer (id text primary key, email text, phone text, has_account boolean default true, deleted_at timestamptz)")
        await db.execute("create table customer_address (customer_id text, address_1 text, postal_code text, phone text)")
        await db.execute("create table order_address (id text, address_1 text, postal_code text, phone text)")
        await db.execute('create table "order" (id text primary key, customer_id text, email text, shipping_address_id text, created_at timestamptz default clock_timestamp(), is_draft_order boolean default false, deleted_at timestamptz)')
        await db.execute("create table order_cart (order_id text, cart_id text, deleted_at timestamptz)")
        await db.execute("create table cart (id text primary key, customer_id text, email text, completed_at timestamptz, deleted_at timestamptz)")
        await db.execute("insert into customer(id,email) values ('buyer','buyer@example.com'),('sender','sender@example.com')")
        await save(db, terms)
      })
      await service.saveSettings({ program_enabled: true, earn_multiplier_percent: 0 })
      const account = async (customer_id: string) => (await service.getOrCreate({ customer_id })).account.id
      const sender = await account("sender")
      const friend = await account("buyer")
      const sql = (query: string, params: string[] = []) => service.friendTransaction(db => db.execute(query, params))
      const claim = async (accountId: string) => (await sql(`insert into friend_reward(sender_id,friend_id,terms,notified)
        values (?,?,?::jsonb,true) returning id`, [sender, accountId, JSON.stringify(terms)]))[0].id
      const id = await claim(friend)
      const state = async () => (await sql("select state,order_id,reason from friend_reward where id = ?", [id]))[0]
      const order = makeOrder({ id: "first", customer_id: "buyer", items: 80, shipping: 0,
        createdAt: new Date().toISOString(), capturedAt: new Date().toISOString() })
      order.cart = { id: "checkout", customer_id: "buyer", completed_at: new Date(), total: 80 }
      order.payment_collections[0].payments[0].id = "pay"
      await sql('insert into "order"(id,customer_id,email) values (?,?,?)', [order.id, "buyer", "buyer@example.com"])
      const link = async (customer = "buyer") => {
        await sql("insert into cart values ('checkout',?,'buyer@example.com',now(),null)", [customer])
        await sql("insert into order_cart values ('first','checkout',null)")
      }
      const locks: string[] = []
      const scope = { resolve: (key: string) => {
        if (key === "loyalty") return service
        if (key === "locking") return { execute: async (key: string, fn: () => Promise<unknown>) => {
          locks.push(key)
          return fn()
        } }
        if (key === "query") return { graph: async ({ filters }: { filters: { id: string } }) =>
          ({ data: filters.id === order.id ? [order] : [] }) }
        if (key === "order") return { listReturns: async () => [] }
        if (key === "affiliate") return { listAffiliateCartAttributions: async () => [], listAffiliateReferrals: async () => [] }
        throw new Error(key)
      } } as never
      const run = () => reconcileFriend(scope, id)
      const balances = async () => Promise.all([sender, friend].map(async key => (await service.retrieveLoyaltyAccount(key)).store_credit_cents))
      return { id, account, claim, sql, state, link, order, run, scope, balances, locks }
    }

    it("requires the original payable after checkout credit even when refund credit lowers the total", async () => {
      const { link, order, run, state, balances } = await fixture()
      await link()
      order.item_subtotal = 90
      order.credit_lines = [{ reference: "store-credit", amount: 10 }, { reference: "refund", amount: 20 }]
      order.total = 60
      const collection = order.payment_collections[0]
      collection.captured_amount = 60
      collection.refunded_amount = 20
      collection.payments[0].refunds = [{ id: "refund", amount: 20, metadata: { rewards_allocation:
        { items_cents: 2000, shipping_cents: 0, tax_cents: 0, return_links: [] } } }]
      await run()
      expect(await state()).toMatchObject({ state: "ordered" })
      expect(await balances()).toEqual([0, 0])
      collection.captured_amount = 80
      await run()
      expect(await balances()).toEqual([1000, 1000])
      collection.captured_amount = 60
      await run()
      expect(await balances()).toEqual([0, 0])
    })

    it("requires a partial allocation with only a friend earning after Rewards stops", async () => {
      const { link, order, scope, run, balances } = await fixture()
      await link()
      order.item_subtotal = order.total = order.cart.total = order.payment_collections[0].captured_amount = 60
      await run()
      expect(await balances()).toEqual([1000, 1000])
      await service.saveSettings({ program_enabled: false })
      const refund = { payment_id: "pay", amount: 15 }
      await expect(prepareAllocatedRefund(scope, order.id, refund)).rejects.toThrow(/allocation/i)
      await expect(prepareAllocatedRefund(scope, order.id, { ...refund, amount: 60 })).resolves.toMatchObject({ amount: 60 })
      const prepared = await prepareAllocatedRefund(scope, order.id, { ...refund, note: allocationNote({
        items_cents: 1500, shipping_cents: 0, tax_cents: 0, return_links: [],
      }) })
      order.payment_collections[0].refunded_amount = 15
      order.payment_collections[0].payments[0].refunds = [{ ...prepared, id: "refund" }]
      await run()
      expect(await balances()).toEqual([0, 0])
    })

    describe("a taken-back friend frees the inviter's place", () => {
      const cases = [
        { name: "30-day limit", monthly: 1, lifetime: 50 },
        { name: "lifetime limit", monthly: 1, lifetime: 1 },
      ]
      for (const { name, ...limits } of cases) {
        it(`counts only earned rewards toward the ${name}`, async () => {
          const { account, sql } = await fixture()
          const terms = { ...suggestions, enabled: true, hold: 0, friend: 0, sender: 1000, ...limits }
          await service.friendTransaction(db => save(db, terms))
          const sender = await account("sender_" + name)
          const friends: string[] = []
          const claims: string[] = []
          for (let n = 0; n < 4; n++) {
            const friend = await account(`friend_${name}_${n}`)
            friends.push(friend)
            claims.push((await sql(`insert into friend_reward(sender_id,friend_id,terms,notified)
              values (?,?,?::jsonb,true) returning id`, [sender, friend, JSON.stringify(terms)]))[0].id)
          }
          const act = (claim: string, canceled = false) => service.friendTransaction((db, adjust) =>
            settle(db, adjust, claim, async () => ({
              orderId: "order_" + claim, affiliate: false, eligible: true, conflict: null,
              canceled, remaining: 5000, paidAt: new Date(),
            })))
          const state = async (claim: string) => (await sql("select state from friend_reward where id = ?", [claim]))[0].state
          const credit = async () => (await service.retrieveLoyaltyAccount(sender)).store_credit_cents
          await act(claims[0])
          await act(claims[1])
          expect([await state(claims[0]), await state(claims[1])]).toEqual(["earned", "refused"])
          expect(await credit()).toBe(1000)
          // The first is taken back: the place is free.
          await act(claims[0], true)
          expect(await state(claims[0])).toBe("reversed")
          expect(await credit()).toBe(0)
          await act(claims[2])
          expect(await state(claims[2])).toBe("earned")
          expect(await credit()).toBe(1000)
          await act(claims[3])
          expect(await state(claims[3])).toBe("refused")
          // Nothing is reopened: the refused stay refused and the reversed one never earns again.
          await act(claims[1])
          await act(claims[0])
          await act(claims[3])
          expect(await Promise.all(claims.map(state))).toEqual(["reversed", "refused", "earned", "refused"])
          expect(await credit()).toBe(1000)
          expect(await sql("select count(*)::int n from friend_reward where sender_id = ? and state = 'earned'", [sender]))
            .toEqual([{ n: 1 }])
        })
      }

      it("never rewards more than the limit when a reversal and a release happen together", async () => {
        const { account, sql } = await fixture()
        const terms = { ...suggestions, enabled: true, hold: 0, friend: 0, sender: 1000, monthly: 1, lifetime: 1 }
        await service.friendTransaction(db => save(db, terms))
        const sender = await account("sender_race")
        const claim = async (name: string) => (await sql(`insert into friend_reward(sender_id,friend_id,terms,notified)
          values (?,?,?::jsonb,true) returning id`, [sender, await account(name), JSON.stringify(terms)]))[0].id
        const act = (id: string, canceled = false) => service.friendTransaction((db, adjust) =>
          settle(db, adjust, id, async () => ({
            orderId: "order_" + id, affiliate: false, eligible: true, conflict: null,
            canceled, remaining: 5000, paidAt: new Date(),
          })))
        for (let round = 0; round < 3; round++) {
          const earnedOne = await claim(`race_a_${round}`)
          const waiting = await claim(`race_b_${round}`)
          await act(earnedOne)
          await Promise.all([act(earnedOne, true), act(waiting)])
          const rows = await sql("select id, state from friend_reward where id in (?,?)", [earnedOne, waiting])
          const stateOf = (id: string) => rows.find((row: { id: string }) => row.id === id)?.state
          expect(stateOf(earnedOne)).toBe("reversed")
          const [{ n }] = await sql("select count(*)::int n from friend_reward where sender_id = ? and state = 'earned'", [sender])
          expect(n).toBeLessThanOrEqual(1)
          expect(["earned", "refused"]).toContain(stateOf(waiting))
          expect((await service.retrieveLoyaltyAccount(sender)).store_credit_cents).toBe(n * 1000)
          // Clear the round so the next one starts with an empty place.
          if (n) await act(waiting, true)
          expect((await service.retrieveLoyaltyAccount(sender)).store_credit_cents).toBe(0)
        }
      })
    })

    it("excludes a transferred guest checkout", async () => {
      const { link, order, run, state } = await fixture()
      await link("guest")
      order.cart.customer_id = "guest"
      await run()
      expect(await state()).toMatchObject({ state: "refused", reason: "ineligible" })
    })

    it("rechecks a prior guest alias even after a later candidate was saved", async () => {
      const { link, sql, id, run, state } = await fixture()
      await link()
      await sql(`insert into "order"(id,customer_id,email,created_at)
        values ('guest_order','guest','B.uyer+tag@example.com',now() - interval '1 second')`)
      await sql("insert into cart values ('guest_cart','guest','buyer@example.com',now(),null)")
      await sql("insert into order_cart values ('guest_order','guest_cart',null)")
      await sql("update friend_reward set state = 'pending', order_id = 'first' where id = ?", [id])
      await run()
      expect(await state()).toMatchObject({ state: "refused" })
    })

    it("defers before linking and during authorization, then forgets a compensated candidate", async () => {
      const { link, order, sql, id, run, state, locks } = await fixture()
      const cart = order.cart
      order.cart = null
      await run()
      expect(await state()).toMatchObject({ state: "joined", order_id: null })
      await link()
      order.cart = cart
      const payments = order.payment_collections[0].payments
      order.payment_collections[0].payments = []
      await run()
      expect(await state()).toMatchObject({ state: "joined", order_id: null })
      await sql("update friend_reward set state = 'ordered', order_id = 'gone', ordered_at = now(), release_at = now() where id = ?", [id])
      order.payment_collections[0].payments = payments
      await run()
      expect(await state()).toMatchObject({ state: "earned", order_id: "first" })
      expect(locks).toContain("checkout")
    })

    it("closes even unvisited claims across a zero redemption interval", async () => {
      const { link, run, state } = await fixture()
      await link()
      const before = await service.getSettings()
      await service.saveSettings({ max_redeem_percent: 0 })
      await service.saveSettings({ max_redeem_percent: 100 })
      expect((await service.getSettings()).program_enabled_since).toEqual(before.program_enabled_since)
      await run()
      expect(await state()).toMatchObject({ state: "refused", reason: "inactive" })
    })

    it("finds one claim by exact invited customer or order among identical entries", async () => {
      const { id, sql, account, claim } = await fixture()
      await claim(await account("buyer2"))
      await sql("update friend_reward set order_id = 'first' where id = ?", [id])
      for (const lookup of ["buyer", "first", "buye"]) {
        const result = await service.friendTransaction(db => historyPage(db, 0, lookup))
        expect(result.rows.map((row: { id: string }) => row.id)).toEqual(lookup === "buye" ? [] : [id])
      }
    })

    it("rechecks placement under the cart lock after another process compensates", async () => {
      const { id, link, run, scope, state, balances } = await fixture()
      await link()
      const worker = fork(require.resolve("./friends-worker.cjs"), [id, "compensate"], {
        execArgv: ["-r", "ts-node/register/transpile-only"],
      })
      const exit = once(worker, "exit")
      try {
        expect((await Promise.race([once(worker, "message"), exit]))[0]).toBe("authorizing")
        const container = scope as { resolve: (key: string) => unknown }
        const resolve = container.resolve
        container.resolve = key => key !== "locking" ? resolve(key) : {
          execute: async (lock: string, work: () => Promise<unknown>) => {
            if (lock !== "checkout") return work()
            worker.send("fail")
            await service.friendTransaction(db => db.execute("select pg_advisory_xact_lock(1230)"))
            return work()
          },
        }
        await run()
        expect(await state()).toMatchObject({ state: "joined", order_id: null })
        expect(await balances()).toEqual([0, 0])
        expect((await exit)[0]).toBe(0)
      } finally {
        if (worker.exitCode === null && !worker.signalCode) worker.kill()
      }
    })

    it("rolls back the first transfer on worker death and releases once on retry", async () => {
      const { id, link, run, balances } = await fixture()
      await link()
      const worker = fork(require.resolve("./friends-worker.cjs"), [id, "interrupt"], {
        execArgv: ["-r", "ts-node/register/transpile-only"],
      })
      const exit = once(worker, "exit")
      try {
        expect((await Promise.race([once(worker, "message"), exit]))[0]).toBe("adjusted")
        const retry = run()
        worker.kill("SIGKILL")
        await exit
        await retry
        await run()
        expect(await balances()).toEqual([1000, 1000])
      } finally {
        if (worker.exitCode === null && !worker.signalCode) worker.kill()
      }
    })

    it("serializes workers, rolls back a crash, retries, reverses spent credit and detaches erased accounts", async () => {
      await service.friendTransaction(async (db) => {
        const migration = new Migration20261230123000(db.getDriver(), db.config)
        await migration.up()
        for (const sql of migration.getQueries()) await db.execute(sql)
      })
      await service.saveSettings({ program_enabled: true })
      const terms = { ...suggestions, enabled: true, hold: 0 }
      const account = async (customer_id: string) => (await service.getOrCreate({ customer_id })).account.id
      const sender = await account("customer_sender")
      const friend = await account("customer_friend")
      const other = await account("customer_other")
      const duplicate = await account("customer_duplicate")
      const code = await service.friendTransaction(async (db) => {
        await save(db, terms)
        return personalCode(db, sender)
      })
      await service.saveSettings({ max_redeem_percent: 0 })
      expect(await service.friendTransaction(db => capture(db, code))).toEqual({ offer: null })
      await service.saveSettings({ max_redeem_percent: 100 })
      const stale = await service.friendTransaction(db => capture(db, code))
      await service.friendTransaction(async db => {
        await save(db, { ...terms, enabled: false })
        await save(db, terms)
        expect(await capture(db, "", stale.ticket)).toEqual({ offer: null })
      })
      const wrong = await service.friendTransaction(db => capture(db, "unknown"))
      const first = await service.friendTransaction(db => capture(db, code, wrong.ticket))
      await service.friendTransaction(async db => {
        const alternative = await personalCode(db, other)
        await capture(db, alternative, first.ticket)
        const [visit] = await db.execute("select sender_id from friend_visit where visited_at >= (select enabled_since from friend_setting)")
        expect(visit.sender_id).toBe(sender)
      })
      await service.friendTransaction(async db => {
        // A small copy of the native identity columns read at signup, scoped to this transaction.
        await db.execute("create temporary table customer (id text, email text, created_at timestamptz, deleted_at timestamptz, has_account boolean, phone text) on commit drop")
        await db.execute('create temporary table "order" (customer_id text, email text, deleted_at timestamptz, is_draft_order boolean default false) on commit drop')
        await db.execute("create temporary table customer_address (customer_id text, phone text, address_1 text, postal_code text) on commit drop")
        await db.execute("insert into customer values ('customer_sender','sender@example.com', now() - interval '1 day',null,true,repeat('1',10))")
        const oldTicket = await capture(db, code)
        await db.execute("insert into customer values ('customer_other','existing@example.com', now() - interval '1 minute',null,true)")
        await bind(db, oldTicket.ticket!, "customer_other", other)
        const guest = await capture(db, code)
        await db.execute("update customer set created_at = clock_timestamp() + interval '1 second', has_account = false where id = 'customer_other'")
        await bind(db, guest.ticket!, "customer_other", other)
        const prior = await capture(db, code)
        await db.execute("update customer set has_account = true")
        await db.execute('insert into "order" values (?,?)', ["guest", "existing@example.com"])
        await bind(db, prior.ticket!, "customer_other", other)
        await db.execute('update "order" set email = ?', ["ex.isting+tag@example.com"])
        const alias = await capture(db, code)
        await bind(db, alias.ticket!, "customer_other", other)
        expect(await db.execute("select id from friend_reward")).toHaveLength(0)
        await db.execute('delete from "order"')
        await db.execute("update loyalty_account set legacy_user_id = 'legacy' where id = ?", [other])
        const imported = await capture(db, code)
        await bind(db, imported.ticket!, "customer_other", other)
        expect(await db.execute("select id from friend_reward")).toHaveLength(0)
        await db.execute("insert into customer values ('customer_friend','friend@example.com',clock_timestamp(),null,true)")
        await bind(db, first.ticket!, "customer_friend", friend)
        await bind(db, first.ticket!, "customer_friend", friend)
        expect(await db.execute("select sender_id,friend_id from friend_reward")).toEqual([{ sender_id: sender, friend_id: friend }])
        const signup = await capture(db, code)
        await db.execute("insert into customer values ('customer_duplicate','other@example.com',clock_timestamp(),null,true,repeat('1',10))")
        await bind(db, signup.ticket!, "customer_duplicate", duplicate)
        expect(await db.execute("select state, reason from friend_reward where friend_id = ?", [duplicate]))
          .toEqual([{ state: "refused", reason: "same_phone" }])
      })
      const insert = () => service.friendTransaction(async db => db.execute(
        "insert into friend_reward (sender_id,friend_id,terms) values (?,?,?::jsonb) returning id",
        [sender, friend, JSON.stringify(terms)]))
      const [{ id }] = await service.friendTransaction(db => db.execute("select id from friend_reward where state = 'joined'"))
      await expect(insert()).rejects.toThrow()
      const run = (remaining = 6000, crash = false) => service.friendTransaction(async (db, adjust) => {
        await settle(db, adjust, id, async () => ({
          orderId: "order_one", affiliate: false, eligible: true, conflict: null, canceled: false,
          paidAt: new Date(), remaining,
        }))
        if (crash) throw new Error("interrupted")
      })
      const balance = (key: string) => service.retrieveLoyaltyAccount(key)
      await expect(run(6000, true)).rejects.toThrow("interrupted")
      expect((await balance(sender)).store_credit_cents).toBe(0)
      // Both processes try the same release while a third transaction holds its row.
      const worker = fork(require.resolve("./friends-worker.cjs"), [id], {
        execArgv: ["-r", "ts-node/register/transpile-only"],
      })
      const exited = once(worker, "exit")
      let attempts: Promise<unknown>[] = []
      try {
        await service.friendTransaction(async db => {
          await db.execute("select id from friend_reward where id = ? for update", [id])
          const [ready] = await Promise.race([once(worker, "message"), exited])
          expect(ready).toBe("ready")
          attempts = [run(), run()]
        })
        await Promise.all(attempts)
        expect((await exited)[0]).toBe(0)
      } finally {
        if (worker.exitCode === null) worker.kill()
      }
      await run()
      expect((await balance(sender)).store_credit_cents).toBe(1000)
      expect((await balance(friend)).store_credit_cents).toBe(1000)
      expect(await service.listLoyaltyLedgerEntries({ account_id: sender })).toHaveLength(1)
      // A delayed claim and a second friend compete for the sender's last slot.
      const capped = await account("customer_capped")
      const candidates = [await account("one"), await account("two")]
      const limited = { ...terms, monthly: 1, lifetime: 1, hold: 1, friend: 0 }
      await service.friendTransaction(db => save(db, limited))
      const ids = await service.friendTransaction(db => db.execute(`insert into friend_reward
        (sender_id,friend_id,terms) values (?,?,?::jsonb),(?,?,?::jsonb) returning id`,
      candidates.flatMap(candidate => [capped, candidate, JSON.stringify(limited)])))
      const release = (claim: string, paidAt: Date) => service.friendTransaction((db, adjust) =>
        settle(db, adjust, claim, async () => ({
          orderId: "order_" + claim, affiliate: false, eligible: true, conflict: null,
          canceled: false, remaining: 5000, paidAt,
        })))
      await Promise.all(ids.map(({ id }: { id: string }) => release(id, new Date())))
      expect((await balance(capped)).store_credit_cents).toBe(0)
      await Promise.all(ids.map(({ id }: { id: string }) => release(id, new Date(Date.now() - 86400001))))
      expect((await balance(capped)).store_credit_cents).toBe(1000)
      for (const candidate of candidates) expect((await balance(candidate)).store_credit_cents).toBe(0)
      await service.friendTransaction(async db => {
        expect(await db.execute("select state from friend_reward where sender_id = ? order by state", [capped]))
          .toEqual([{ state: "earned" }, { state: "refused" }])
        await save(db, terms)
      })
      await service.consumeHold({ account_id: sender, order_id: "order_two", amount_cents: 800, cart_id: null })
      await service.friendTransaction(async db => {
        const code = await personalCode(db, friend)
        await capture(db, code)
        await db.execute("insert into friend_reward(sender_id,friend_id,terms) values (?,?,?::jsonb)",
          [friend, other, JSON.stringify(terms)])
      })
      for (const key of [friend, sender]) {
        await service.updateLoyaltyAccounts({ id: key, customer_id: "anonymous_" + key })
        await service.friendTransaction(async db => {
          expect(await db.execute("select * from friend_code where account_id = ?", [key])).toHaveLength(0)
          expect(await db.execute("select * from friend_visit where sender_id = ?", [key])).toHaveLength(0)
          expect(await db.execute("select state,notified from friend_reward where id = ?", [id]))
            .toEqual([{ state: "earned", notified: true }])
          expect(await db.execute("select state, reason from friend_reward where friend_id = ?", [other]))
            .toEqual([{ state: "refused", reason: "account_removed" }])
        })
        expect((await balance(sender)).store_credit_cents).toBe(200)
        expect((await balance(friend)).store_credit_cents).toBe(1000)
      }
      await Promise.all([run(4999), run(0)])
      await run()
      expect(await balance(sender)).toMatchObject({ store_credit_cents: 0, clawback_cents: 800 })
      expect(await balance(friend)).toMatchObject({ store_credit_cents: 0, clawback_cents: 0 })
      await service.friendTransaction(async db => {
        expect(await db.execute("select * from friend_code where account_id = ?", [sender])).toHaveLength(0)
        expect(await db.execute("select * from friend_visit")).toHaveLength(0)
        const migration = new Migration20261230123000(db.getDriver(), db.config)
        await migration.down()
        for (const sql of migration.getQueries()) await db.execute(sql)
      })
    })
  },
})
