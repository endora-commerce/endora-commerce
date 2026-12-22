import { randomUUID } from 'node:crypto';
import type { BackendServerHandle } from './test-server.js';
import { withSystemScope } from '../../src/tenancy/escape-hatch.js';

/**
 * Rows of `product_reviews` for the integration suite (`specs/215-product-reviews/`), written by SQL:
 * no route or Command writes a review before the module's customer API does, and a test of the
 * erasure or the counts should not depend on one.
 */

type Row = Record<string, unknown>;

async function insert(h: BackendServerHandle, table: string, values: Row): Promise<void> {
  const names = Object.keys(values);
  await withSystemScope(`product_reviews test: seed ${table}`, () =>
    h
      .em()
      .getConnection()
      .execute(
        `insert into "${table}" (${names.map((name) => `"${name}"`).join(', ')}) values (${names.map(() => '?').join(', ')})`,
        Object.values(values),
      ),
  );
}

export interface ReviewAuthor {
  readonly customerAccountId: string;
  readonly organizationId: string;
}

/** An approved four-star storefront review by `author` (authorless when null), with `overrides` in column names. */
export async function insertReview(
  h: BackendServerHandle,
  input: { readonly productId: string; readonly salesChannelId?: string; readonly author?: ReviewAuthor | null } & {
    readonly overrides?: Row;
  },
): Promise<string> {
  const id = randomUUID();
  await insert(h, 'product_reviews', {
    id,
    product_id: input.productId,
    sales_channel_id: input.salesChannelId ?? randomUUID(),
    language: 'en',
    rating: 4,
    status: 'approved',
    source: 'storefront',
    customer_account_id: input.author?.customerAccountId ?? null,
    organization_id: input.author?.organizationId ?? null,
    ...input.overrides,
  });
  return id;
}

/** An open report of `reviewId` by `reporter`, with `overrides` in column names. */
export async function insertReport(
  h: BackendServerHandle,
  reviewId: string,
  reporter: ReviewAuthor,
  overrides: Row = {},
): Promise<string> {
  const id = randomUUID();
  await insert(h, 'product_review_reports', {
    id,
    product_review_id: reviewId,
    customer_account_id: reporter.customerAccountId,
    organization_id: reporter.organizationId,
    reason: 'spam',
    ...overrides,
  });
  return id;
}

export async function insertAuthorWrite(h: BackendServerHandle, customerAccountId: string, at = new Date()): Promise<string> {
  const id = randomUUID();
  await insert(h, 'product_review_author_writes', { id, customer_account_id: customerAccountId, action: 'submit', at });
  return id;
}

/** A read across tenants, by SQL. */
export function readRows<T extends Row = Row>(h: BackendServerHandle, sql: string, params: unknown[] = []): Promise<T[]> {
  return withSystemScope('product_reviews test: read rows', async () =>
    (await h.em().getConnection().execute(sql, params)) as T[],
  );
}

/** Every row the files above wrote: the module has no other in the suite's database. */
export async function clearProductReviews(h: BackendServerHandle): Promise<void> {
  await withSystemScope('product_reviews test: clean up', async () => {
    const connection = h.em().getConnection();
    for (const table of ['product_reviews', 'product_review_rating_summaries', 'product_review_author_writes']) {
      await connection.execute(`delete from "${table}"`);
    }
  });
}
