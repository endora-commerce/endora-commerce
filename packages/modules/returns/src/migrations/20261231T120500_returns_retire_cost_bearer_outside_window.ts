import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3896 — retires `returns.default_cost_bearer_outside_window` for
 * `returns.return_shipping_cost_bearer`, which says who pays for sending the goods back and is
 * shown to the customer.
 *
 * - A stored `shop` — the shop-wide value or a channel's — is copied to the new code at the same
 *   scope: that shop paid, and from now on it says so.
 * - A stored `customer` is not carried over: the customer was never told, and the new setting is
 *   what tells them. Under a copied shop-wide `shop`, though, such a channel would inherit it, so
 *   it is given `unstated` there instead.
 * - The old setting row goes, and with it its channel values and scopes (`on delete cascade`).
 *
 * `settings` and `setting_values` are the platform's tables, which a module's migration may write
 * (`specs/conventions/module-migrations.md` item 4a, R2's kernel exclusion). The new code's row is
 * made by the boot reconciler from this module's manifest, after the migrations; on a database that
 * has not started on this release yet it is not there, so it is made here as the reconciler would,
 * in the old row's group, and the reconciler brings its name and description in line on the next
 * boot. A value the new row already holds is never overwritten, so the migration runs twice to the
 * same end. Nothing is done where the old row is gone.
 *
 * `down()` does nothing: the old declaration is gone, and the reconciler would not keep a row of it.
 */
export class Migration20261231T120500ReturnsRetireCostBearerOutsideWindow extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      do $$
      declare
        old_setting record;
        new_id uuid;
        shop_wide_shop boolean;
      begin
        select "id", "group_id", "global_value" into old_setting
          from "settings" where "code" = 'returns.default_cost_bearer_outside_window';
        if not found then
          return;
        end if;

        shop_wide_shop := coalesce(old_setting."global_value" #>> '{}' = 'shop', false);

        if shop_wide_shop or exists (
          select 1 from "setting_values" v where v."setting_id" = old_setting."id" and v."value" #>> '{}' = 'shop'
        ) then
          select "id" into new_id from "settings" where "code" = 'returns.return_shipping_cost_bearer';
          if new_id is null then
            new_id := gen_random_uuid();
            insert into "settings"
              ("id", "code", "name", "group_id", "value_type", "default_value", "owner_module",
               "enum_options", "created_at", "updated_at")
            values
              (new_id, 'returns.return_shipping_cost_bearer', 'Who pays for sending the goods back',
               old_setting."group_id", 'string', '"unstated"'::jsonb, 'returns',
               '["unstated","customer","shop"]'::jsonb, now(), now());
          end if;

          if shop_wide_shop then
            update "settings" set "global_value" = '"shop"'::jsonb, "updated_at" = now()
             where "id" = new_id and "global_value" is null;
          end if;

          insert into "setting_values" ("id", "setting_id", "sales_channel_id", "value", "created_at", "updated_at")
          select gen_random_uuid(), new_id, v."sales_channel_id",
                 case when v."value" #>> '{}' = 'shop' then '"shop"'::jsonb else '"unstated"'::jsonb end,
                 now(), now()
            from "setting_values" v
           where v."setting_id" = old_setting."id"
             and (v."value" #>> '{}' = 'shop' or shop_wide_shop)
          on conflict ("setting_id", "sales_channel_id") do nothing;
        end if;

        delete from "settings" where "id" = old_setting."id";
      end
      $$;
    `);
  }

  override async down(): Promise<void> {
    // Deliberately empty: see the class comment.
  }
}
