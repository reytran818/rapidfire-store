import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261012082500 extends Migration {
  override async up(): Promise<void> {
    // Retire ownership in the same transaction as every staff URL or membership edit.
    // Script writes also retire the previous record, then install their new predecessor
    // in that transaction. Alt/rank edits never retire URL ownership.
    this.addSql(`create or replace function studio_photo_retire_image_ownership() returns trigger language plpgsql as $$
      begin
        if TG_OP = 'UPDATE' then
          if OLD.url is not distinct from NEW.url and OLD.product_id is not distinct from NEW.product_id and OLD.deleted_at is not distinct from NEW.deleted_at then
            return null;
          end if;
          update studio_photo_state set
            data = jsonb_set(data, '{active,images}', coalesce(data #> '{active,images}', '{}'::jsonb) - OLD.id),
            updated_at = clock_timestamp()
          where product_id in (OLD.product_id, NEW.product_id) and deleted_at is null and (data #> '{active,images}') ? OLD.id;
        else
          update studio_photo_state set
            data = jsonb_set(data, '{active,images}', coalesce(data #> '{active,images}', '{}'::jsonb) - OLD.id),
            updated_at = clock_timestamp()
          where product_id = OLD.product_id and deleted_at is null and (data #> '{active,images}') ? OLD.id;
        end if;
        return null;
      end;
    $$;`)
    this.addSql(`create trigger studio_photo_image_ownership after update of url, product_id, deleted_at or delete on image for each row execute function studio_photo_retire_image_ownership();`)
    this.addSql(`create or replace function studio_photo_retire_thumbnail_ownership() returns trigger language plpgsql as $$
      begin
        if TG_OP = 'DELETE' then
          update studio_photo_state set data = jsonb_set(data, '{active}', '{"images":{},"thumbnail":null}'::jsonb), updated_at = clock_timestamp()
          where product_id = OLD.id and deleted_at is null;
        elsif OLD.deleted_at is distinct from NEW.deleted_at then
          update studio_photo_state set data = jsonb_set(data, '{active}', '{"images":{},"thumbnail":null}'::jsonb), updated_at = clock_timestamp()
          where product_id = OLD.id and deleted_at is null;
        elsif OLD.thumbnail is distinct from NEW.thumbnail then
          update studio_photo_state set data = jsonb_set(data, '{active,thumbnail}', 'null'::jsonb), updated_at = clock_timestamp()
          where product_id = OLD.id and deleted_at is null and coalesce(data #> '{active,thumbnail}', 'null'::jsonb) <> 'null'::jsonb;
        end if;
        return null;
      end;
    $$;`)
    this.addSql(`create trigger studio_photo_thumbnail_ownership after update of thumbnail, deleted_at or delete on product for each row execute function studio_photo_retire_thumbnail_ownership();`)
  }

  override async down(): Promise<void> {
    this.addSql("drop trigger if exists studio_photo_image_ownership on image")
    this.addSql("drop trigger if exists studio_photo_thumbnail_ownership on product")
    this.addSql("drop function if exists studio_photo_retire_image_ownership()")
    this.addSql("drop function if exists studio_photo_retire_thumbnail_ownership()")
  }
}
