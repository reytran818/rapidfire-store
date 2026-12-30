import { createHash, randomBytes } from "node:crypto"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import type { AdjustLoyaltyAccountInput, AdjustResult } from "../service"
import { conflict, decision, disqualification, settingsSchema, suggestions, type Facts, type Terms } from "../../../lib/friend-rewards/rules"

export type Database = SqlEntityManager
export type Adjust = (input: AdjustLoyaltyAccountInput) => Promise<AdjustResult>
export type Reward = {
  id: string
  sender_id: string
  friend_id: string
  state: string
  joined_at: Date
  order_id: string | null
  terms: Terms
  notified: boolean
}

export async function configuration(db: Database) {
  // Match the trigger's lock order when redemption crosses zero.
  await db.execute("select key from loyalty_setting where key = 'default' and deleted_at is null for share")
  const [row] = await db.execute(`with f as (select * from friend_setting for share),
    l as (select * from loyalty_setting where key = 'default' and deleted_at is null)
    select settings, greatest(enabled_since,program_enabled_since) epoch,
    program_enabled and max_redeem_percent > 0 as spendable
    from (values (1)) anchor(n) left join f on true left join l on true`)
  const terms = row?.settings ? settingsSchema.parse(row.settings) : suggestions
  return { terms, active: !!row?.spendable && terms.enabled, epoch: row?.epoch, spendable: !!row?.spendable }
}

export async function save(db: Database, terms: Terms) {
  await db.execute(`insert into friend_setting(settings) values (?::jsonb)
    on conflict (singleton) do update set settings = excluded.settings,
    enabled_since = case when friend_setting.settings->>'enabled' <> excluded.settings->>'enabled'
    then clock_timestamp() else friend_setting.enabled_since end`, [JSON.stringify(settingsSchema.parse(terms))])
}

export async function personalCode(db: Database, account: string): Promise<string> {
  const [old] = await db.execute("select code from friend_code where account_id = ?", [account])
  if (old) return old.code
  const [row] = await db.execute(`insert into friend_code(account_id,code) values (?,?)
    on conflict (account_id) do update set code = friend_code.code returning code`,
  [account, randomBytes(8).toString("hex").toUpperCase()])
  return row.code
}

const digest = (ticket: string) => createHash("sha256").update(ticket).digest("hex")

export async function capture(db: Database, code: string, existing?: string) {
  const { active, terms, epoch } = await configuration(db)
  if (!active) return { offer: null }
  const ticket = existing && /^[a-f0-9]{64}$/.test(existing) ? existing : randomBytes(32).toString("hex")
  const key = digest(ticket)
  if (code) {
    // Store the same opaque receipt for an unknown code. Only a valid first sender fixes the visit.
    await db.execute(`insert into friend_visit(digest,sender_id,expires_at)
      values (?, (select account_id from friend_code where code = ?), clock_timestamp() + ? * interval '1 day')
      on conflict (digest) do update set sender_id = excluded.sender_id,
        visited_at = excluded.visited_at, expires_at = excluded.expires_at
      where friend_visit.sender_id is null or friend_visit.expires_at <= clock_timestamp() or friend_visit.visited_at < ?`,
    [key, code.trim().toUpperCase(), terms.window, epoch])
  } else {
    const [remembered] = await db.execute("select 1 from friend_visit where digest = ? and visited_at >= ? and expires_at > now()", [key, epoch])
    if (!remembered) return { offer: null }
  }
  return { ticket, offer: terms }
}

// Match emailKey for earlier accounts and guest checkouts, without loading a list of shoppers.
function emailSql(alias: "c" | "o" | "prior" | "cart") {
  const email = `lower(trim(${alias}.email))`
  return `(replace(split_part(split_part(${email},'@',1),'+',1),'.','') || '@' ||
    regexp_replace(split_part(${email},'@',2),'^googlemail[.]com$','gmail.com'))`
}

// Read once for the native cart lock, then again inside it. Include unlinked
// orders so a later purchase cannot pass an earlier checkout still in progress.
export async function firstCheckout(db: Database, id: string) {
  const [first] = await db.execute(`select o.id, cart.id cart_id, cart.customer_id placed_by,
      cart.completed_at, o.created_at, a.customer_id buyer, a.legacy_user_id, c.id is_registered
    from friend_reward r join loyalty_account a on a.id = r.friend_id
    left join customer c on c.id = a.customer_id and c.has_account and c.deleted_at is null
    join "order" o on o.deleted_at is null and not o.is_draft_order
    left join order_cart link on link.order_id = o.id and link.deleted_at is null
    left join cart on cart.id = link.cart_id and cart.deleted_at is null
    where r.id = ? and r.state in ('joined','ordered','pending','earned') and (
      o.id = r.order_id or o.customer_id = a.customer_id or cart.customer_id = a.customer_id
      or (c.email is not null and (${emailSql("o")} = ${emailSql("c")} or ${emailSql("cart")} = ${emailSql("c")})))
    order by o.created_at, o.id limit 1`, [id])
  return first
}

export async function bind(db: Database, ticket: string, customer: string, account: string) {
  const { active, terms, epoch } = await configuration(db)
  if (!active) return
  const [visit] = await db.execute(`delete from friend_visit where digest = ? and expires_at > now()
    and visited_at >= ? returning sender_id,visited_at::text`, [digest(ticket), epoch])
  if (!visit?.sender_id) return
  // Refuse contacts that already match at signup even if the profile changes before payment.
  // Recheck with delivery history at payment and release. Never persist contact details here.
  const [person] = await db.execute(`select c.email, c.phone, s.email as sender_email,
    s.phone as sender_phone, s.id as sender_customer
    from loyalty_account a join customer c on c.id = a.customer_id
    join loyalty_account inviter on inviter.id = ? and inviter.deleted_at is null
    join customer s on s.id = inviter.customer_id and s.has_account and s.deleted_at is null
    where a.id = ? and c.id = ? and c.has_account and a.legacy_user_id is null
      and c.deleted_at is null and a.deleted_at is null and c.created_at > ?
      and c.created_at >= now() - interval '5 minutes'
      and not exists (select 1 from "order" o where o.deleted_at is null and not o.is_draft_order
        and (o.customer_id = c.id or ${emailSql("o")} = ${emailSql("c")}))
      and not exists (select 1 from customer prior where ${emailSql("prior")} = ${emailSql("c")}
        and prior.id <> c.id and prior.id <> s.id and prior.has_account and prior.created_at <= c.created_at)`,
  [visit.sender_id, account, customer, visit.visited_at])
  if (!person) return
  const saved = (id: string) => db.execute("select phone, address_1, postal_code from customer_address where customer_id = ?", [id])
  const reason = conflict(
    { id: person.sender_customer, email: person.sender_email, phone: person.sender_phone, addresses: await saved(person.sender_customer) },
    { id: customer, email: person.email, phone: person.phone, addresses: await saved(customer) }
  )
  await db.execute(`insert into friend_reward(sender_id,friend_id,terms,state,reason)
    values (?,?,?::jsonb,?,?) on conflict (friend_id) do nothing`,
  [visit.sender_id, account, JSON.stringify(terms), reason ? "refused" : "joined", reason])
}

type Observation = Facts & { orderId: string; orderedAt?: Date }

export async function settle(db: Database, adjust: Adjust, id: string, observe: (row: Reward) => Promise<Observation | null>) {
  const [row] = await db.execute<Reward[]>("select * from friend_reward where id = ? for update", [id])
  if (!row || ["reversed", "refused"].includes(row.state)) return
  const earned = row.state === "earned"
  const config = await configuration(db)
  if (!earned && (!config.active || row.joined_at < config.epoch)) {
    await db.execute("update friend_reward set state = 'refused', reason = 'inactive' where id = ?", [id])
    return
  }
  const facts = await observe(row)
  if (!facts) return
  if (row.order_id && row.order_id !== facts.orderId) { facts.eligible = false; facts.unread = false }
  const terms = settingsSchema.parse(row.terms)
  // An earned reward is taken back only for a proven reason: cancelled, ineligible, below the minimum, or money
  // lost (captured below the ORIGINAL payable). Owed growing after an edit, or a payable that could not be read,
  // changes nothing. A real partial refund still counts: captured money is read whenever the payable was readable.
  const base = earned && !facts.paidAt ? { ...facts, paidAt: facts.coveredAt ?? null } : facts
  // A fact that was not read proves nothing: keep the earned claim (eligible, and the minimum met) in that case.
  const judged = earned
    ? { ...base, eligible: base.eligible || !!base.unread, remaining: base.itemsUnread ? Math.max(base.remaining, terms.minimum) : base.remaining }
    : base
  const loss = disqualification(judged, terms) ?? (earned && !judged.paidAt && facts.readable !== false ? "unpaid" : null)
  if (earned && !loss) {
    return config.active && !row.notified && row.joined_at >= config.epoch ? row : undefined
  }

  if (!earned && !facts.eligible) {
    // Never assign a guest's or another account's order to this claim.
    await db.execute("update friend_reward set state = 'refused', reason = 'ineligible' where id = ?", [id])
    return
  }

  // Recheck caps after a simultaneous release for a different friend, including later reversals.
  // Only rewards still paid (state earned) use up a place: a taken-back (reversed) one frees it (owner, 2026-12-31).
  await db.execute("select pg_advisory_xact_lock(hashtextextended(?, 0))", ["friend-cap:" + row.sender_id])
  const [counts] = await db.execute<{ total: number; monthly: number }[]>(`select count(*)::int total,
    (count(*) filter (where earned_at > clock_timestamp() - interval '30 days'))::int monthly
    from friend_reward where sender_id = ? and state = 'earned'`, [row.sender_id])
  const next = decision({ ...facts, ...counts, active: true }, { ...terms, monthly: config.terms.monthly, lifetime: config.terms.lifetime }, Date.now())
  const state = earned ? "reversed" : next.state
  let credited = 0
  if (earned || state === "earned") {
    // Always lock in the same order, even if two shoppers change places.
    for (const account of [row.sender_id, row.friend_id].sort()) {
      const side = account === row.sender_id ? "sender" : "friend"
      const amount = terms[side]
      if (!amount) continue
      const result = await adjust({
        account_id: account,
        delta_credit_cents: earned ? -amount : amount,
        clawback_mode: earned ? "take_back" : "repay",
        reason: earned ? "friend_reversed" : "friend_earned",
        idempotency_key: `friend:${row.id}:${side}:${state}`,
      })
      if (side === "sender") credited = result.entry.delta_credit_cents
    }
  }
  await db.execute(`update friend_reward set state = ?, reason = ?, order_id = ?,
    ordered_at = coalesce(ordered_at, ?), release_at = coalesce(?,release_at),
    earned_at = case when ? then clock_timestamp() else earned_at end,
    notified = notified or ? where id = ?`,
  [state, earned ? loss : next.reason, row.order_id ?? facts.orderId,
    facts.orderedAt ?? new Date(), next.release, state === "earned", state === "earned" && credited <= 0, id])
  return state === "earned" && credited > 0 ? row : undefined
}

export async function overview(db: Database) {
  const config = await configuration(db)
  const [totals] = await db.execute(`select count(*)::int joined,
    (count(*) filter (where state = 'pending'))::int pending,
    (count(*) filter (where state = 'earned'))::int earned,
    coalesce(sum((terms->>'sender')::int + (terms->>'friend')::int) filter (where state = 'earned'),0) points
    from friend_reward`)
  return { ...config, totals }
}

export async function historyPage(db: Database, offset: number, reference?: string) {
  const rows = await db.execute(`select id, state, joined_at,
    release_at, earned_at, reason, terms->>'sender' sender, terms->>'friend' friend
    from friend_reward
    ${reference ? "where order_id = ? or friend_id in (select id from loyalty_account where customer_id = ?)" : ""}
    order by joined_at desc, id limit 51 offset ?`, reference ? [reference, reference, offset] : [offset])
  return { rows: rows.slice(0, 50), more: rows.length > 50 }
}

export async function refusePending(db: Database, id: string, reason: string) {
  const rows = await db.execute(`update friend_reward
    set state = 'refused', reason = ? where id = ? and state in ('joined','ordered','pending') returning id`, [reason, id])
  return rows.length > 0
}
