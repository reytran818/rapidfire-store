// DDL for the search document table. Shared by the module migration
// (src/modules/smart-search/migrations) and by ensureSearchSchema(), which
// creates the same objects at runtime when the migration has not been run
// (every statement is idempotent, so running both is harmless).

export const SEARCH_TABLE = "smart_search_doc"

export const CREATE_EXTENSION_SQL = `create extension if not exists pg_trgm`

export const CREATE_TABLE_SQL = `
create table if not exists "${SEARCH_TABLE}" (
  "feelings" text[] not null default '{}',
  "effects_source" text not null default 'staff',
  "product_id" text not null,
  "handle" text not null,
  "title" text not null,
  "title_norm" text not null,
  "thumbnail" text null,
  "brand" text null,
  "brand_slugs" text[] not null default '{}',
  "brand_names" text[] not null default '{}',
  "brand_text" text not null default '',
  "category_handles" text[] not null default '{}',
  "category_names" text[] not null default '{}',
  "subcategory" text null,
  "tier" text null,
  "strain_type" text null,
  "product_type" text null,
  "product_type_slug" text null,
  "size_keys" text[] not null default '{}',
  "sales_channel_ids" text[] not null default '{}',
  "variants" jsonb not null default '[]',
  "price_from" numeric null,
  "price_to" numeric null,
  "in_stock" boolean not null default false,
  "thc" numeric null,
  "featured" boolean not null default false,
  "on_sale" boolean not null default false,
  "rating" real null,
  "popularity" integer not null default 0,
  "product_created_at" timestamptz null,
  "meta_text" text not null default '',
  "name_text" text not null default '',
  "tsv" tsvector not null default ''::tsvector,
  "doc_hash" text not null,
  "refreshed_at" timestamptz not null default now(),
  "created_at" timestamptz not null default now(),
  "updated_at" timestamptz not null default now(),
  "deleted_at" timestamptz null,
  constraint "${SEARCH_TABLE}_pkey" primary key ("product_id")
)`

// tsv: full text (english stemming) over weighted fields.
// name_text / title_norm: trigram (typo tolerance, substring and prefix).
export const CREATE_INDEXES_SQL = [
  `create index if not exists "IDX_${SEARCH_TABLE}_tsv" on "${SEARCH_TABLE}" using gin ("tsv")`,
  `create index if not exists "IDX_${SEARCH_TABLE}_name_trgm" on "${SEARCH_TABLE}" using gin ("name_text" gin_trgm_ops)`,
  `create index if not exists "IDX_${SEARCH_TABLE}_title_trgm" on "${SEARCH_TABLE}" using gin ("title_norm" gin_trgm_ops)`,
  `create index if not exists "IDX_${SEARCH_TABLE}_title_prefix" on "${SEARCH_TABLE}" ("title_norm" text_pattern_ops)`,
  `create index if not exists "IDX_${SEARCH_TABLE}_handle" on "${SEARCH_TABLE}" ("handle")`,
  `create index if not exists "IDX_${SEARCH_TABLE}_categories" on "${SEARCH_TABLE}" using gin ("category_handles")`,
  `create index if not exists "IDX_${SEARCH_TABLE}_brands" on "${SEARCH_TABLE}" using gin ("brand_slugs")`,
  `create index if not exists "IDX_${SEARCH_TABLE}_sizes" on "${SEARCH_TABLE}" using gin ("size_keys")`,
]

export const DROP_TABLE_SQL = `drop table if exists "${SEARCH_TABLE}" cascade`

// Model spend per calendar month (UTC), in micro-dollars so the counter is an
// integer the database can add to atomically. One row per month; see budget.ts.
export const BUDGET_TABLE = "smart_search_budget"

export const CREATE_BUDGET_TABLE_SQL = `
create table if not exists "${BUDGET_TABLE}" (
  "month" text not null,
  "micro_usd" bigint not null default 0,
  "calls" integer not null default 0,
  "created_at" timestamptz not null default now(),
  "updated_at" timestamptz not null default now(),
  "deleted_at" timestamptz null,
  constraint "${BUDGET_TABLE}_pkey" primary key ("month")
)`

export const DROP_BUDGET_TABLE_SQL = `drop table if exists "${BUDGET_TABLE}" cascade`

export const FEELINGS_SCHEMA_STATEMENTS = [
  `alter table "${SEARCH_TABLE}" add column if not exists "feelings" text[] not null default '{}', add column if not exists "effects_source" text not null default 'staff'`,
  `create index if not exists "IDX_${SEARCH_TABLE}_feelings" on "${SEARCH_TABLE}" using gin ("feelings")`,
]

export const CHANNEL_STOCK_SCHEMA_STATEMENTS = [
  `alter table "${SEARCH_TABLE}" add column if not exists "in_stock_sales_channel_ids" text[] not null default '{}'`,
]

export const VARIANT_SCHEMA_STATEMENTS = [
  `alter table "${SEARCH_TABLE}" add column if not exists "variants" jsonb not null default '[]'`,
]

export const SCHEMA_STATEMENTS = [CREATE_EXTENSION_SQL, CREATE_TABLE_SQL, ...CREATE_INDEXES_SQL, CREATE_BUDGET_TABLE_SQL, ...FEELINGS_SCHEMA_STATEMENTS, ...CHANNEL_STOCK_SCHEMA_STATEMENTS, ...VARIANT_SCHEMA_STATEMENTS]
