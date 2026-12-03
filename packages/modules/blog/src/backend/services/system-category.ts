import type { EntityManager } from '@mikro-orm/postgresql';
import { DEFAULT_BLOG_CATEGORY_ID } from '../entities/blog-category.entity.js';

/**
 * The id of the live system `Default` category, or `null` when there is none.
 *
 * `blog_categories` holds no unique key for the system row, and an instance
 * that booted the API and the worker together before issue #2130 can hold two:
 * the one bound to the channels, and an orphan the losing process left behind.
 * So the choice is deterministic rather than whatever `limit 1` returns: the
 * well-known `DEFAULT_BLOG_CATEGORY_ID` first, then a row bound to at least one
 * channel, then the oldest, then the lowest id.
 *
 * The one selector for the seed and for every fallback to the default
 * category, so they cannot pick different rows.
 */
export async function findSystemCategoryId(
  em: Pick<EntityManager, 'execute'>,
): Promise<string | null> {
  const rows = (await em.execute(
    `select c.id::text as id
       from blog_categories c
      where c.is_system = true and c.deleted_at is null
      order by (c.id = ?) desc,
               exists (select 1 from blog_category_sales_channels b
                        where b.blog_category_id = c.id and b.deleted_at is null) desc,
               c.created_at asc,
               c.id asc
      limit 1`,
    [DEFAULT_BLOG_CATEGORY_ID],
  )) as Array<{ id: string }>;
  return rows[0]?.id ?? null;
}
