import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011050924 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "staff_role_assignment" drop constraint if exists "staff_role_assignment_user_id_unique";`);
    this.addSql(`alter table if exists "staff_flag" drop constraint if exists "staff_flag_target_type_target_id_flag_unique";`);
    this.addSql(`create table if not exists "staff_audit_entry" ("id" text not null, "actor_id" text null, "actor_role" text null, "action" text not null, "outcome" text not null default 'ok', "source" text not null default 'middleware', "method" text null, "path" text null, "status_code" integer null, "target_type" text null, "target_id" text null, "summary" text null, "changes" jsonb null, "amount" numeric null, "ip_digest" text null, "raw_amount" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "staff_audit_entry_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_audit_entry_deleted_at" ON "staff_audit_entry" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_audit_entry_created_at" ON "staff_audit_entry" ("created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_audit_entry_actor_id_created_at" ON "staff_audit_entry" ("actor_id", "created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_audit_entry_action_created_at" ON "staff_audit_entry" ("action", "created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_audit_entry_target_type_target_id" ON "staff_audit_entry" ("target_type", "target_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_audit_entry_ip_digest_action_created_at" ON "staff_audit_entry" ("ip_digest", "action", "created_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "staff_flag" ("id" text not null, "target_type" text check ("target_type" in ('order', 'customer')) not null, "target_id" text not null, "flag" text check ("flag" in ('wholesale', 'tester', 'rep_follow_up')) not null, "set_by" text null, "reason" text null, "resolved_at" timestamptz null, "resolved_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "staff_flag_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_flag_deleted_at" ON "staff_flag" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_staff_flag_target_type_target_id_flag_unique" ON "staff_flag" ("target_type", "target_id", "flag") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_flag_flag_resolved_at" ON "staff_flag" ("flag", "resolved_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "staff_note" ("id" text not null, "target_type" text check ("target_type" in ('order', 'customer')) not null, "target_id" text not null, "body" text not null, "author_id" text null, "kind" text not null default 'manual', "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "staff_note_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_note_deleted_at" ON "staff_note" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_note_target_type_target_id_created_at" ON "staff_note" ("target_type", "target_id", "created_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "staff_role_assignment" ("id" text not null, "user_id" text not null, "role" text not null, "assigned_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "staff_role_assignment_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_role_assignment_deleted_at" ON "staff_role_assignment" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_staff_role_assignment_user_id_unique" ON "staff_role_assignment" ("user_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "staff_audit_entry" cascade;`);

    this.addSql(`drop table if exists "staff_flag" cascade;`);

    this.addSql(`drop table if exists "staff_note" cascade;`);

    this.addSql(`drop table if exists "staff_role_assignment" cascade;`);
  }

}
