import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// Private to the loyalty transaction. No graph relation exposing the other party.
export class Migration20261230123000 extends Migration {
  override async up() {
    this.addSql(`create table friend_setting (
      singleton boolean primary key default true check (singleton),
      settings jsonb not null, enabled_since timestamptz not null default clock_timestamp()
    )`)
    // Redemption can pause invitations independently of ordinary cash back.
    this.addSql(`create function reset_friend_activation() returns trigger language plpgsql as $$
      begin
        update friend_setting set enabled_since = clock_timestamp();
        return new;
      end
    $$`)
    this.addSql(`create trigger reset_friend_activation after update of max_redeem_percent on loyalty_setting
      for each row when (new.key = 'default' and (old.max_redeem_percent > 0) <> (new.max_redeem_percent > 0))
      execute function reset_friend_activation()`)
    this.addSql(`create table friend_code (
      account_id text primary key references loyalty_account(id), code text unique not null
    )`)
    this.addSql(`create table friend_visit (
      digest text primary key, sender_id text references friend_code(account_id) on delete cascade,
      visited_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null
    )`)
    this.addSql("create index friend_visit_expiry on friend_visit(expires_at)")
    this.addSql(`create table friend_reward (
      id uuid primary key default gen_random_uuid(),
      sender_id text not null references loyalty_account(id),
      friend_id text unique not null references loyalty_account(id),
      order_id text unique, terms jsonb not null, reason text,
      state text not null default 'joined' check (state in ('joined','ordered','pending','earned','refused','reversed')),
      joined_at timestamptz not null default clock_timestamp(), ordered_at timestamptz,
      release_at timestamptz, earned_at timestamptz, notified boolean not null default false
    )`)
    this.addSql("create index friend_sender_earned on friend_reward(sender_id, earned_at)")
    // The erasure engine replaces customer_id on the retained financial parent.
    this.addSql(`create function detach_friend_account() returns trigger language plpgsql as $$
      begin
        delete from friend_code where account_id = old.id;
        update friend_reward set notified = true,
          reason = case when state in ('joined','ordered','pending') then 'account_removed' else reason end,
          state = case when state in ('joined','ordered','pending') then 'refused' else state end
        where sender_id = old.id or friend_id = old.id;
        return new;
      end
    $$`)
    this.addSql(`create trigger detach_friend_account after update of customer_id on loyalty_account
      for each row when (old.customer_id is distinct from new.customer_id) execute function detach_friend_account()`)
  }

  override async down() {
    this.addSql("drop trigger reset_friend_activation on loyalty_setting")
    this.addSql("drop function reset_friend_activation()")
    this.addSql("drop trigger detach_friend_account on loyalty_account")
    this.addSql("drop function detach_friend_account()")
    this.addSql("drop table friend_visit, friend_code, friend_reward, friend_setting")
  }
}
