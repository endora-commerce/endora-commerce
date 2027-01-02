import { randomUUID } from 'node:crypto';
import type { MikroORM } from '@mikro-orm/postgresql';
import { migrations } from '@endora-commerce/mod-product-reviews/migrations';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupMigratorTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `product_reviews`' schema, read back from the database its migration produced
 * (`specs/215-product-reviews/data-model.md` §§1–4, T008, T094).
 *
 * Asserted from the catalogue and by writing rows the checks have to refuse: checks, cascades and
 * partial indexes are properties no entity declaration carries. The last cases drive a
 * migration's `down` and `up` in place — nothing references the module's tables — which is why the file
 * takes a database of its own (`setupMigratorTestDb`, `test/migrator-driving-tests.ts`).
 */

type MigrationClass = (typeof migrations)[number];

function migrationNamed(suffix: string): MigrationClass {
  const found = migrations.find((migration) => migration.name.endsWith(suffix));
  if (!found) throw new Error(`product_reviews: the migration ${suffix} is not exported from ./migrations.`);
  return found;
}

const TABLES = [
  'product_review_author_writes',
  'product_review_rating_summaries',
  'product_review_reports',
  'product_review_requests',
  'product_reviews',
];

const uuid = { data_type: 'uuid', len: null };
const integer = { data_type: 'integer', len: null };
const text = { data_type: 'text', len: null };
const timestamp = { data_type: 'timestamp with time zone', len: null };
const varchar = (len: number) => ({ data_type: 'character varying', len });
const required = (type: { data_type: string; len: number | null }, columnDefault: string | null = null) => ({
  ...type,
  is_nullable: 'NO',
  column_default: columnDefault,
});
const optional = (type: { data_type: string; len: number | null }) => ({
  ...type,
  is_nullable: 'YES',
  column_default: null,
});

describe('product_reviews schema (data-model §§1–4)', () => {
  let db: TestDb;
  let orm: MikroORM;

  beforeAll(async () => {
    db = await setupMigratorTestDb();
    orm = db.orm;
  });

  afterAll(async () => {
    await db.close();
  });

  async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await orm.em.getConnection().execute(sql, params)) as T[];
  }

  async function run(direction: 'up' | 'down', suffix = 'ProductReviewsInit'): Promise<void> {
    const Migration = migrationNamed(suffix);
    const migration = new Migration(orm.em.getDriver(), orm.config);
    await migration[direction]();
    const connection = orm.em.getConnection();
    for (const query of migration.getQueries()) await connection.execute(query as string);
    migration.reset();
  }

  async function columns(table: string): Promise<Record<string, unknown>> {
    const found = await rows<{ column_name: string } & Record<string, unknown>>(
      `select column_name, data_type, is_nullable, column_default, character_maximum_length as len
         from information_schema.columns
        where table_schema = current_schema() and table_name = ?`,
      [table],
    );
    return Object.fromEntries(found.map(({ column_name: name, ...rest }) => [name, rest]));
  }

  async function indexDefinitions(table: string): Promise<string[]> {
    const found = await rows<{ indexdef: string }>(
      `select indexdef from pg_indexes where schemaname = current_schema() and tablename = ?`,
      [table],
    );
    return found.map((row) => row.indexdef.replace(/\s+/g, ' '));
  }

  async function tables(): Promise<string[]> {
    const found = await rows<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = current_schema() and table_name in (${TABLES.map(() => '?').join(', ')})
        order by table_name`,
      TABLES,
    );
    return found.map((row) => row.table_name);
  }

  async function insert(table: string, values: Record<string, unknown>): Promise<void> {
    const names = Object.keys(values);
    await rows(
      `insert into "${table}" (${names.map((name) => `"${name}"`).join(', ')}) values (${names.map(() => '?').join(', ')})`,
      Object.values(values),
    );
  }

  /** A pending storefront review by a fresh customer, with `overrides` on top. */
  async function insertReview(overrides: Record<string, unknown> = {}): Promise<string> {
    const id = randomUUID();
    await insert('product_reviews', {
      id,
      product_id: randomUUID(),
      sales_channel_id: randomUUID(),
      language: 'en',
      rating: 4,
      status: 'pending',
      source: 'storefront',
      customer_account_id: randomUUID(),
      organization_id: randomUUID(),
      ...overrides,
    });
    return id;
  }

  async function insertReport(reviewId: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const id = randomUUID();
    await insert('product_review_reports', {
      id,
      product_review_id: reviewId,
      customer_account_id: randomUUID(),
      organization_id: randomUUID(),
      reason: 'spam',
      ...overrides,
    });
    return id;
  }

  /** A scheduled request of a fresh order, with `overrides` on top. */
  async function insertRequest(overrides: Record<string, unknown> = {}): Promise<string> {
    const id = randomUUID();
    await insert('product_review_requests', {
      id,
      order_id: randomUUID(),
      customer_account_id: randomUUID(),
      organization_id: randomUUID(),
      sales_channel_id: randomUUID(),
      due_at: '2026-12-01T10:00:00.000Z',
      ...overrides,
    });
    return id;
  }

  const AUTHORLESS = { customer_account_id: null, organization_id: null };
  const IMPORTED = { ...AUTHORLESS, source: 'import' };
  const NOW = '2026-12-01T10:00:00.000Z';

  it('is a migration the migrator executed — the registration is the claim that it runs', async () => {
    const executed = await orm.migrator.getExecuted();
    const names = executed.map((migration) => migration.name);
    for (const migration of migrations) expect(names).toContain(migration.name);
  });

  it('creates the five tables of the module', async () => {
    expect(await tables()).toEqual(TABLES);
  });

  it('shapes `product_reviews` per data-model §1', async () => {
    expect(await columns('product_reviews')).toEqual({
      id: required(uuid, 'gen_random_uuid()'),
      product_id: required(uuid),
      sales_channel_id: required(uuid),
      language: required(varchar(16)),
      rating: required({ data_type: 'smallint', len: null }),
      title: optional(varchar(120)),
      body: optional(text),
      display_name: optional(varchar(60)),
      status: required(varchar(16)),
      rejection_reason: optional(varchar(32)),
      internal_note: optional(text),
      verified: required({ data_type: 'boolean', len: null }, 'false'),
      verification_basis: optional(varchar(16)),
      verified_order_id: optional(uuid),
      verified_checked_at: optional(timestamp),
      verified_returns_checked: required({ data_type: 'boolean', len: null }, 'true'),
      authored_at: required(timestamp, 'now()'),
      redacted_at: optional(timestamp),
      redacted_by_admin_user_id: optional(uuid),
      redaction_reason: optional(varchar(32)),
      source: required(varchar(16)),
      external_source: optional(varchar(64)),
      external_id: optional(varchar(128)),
      customer_account_id: optional(uuid),
      organization_id: optional(uuid),
      reply_body: optional(text),
      reply_admin_user_id: optional(uuid),
      replied_at: optional(timestamp),
      reply_updated_at: optional(timestamp),
      open_report_count: required(integer, '0'),
      moderated_by_admin_user_id: optional(uuid),
      status_changed_at: required(timestamp, 'now()'),
      pending_notified_at: optional(timestamp),
      created_at: required(timestamp, 'now()'),
      updated_at: required(timestamp, 'now()'),
      version: required(integer, '1'),
    });
  });

  it('shapes `product_review_reports` per data-model §2', async () => {
    expect(await columns('product_review_reports')).toEqual({
      id: required(uuid, 'gen_random_uuid()'),
      product_review_id: required(uuid),
      customer_account_id: required(uuid),
      organization_id: required(uuid),
      reason: required(varchar(32)),
      status: required(varchar(16), "'open'::character varying"),
      resolved_by_admin_user_id: optional(uuid),
      resolved_at: optional(timestamp),
      created_at: required(timestamp, 'now()'),
    });
  });

  it('shapes `product_review_rating_summaries` per data-model §3', async () => {
    expect(await columns('product_review_rating_summaries')).toEqual({
      product_id: required(uuid),
      sales_channel_id: required(uuid),
      language: required(varchar(16)),
      review_count: required(integer),
      text_review_count: required(integer),
      rating_sum: required(integer),
      count_1: required(integer),
      count_2: required(integer),
      count_3: required(integer),
      count_4: required(integer),
      count_5: required(integer),
      verified_count: required(integer),
      unverified_storefront_count: required(integer),
      updated_at: required(timestamp, 'now()'),
    });
  });

  it('shapes `product_review_author_writes` per data-model §3a', async () => {
    expect(await columns('product_review_author_writes')).toEqual({
      id: required(uuid, 'gen_random_uuid()'),
      customer_account_id: required(uuid),
      action: required(varchar(8)),
      at: required(timestamp, 'now()'),
    });
  });

  it('shapes `product_review_requests` per data-model §4, with no token in it', async () => {
    expect(await columns('product_review_requests')).toEqual({
      id: required(uuid, 'gen_random_uuid()'),
      order_id: required(uuid),
      customer_account_id: required(uuid),
      organization_id: required(uuid),
      sales_channel_id: required(uuid),
      status: required(varchar(16), "'scheduled'::character varying"),
      skip_reason: optional(varchar(32)),
      due_at: required(timestamp),
      sent_at: optional(timestamp),
      sending_since: optional(timestamp),
      created_at: required(timestamp, 'now()'),
      updated_at: required(timestamp, 'now()'),
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['a plain storefront review', {}],
    ['a rejected review with its reason', { status: 'rejected', rejection_reason: 'spam' }],
    [
      'a review verified by an order',
      { verified: true, verification_basis: 'order', verified_order_id: randomUUID() },
    ],
    // Kept when the badge is removed, so that a settlement can restore it for that order (FR-019).
    ['a review without the badge that keeps the order that had earned it', { verified_order_id: randomUUID() }],
    ['an order-verified review whose order was erased', { ...AUTHORLESS, verified: true, verification_basis: 'order' }],
    ['a nameless imported review', { ...IMPORTED, external_source: 'magento2', external_id: randomUUID() }],
    ['an imported review verified at its source', { ...IMPORTED, verified: true, verification_basis: 'source' }],
    ['a review with a reply', { reply_body: 'Thank you.', replied_at: NOW, reply_admin_user_id: randomUUID() }],
    [
      'a redacted review',
      { redacted_at: NOW, redacted_by_admin_user_id: randomUUID(), redaction_reason: 'personal_data' },
    ],
  ])('accepts %s', async (_name, overrides) => {
    await expect(insertReview(overrides)).resolves.toBeDefined();
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['a rating of 0', { rating: 0 }, /product_reviews_rating_chk/],
    ['a rating of 6', { rating: 6 }, /product_reviews_rating_chk/],
    ['an unknown status', { status: 'archived' }, /product_reviews_status_chk/],
    ['an unknown source', { source: 'api' }, /product_reviews_source_chk/],
    ['a body over 5000 characters', { body: 'x'.repeat(5001) }, /product_reviews_body_chk/],
    ['an internal note over 1000 characters', { internal_note: 'x'.repeat(1001) }, /product_reviews_internal_note_chk/],
    [
      'a reply over 2000 characters',
      { reply_body: 'x'.repeat(2001), replied_at: NOW },
      /product_reviews_reply_body_chk/,
    ],
    ['a rejection reason on a pending review', { rejection_reason: 'spam' }, /product_reviews_rejection_state_chk/],
    [
      'an unknown rejection reason',
      { status: 'rejected', rejection_reason: 'low_rating' },
      /product_reviews_rejection_reason_chk/,
    ],
    ['an account without an organisation', { organization_id: null }, /product_reviews_attribution_chk/],
    ['an organisation without an account', { customer_account_id: null }, /product_reviews_attribution_chk/],
    ['an external source without an id', { ...IMPORTED, external_source: 'magento2' }, /product_reviews_external_chk/],
    ['an external id without a source', { ...IMPORTED, external_id: '17' }, /product_reviews_external_chk/],
    ['a reply without its date', { reply_body: 'Thank you.' }, /product_reviews_reply_chk/],
    ['a reply date without a reply', { replied_at: NOW }, /product_reviews_reply_chk/],
    ['verified without a basis', { verified: true }, /product_reviews_verified_chk/],
    ['a basis without verified', { verification_basis: 'order' }, /product_reviews_verified_chk/],
    [
      'an unknown basis',
      { verified: true, verification_basis: 'manual' },
      /product_reviews_verification_basis_chk/,
    ],
    [
      'basis `source` on a storefront review',
      { verified: true, verification_basis: 'source' },
      /product_reviews_basis_source_chk/,
    ],
    [
      'basis `order` on an imported review',
      { ...IMPORTED, verified: true, verification_basis: 'order' },
      /product_reviews_basis_source_chk/,
    ],
    [
      'a verifying order on an imported review',
      { ...IMPORTED, verified_order_id: randomUUID() },
      /product_reviews_verified_order_chk/,
    ],
    [
      'a verifying order with basis `source`',
      { ...IMPORTED, verified: true, verification_basis: 'source', verified_order_id: randomUUID() },
      /product_reviews_verified_order_chk/,
    ],
    [
      'a redaction without its administrator',
      { redacted_at: NOW, redaction_reason: 'offensive' },
      /product_reviews_redaction_chk/,
    ],
    [
      'a redaction without its reason',
      { redacted_at: NOW, redacted_by_admin_user_id: randomUUID() },
      /product_reviews_redaction_chk/,
    ],
    ['a redaction reason without a redaction', { redaction_reason: 'other' }, /product_reviews_redaction_chk/],
    [
      'an unknown redaction reason',
      { redacted_at: NOW, redacted_by_admin_user_id: randomUUID(), redaction_reason: 'low_rating' },
      /product_reviews_redaction_reason_chk/,
    ],
    ['a negative count of open reports', { open_report_count: -1 }, /product_reviews_open_report_count_chk/],
  ])('refuses %s', async (_name, overrides, constraint) => {
    await expect(insertReview(overrides)).rejects.toThrow(constraint);
  });

  it('holds one review per customer and product, and any number of authorless ones (FR-014)', async () => {
    const productId = randomUUID();
    const author = { product_id: productId, customer_account_id: randomUUID(), organization_id: randomUUID() };
    await insertReview(author);
    await expect(insertReview(author)).rejects.toThrow(/product_reviews_author_product_uq/);
    await insertReview({ ...author, product_id: randomUUID() });
    await insertReview({ product_id: productId, ...AUTHORLESS });
    await expect(insertReview({ product_id: productId, ...AUTHORLESS })).resolves.toBeDefined();
  });

  it('holds one review per external source and id (FR-053)', async () => {
    const external = { ...IMPORTED, external_source: 'magento2', external_id: randomUUID() };
    await insertReview(external);
    await expect(insertReview(external)).rejects.toThrow(/product_reviews_external_uq/);
    await expect(insertReview({ ...external, external_source: 'woocommerce' })).resolves.toBeDefined();
  });

  it('holds a report to its reasons, its states and one per reporter', async () => {
    const reviewId = await insertReview();
    const reporter = { customer_account_id: randomUUID() };
    await insertReport(reviewId, reporter);
    await expect(insertReport(reviewId, reporter)).rejects.toThrow(/product_review_reports_reporter_uq/);
    await expect(insertReport(reviewId, { reason: 'boring' })).rejects.toThrow(/product_review_reports_reason_chk/);
    await expect(insertReport(reviewId, { status: 'archived', resolved_at: NOW })).rejects.toThrow(
      /product_review_reports_status_chk/,
    );
    await expect(insertReport(reviewId, { resolved_at: NOW })).rejects.toThrow(/product_review_reports_resolved_chk/);
    await expect(insertReport(reviewId, { status: 'closed' })).rejects.toThrow(/product_review_reports_resolved_chk/);
    await expect(insertReport(reviewId, { status: 'dismissed', resolved_at: NOW })).resolves.toBeDefined();
    await expect(insertReport(randomUUID())).rejects.toThrow(/foreign key/i);
  });

  it('cascades a deleted review to its reports and to no other', async () => {
    const removed = await insertReview();
    const kept = await insertReview();
    await insertReport(removed);
    const keptReport = await insertReport(kept);
    await rows(`delete from "product_reviews" where "id" = ?`, [removed]);
    const left = await rows<{ id: string }>(
      `select "id" from "product_review_reports" where "product_review_id" in (?, ?)`,
      [removed, kept],
    );
    expect(left).toEqual([{ id: keptReport }]);
  });

  it('refuses a summary that counts nothing or whose distribution does not add up', async () => {
    const summary = {
      product_id: randomUUID(),
      sales_channel_id: randomUUID(),
      language: 'en',
      review_count: 2,
      text_review_count: 1,
      rating_sum: 9,
      count_1: 0,
      count_2: 0,
      count_3: 0,
      count_4: 1,
      count_5: 1,
      verified_count: 1,
      unverified_storefront_count: 1,
    };
    await insert('product_review_rating_summaries', summary);
    await expect(insert('product_review_rating_summaries', summary)).rejects.toThrow(
      /product_review_rating_summaries_pkey/,
    );
    await expect(
      insert('product_review_rating_summaries', { ...summary, language: 'pl', count_5: 0 }),
    ).rejects.toThrow(/product_review_rating_summaries_distribution_chk/);
    await expect(
      insert('product_review_rating_summaries', {
        ...summary,
        language: 'pl',
        review_count: 0,
        rating_sum: 0,
        count_4: 0,
        count_5: 0,
      }),
    ).rejects.toThrow(/product_review_rating_summaries_review_count_chk/);
  });

  it('holds an author write to its three actions', async () => {
    for (const action of ['submit', 'edit', 'delete']) {
      await insert('product_review_author_writes', { customer_account_id: randomUUID(), action });
    }
    await expect(
      insert('product_review_author_writes', { customer_account_id: randomUUID(), action: 'read' }),
    ).rejects.toThrow(/product_review_author_writes_action_chk/);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a scheduled request', {}],
    ['a sent request', { status: 'sent', sent_at: NOW }],
    ['a cancelled request', { status: 'cancelled', skip_reason: 'order_cancelled' }],
    ...['no_consent', 'late', 'nothing_to_review', 'disabled', 'no_recipient', 'logged'].map(
      (reason): [string, Record<string, unknown>] => [`a request skipped for ${reason}`, { status: 'skipped', skip_reason: reason }],
    ),
  ])('accepts %s', async (_name, overrides) => {
    await expect(insertRequest(overrides)).resolves.toBeDefined();
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['an unknown request status', { status: 'failed' }, /product_review_requests_status_chk/],
    // Consent is given in advance, not taken back afterwards (ruling OQ-3).
    ['the reason `opted_out`', { status: 'skipped', skip_reason: 'opted_out' }, /product_review_requests_skip_reason_chk/],
    ['a skipped request without a reason', { status: 'skipped' }, /product_review_requests_skip_state_chk/],
    ['a reason on a scheduled request', { skip_reason: 'late' }, /product_review_requests_skip_state_chk/],
    ['a sent request without its date', { status: 'sent' }, /product_review_requests_sent_chk/],
    ['a date on a request that was not sent', { sent_at: NOW }, /product_review_requests_sent_chk/],
  ])('refuses %s', async (_name, overrides, constraint) => {
    await expect(insertRequest(overrides)).rejects.toThrow(constraint);
  });

  it('holds one request per order (FR-060)', async () => {
    const order = { order_id: randomUUID() };
    await insertRequest(order);
    await expect(insertRequest(order)).rejects.toThrow(/product_review_requests_order_uq/);
  });

  it('indexes the reads the data model names', async () => {
    expect(await indexDefinitions('product_reviews')).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /product_reviews_public_idx .*\(product_id, status, sales_channel_id, language, created_at DESC\)/,
        ),
        expect.stringMatching(/product_reviews_queue_idx .*\(status, status_changed_at\)/),
        expect.stringMatching(
          /UNIQUE INDEX product_reviews_author_product_uq .*\(customer_account_id, product_id\) WHERE \(customer_account_id IS NOT NULL\)/,
        ),
        expect.stringMatching(/product_reviews_author_idx .*\(customer_account_id, created_at\)/),
        expect.stringMatching(/product_reviews_organization_idx .*\(organization_id\)/),
        expect.stringMatching(
          /UNIQUE INDEX product_reviews_external_uq .*\(external_source, external_id\) WHERE \(external_id IS NOT NULL\)/,
        ),
        expect.stringMatching(/product_reviews_reported_idx .*\(open_report_count\) WHERE \(open_report_count > 0\)/),
        expect.stringMatching(
          /product_reviews_verified_order_idx .*\(verified_order_id\) WHERE \(verified_order_id IS NOT NULL\)/,
        ),
        expect.stringMatching(/product_reviews_recheck_idx .*\(verified_checked_at\) WHERE .*'order'/),
      ]),
    );
    expect(await indexDefinitions('product_review_reports')).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/\(product_review_id, status\)/),
        expect.stringMatching(/\(organization_id\)/),
        expect.stringMatching(/\(customer_account_id\)/),
      ]),
    );
    expect(await indexDefinitions('product_review_rating_summaries')).toEqual(
      expect.arrayContaining([expect.stringMatching(/\(sales_channel_id, product_id\)/)]),
    );
    expect(await indexDefinitions('product_review_requests')).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/product_review_requests_due_idx .*\(status, due_at\) WHERE .*'scheduled'/),
        expect.stringMatching(/\(customer_account_id\)/),
        expect.stringMatching(/\(organization_id\)/),
      ]),
    );
    expect(await indexDefinitions('product_review_author_writes')).toEqual(
      expect.arrayContaining([expect.stringMatching(/\(customer_account_id, at\)/)]),
    );
  });

  it('the kept order’s migration clears it on `down`, leaves a badge’s order alone, and allows it again on `up`', async () => {
    const [kept, badge] = [randomUUID(), randomUUID()];
    const dropped = await insertReview({ verified_order_id: kept });
    const verified = await insertReview({ verified: true, verification_basis: 'order', verified_order_id: badge });
    const orders = async () =>
      Object.fromEntries(
        (await rows<{ id: string; verified_order_id: string | null }>(`select "id", "verified_order_id" from "product_reviews" where "id" in (?, ?)`, [dropped, verified])).map(
          (row) => [row.id, row.verified_order_id],
        ),
      );
    await run('down', 'ProductReviewsKeptOrder');
    expect(await orders()).toEqual({ [dropped]: null, [verified]: badge });
    await expect(insertReview({ verified_order_id: kept })).rejects.toThrow(/product_reviews_verified_order_chk/);
    await run('up', 'ProductReviewsKeptOrder');
    await expect(insertReview({ verified_order_id: kept })).resolves.toBeDefined();
  });

  it('removes the tables on `down` and restores them on `up`', async () => {
    await run('down', 'ProductReviewsRequests');
    expect(await tables()).toEqual(TABLES.filter((table) => table !== 'product_review_requests'));
    await run('down');
    expect(await tables()).toEqual([]);
    await run('up');
    await run('up', 'ProductReviewsRequests');
    expect(await tables()).toEqual(TABLES);
  });
});
