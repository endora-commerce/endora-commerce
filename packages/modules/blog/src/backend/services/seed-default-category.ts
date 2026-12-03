import type { EntityManager } from '@mikro-orm/postgresql';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { DEFAULT_BLOG_CATEGORY_ID } from '../entities/blog-category.entity.js';
import { findSystemCategoryId } from './system-category.js';

/**
 * SeedDefaultCategory — feature 016 / R11.
 *
 * Idempotent boot reconciler. On first run, creates a single
 * `is_system = true` Category named "Default" (slug: 'default') and
 * attaches it to every existing Sales Channel. On subsequent runs, when
 * a system row already exists, the reconciler **does nothing** — admin
 * edits to name / slug / scope / description / image / metadata are
 * preserved (FR-004).
 *
 * Newly added Sales Channels do NOT get auto-attached to `Default` —
 * the admin attaches them explicitly through the Categories editor. This
 * matches the spec's R11 decision and avoids re-attaching a channel an
 * admin has intentionally detached.
 *
 * **Safe to run in two processes at once (issue #2130).** The API and the
 * worker both run this at boot, and on a fresh database both find no system
 * row. `blog_categories` has no unique key for that row, so the category is
 * created under the well-known {@link DEFAULT_BLOG_CATEGORY_ID} and the
 * primary key arbitrates: `on conflict ("id") do nothing`. The process whose
 * insert returns the row writes the channel bindings in the same transaction,
 * so the other process, whose insert waited for that commit, reads back a
 * category already bound to its channels. A live system row found first is
 * kept, so an instance whose `Default` predates the fixed id never gets a
 * second one.
 *
 * The reconciler runs all reads + writes through the caller's single
 * EntityManager so its behaviour is consistent across MikroORM transaction
 * boundaries (tests + production share the same path).
 */
export async function seedDefaultCategory(
  emFactory: () => EntityManager,
): Promise<{ categoryId: string; created: boolean }> {
  const em = emFactory();

  const existing = await findSystemCategoryId(em);
  if (existing !== null) return { categoryId: existing, created: false };

  return em.transactional(async (tx) => {
    const inserted = (await tx.execute(
      `insert into blog_categories
         (id, slug, name, enabled, is_system, position, version, created_at, updated_at)
         values
         (?, 'default', '{"en-US":"Default"}'::jsonb, true, true, 0, 1, now(), now())
       on conflict ("id") do nothing
       returning id::text as id`,
      [DEFAULT_BLOG_CATEGORY_ID],
    )) as Array<{ id: string }>;

    if (inserted.length === 0) {
      // Another process booting beside this one created it first; its insert
      // and its bindings committed together before this insert returned.
      // Read once, never retried: a row under the fixed id that is not a live
      // system category is an operator's or a repair's to settle.
      const winner = await findSystemCategoryId(tx);
      if (winner === null) {
        throw new Error(
          `blog: the default category ${DEFAULT_BLOG_CATEGORY_ID} exists but is not a live ` +
            'system category (is_system = false or soft-deleted), so the boot seed will not ' +
            'create a second one. Restore that row or remove it.',
        );
      }
      return { categoryId: winner, created: false };
    }

    /**
     * The kernel's own entity, not `select id from sales_channels` (feature 075,
     * D-87). `sales_channels` is the kernel's table since feature 072 moved the
     * resolution machinery there, and a module relating into the kernel by ORM is
     * the sanctioned access. It reads through the same transaction as the inserts
     * around it, so the enumeration and the bindings share one connection.
     */
    const channels = await tx.find(SalesChannel, {}, { fields: ['id'] });
    if (channels.length > 0) {
      // No conflict target. The category is new, so its primary-key pairs are
      // free; the clause is for the live-slug index, where a channel may already
      // hold another category at the slug `default`. That channel is left
      // unbound, for the admin to settle, rather than failing the boot.
      await tx.execute(
        `insert into blog_category_sales_channels
           (blog_category_id, sales_channel_id, slug)
         select ?, c.id::uuid, 'default'
           from jsonb_array_elements_text(?::jsonb) as c(id)
         on conflict do nothing`,
        [DEFAULT_BLOG_CATEGORY_ID, JSON.stringify(channels.map((c) => c.id).sort())],
      );
    }

    return { categoryId: DEFAULT_BLOG_CATEGORY_ID, created: true };
  });
}
