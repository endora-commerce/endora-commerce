import type { EntityManager } from '@mikro-orm/postgresql';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';

/**
 * The rating summaries: counting a product's approved reviews, reading the counts, and repairing a
 * row that no longer agrees with the reviews (`specs/215-product-reviews/` research R-10).
 *
 * **Recounted, never adjusted.** Every Command that changes a product's approved reviews, or the
 * verification of one, calls {@link RatingSummaryService.recomputeProduct} inside its own
 * transaction. It counts the product's reviews again under a transaction-scoped advisory lock keyed
 * by the product, so two operators deciding on two reviews of one product serialise and the second
 * count sees the first decision. There is no `+1` to drift.
 *
 * A count crosses tenants by its nature, so the statement runs in the system scope whoever wrote the
 * review. It answers nothing but counts.
 */

export const RATING_SUMMARY_SCOPE_REASON = 'product_reviews: count the approved reviews of a product';

/** How many products one step of the drift repair compares. */
export const DRIFT_PAGE = 500;

/** The counts of one product over a set of channels and languages. */
export interface RatingSummary {
  readonly reviewCount: number;
  /** The reviews with a title or a body. */
  readonly textReviewCount: number;
  /** One decimal; null when nothing is counted. */
  readonly averageRating: number | null;
  /** The number of reviews rated 1, 2, 3, 4 and 5. */
  readonly distribution: readonly [number, number, number, number, number];
  readonly verifiedCount: number;
  /** Storefront reviews without a verification basis. Backend only: it decides the page's statement. */
  readonly unverifiedStorefrontCount: number;
}

export interface RatingSummaryQuery {
  /** The channels whose reviews are shown together; none answers an empty summary. */
  readonly channelIds: readonly string[];
  /** Only reviews of this language, matched by primary language (`pl` and `pl-PL` agree); null counts all. */
  readonly language?: string | null;
}

interface SummaryRow {
  product_id: string;
  language: string;
  review_count: number;
  text_review_count: number;
  rating_sum: number;
  count_1: number;
  count_2: number;
  count_3: number;
  count_4: number;
  count_5: number;
  verified_count: number;
  unverified_storefront_count: number;
}

/** What a product's rows should hold, from the reviews. */
const FRESH_COUNTS = `
  select "product_id", "sales_channel_id", "language",
         count(*)::int as "review_count",
         (count(*) filter (where "title" is not null or "body" is not null))::int as "text_review_count",
         sum("rating")::int as "rating_sum",
         (count(*) filter (where "rating" = 1))::int as "count_1",
         (count(*) filter (where "rating" = 2))::int as "count_2",
         (count(*) filter (where "rating" = 3))::int as "count_3",
         (count(*) filter (where "rating" = 4))::int as "count_4",
         (count(*) filter (where "rating" = 5))::int as "count_5",
         (count(*) filter (where "verified"))::int as "verified_count",
         (count(*) filter (where "source" = 'storefront' and "verification_basis" is null))::int as "unverified_storefront_count"
    from "product_reviews"
   where "status" = 'approved'`;

const COUNT_COLUMNS = [
  'review_count',
  'text_review_count',
  'rating_sum',
  'count_1',
  'count_2',
  'count_3',
  'count_4',
  'count_5',
  'verified_count',
  'unverified_storefront_count',
] as const;
const ROW_COLUMNS = ['product_id', 'sales_channel_id', 'language', ...COUNT_COLUMNS].map((c) => `"${c}"`).join(', ');

export class RatingSummaryService {
  constructor(private readonly emFactory: () => EntityManager) {}

  /**
   * Recount one product inside the caller's transaction, whose pending changes are flushed first.
   * A channel and language without an approved review keeps no row.
   */
  async recomputeProduct(em: EntityManager, productId: string): Promise<void> {
    if (!em.isInTransaction()) {
      throw new Error('RatingSummaryService.recomputeProduct needs a transaction: its lock is released with one.');
    }
    // command-coverage-ignore: a derived count set to what the reviews already say, inside the
    // Command that changed them, whose entry is the record; the drift repair changes no review.
    await em.flush();
    await inSystemScope(async () => {
      const run = (sql: string, params: unknown[]): Promise<unknown> =>
        em.getConnection().execute(sql, params, 'all', em.getTransactionContext());
      await run(`select pg_advisory_xact_lock(hashtext('product_reviews:summary:' || ?::text))`, [productId]);
      await run(
        `insert into "product_review_rating_summaries" (${ROW_COLUMNS}, "updated_at")
         select ${ROW_COLUMNS}, now() from (${FRESH_COUNTS} and "product_id" = ? group by 1, 2, 3) as "fresh"
         on conflict ("product_id", "sales_channel_id", "language") do update
            set ${COUNT_COLUMNS.map((c) => `"${c}" = excluded."${c}"`).join(', ')}, "updated_at" = excluded."updated_at"`,
        [productId],
      );
      await run(
        `delete from "product_review_rating_summaries" as "s"
          where "s"."product_id" = ?
            and not exists (
              select 1 from "product_reviews" as "r"
               where "r"."product_id" = "s"."product_id" and "r"."sales_channel_id" = "s"."sales_channel_id"
                 and "r"."language" = "s"."language" and "r"."status" = 'approved')`,
        [productId],
      );
    });
  }

  /**
   * Recount several products in one transaction. The locks are taken in ascending product id, so two
   * batches over overlapping products wait for each other instead of deadlocking.
   */
  async recomputeProducts(em: EntityManager, productIds: Iterable<string>): Promise<void> {
    const ordered = [...new Set([...productIds].map((id) => id.toLowerCase()))].sort();
    for (const productId of ordered) await this.recomputeProduct(em, productId);
  }

  /** The counts of one product over the queried channels and language. */
  async readSummary(query: RatingSummaryQuery & { readonly productId: string }): Promise<RatingSummary> {
    const rows = await this.#rows([query.productId], query);
    return summarise(rows);
  }

  /** The counts of a page of products, for the products that have a counted review. */
  async readListingSummaries(
    productIds: readonly string[],
    query: RatingSummaryQuery,
  ): Promise<ReadonlyMap<string, RatingSummary>> {
    const byProduct = new Map<string, SummaryRow[]>();
    for (const row of await this.#rows(productIds, query)) {
      const rows = byProduct.get(row.product_id);
      if (rows) rows.push(row);
      else byProduct.set(row.product_id, [row]);
    }
    return new Map([...byProduct].map(([productId, rows]) => [productId, summarise(rows)]));
  }

  /** Whether there is anything to compare — yes or no, so the maintenance run can ask outside a scope. */
  async hasWork(): Promise<boolean> {
    const rows = (await this.emFactory()
      .getConnection()
      .execute(
        `select exists (select 1 from "product_reviews") or exists (select 1 from "product_review_rating_summaries") as "any"`,
      )) as Array<{ any: boolean }>;
    return rows[0]?.any === true;
  }

  /**
   * Compare every product's rows with a fresh count, {@link DRIFT_PAGE} products at a time, and
   * recount the ones that differ. Answers the corrected products. Runs in the maintenance run's
   * system scope; a derived value set back to what the reviews say is no domain change and writes no
   * audit entry of its own.
   */
  async repairDrift(): Promise<string[]> {
    const repaired: string[] = [];
    let after: string | null = null;
    for (;;) {
      const page = await this.#productPage(after);
      if (page.length === 0) break;
      after = page[page.length - 1]!;
      for (const productId of await this.#drifted(page)) {
        await this.emFactory()
          .fork()
          .transactional((em) => this.recomputeProduct(em, productId));
        repaired.push(productId);
      }
      if (page.length < DRIFT_PAGE) break;
    }
    return repaired;
  }

  async #productPage(after: string | null): Promise<string[]> {
    const bound = after === null ? '' : 'where "product_id" > ?';
    const rows = (await this.emFactory()
      .getConnection()
      .execute(
        `select "product_id" from (
           (select distinct "product_id" from "product_reviews" ${bound} order by 1 limit ${DRIFT_PAGE})
           union
           (select distinct "product_id" from "product_review_rating_summaries" ${bound} order by 1 limit ${DRIFT_PAGE})
         ) as "known" order by "product_id" limit ${DRIFT_PAGE}`,
        after === null ? [] : [after, after],
      )) as Array<{ product_id: string }>;
    return rows.map((row) => row.product_id);
  }

  async #drifted(productIds: readonly string[]): Promise<string[]> {
    const ids = `{${productIds.join(',')}}`;
    const rows = (await this.emFactory()
      .getConnection()
      .execute(
        `with "fresh" as (${FRESH_COUNTS} and "product_id" = any(?::uuid[]) group by 1, 2, 3),
              "stored" as (select ${ROW_COLUMNS} from "product_review_rating_summaries" where "product_id" = any(?::uuid[]))
         select distinct "product_id" from (
           (select * from "fresh" except select * from "stored")
           union all
           (select * from "stored" except select * from "fresh")
         ) as "different" order by "product_id"`,
        [ids, ids],
      )) as Array<{ product_id: string }>;
    return rows.map((row) => row.product_id);
  }

  /** The stored rows: counts without a person or a tenant behind them (`@GlobalEntity`). */
  async #rows(productIds: readonly string[], query: RatingSummaryQuery): Promise<SummaryRow[]> {
    if (productIds.length === 0 || query.channelIds.length === 0) return [];
    const rows = (await this.emFactory()
      .getConnection()
      .execute(
        `select "product_id", "language", ${COUNT_COLUMNS.map((c) => `"${c}"`).join(', ')}
           from "product_review_rating_summaries"
          where "product_id" = any(?::uuid[]) and "sales_channel_id" = any(?::uuid[])`,
        [`{${productIds.join(',')}}`, `{${query.channelIds.join(',')}}`],
      )) as SummaryRow[];
    const language = query.language ?? null;
    return language === null ? rows : rows.filter((row) => primaryLanguage(row.language) === primaryLanguage(language));
  }
}

/** `pl` of `pl-PL`: the languages a reader of one reads of the other. */
export function primaryLanguage(tag: string): string {
  return tag.split('-', 1)[0]!.toLowerCase();
}

function summarise(rows: readonly SummaryRow[]): RatingSummary {
  const sum = (column: (typeof COUNT_COLUMNS)[number]): number => rows.reduce((total, row) => total + row[column], 0);
  const reviewCount = sum('review_count');
  return {
    reviewCount,
    textReviewCount: sum('text_review_count'),
    // Scaled before the division, so a half is rounded from an exact quotient.
    averageRating: reviewCount === 0 ? null : Math.round((sum('rating_sum') * 10) / reviewCount) / 10,
    distribution: [sum('count_1'), sum('count_2'), sum('count_3'), sum('count_4'), sum('count_5')],
    verifiedCount: sum('verified_count'),
    unverifiedStorefrontCount: sum('unverified_storefront_count'),
  };
}

/** Widened once: a caller already in the system scope adds no second record of it. */
function inSystemScope<T>(run: () => Promise<T>): Promise<T> {
  return getTenantContext()?.mode === 'system' ? run() : withSystemScope(RATING_SUMMARY_SCOPE_REASON, run);
}
