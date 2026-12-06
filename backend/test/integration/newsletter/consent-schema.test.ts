import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Migration } from '@mikro-orm/migrations';
import { migrations } from '../../../../packages/modules/newsletter/src/migrations/index.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/196-newsletter-consents/` T005 — the three tables of the `newsletter`
 * consents migration and the default definition it seeds (data-model §1–§3,
 * research R-4).
 */

const SUBSCRIBER = '19400000-0000-4000-8000-000000000501';
const DEFINITION = '19400000-0000-4000-8000-000000000502';
const RECORD = '19400000-0000-4000-8000-000000000503';
const TEXT = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Yes.' }] }] });

/** The seed statement, read from the migration itself rather than copied here. */
async function seedStatement(db: TestDb): Promise<string> {
  type MigrationClass = new (driver: never, config: never) => Migration;
  const Consents = (migrations as unknown as MigrationClass[]).find((m) => /NewsletterConsents$/.test(m.name));
  if (!Consents) throw new Error('the newsletter consents migration is not in the module barrel');
  const migration = new Consents(db.orm.em.getDriver() as never, db.orm.config as never);
  await migration.up();
  const insert = migration
    .getQueries()
    .map((query) => String(query))
    .find((sql) => /insert into "newsletter_consent_definitions"/.test(sql));
  if (!insert) throw new Error('the migration seeds no definition');
  return insert;
}

describe('newsletter consents schema (T005)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.beginTx();
  });

  afterEach(async () => {
    await db.rollbackTx();
  });

  it('seeds exactly one required, active, unbound, unreviewed newsletter_marketing definition in en-US and pl-PL', async () => {
    // The worker's database has served other files: a subscribe stamps
    // `first_granted_at`, an operator save sets `reviewed_at`. So the row the
    // migration seeds is re-made here, inside this test's transaction, from the
    // migration's own statement — what is asserted is the seed, not whatever an
    // earlier file left behind.
    await db.em().execute(
      `delete from newsletter_subscriber_consents where code = 'newsletter_marketing'`,
    );
    await db.em().execute(`delete from newsletter_consent_definitions where code = 'newsletter_marketing'`);
    await db.em().execute(await seedStatement(db));
    const rows = (await db.em().execute(
      `select code, type, required, active, position, reviewed_at, first_granted_at, version, texts
         from newsletter_consent_definitions where code = 'newsletter_marketing'`,
    )) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({
      type: 'marketing',
      required: true,
      active: true,
      position: 0,
      reviewed_at: null,
      first_granted_at: null,
      version: 1,
    });
    const texts = row['texts'] as Record<string, { type: string }>;
    expect(Object.keys(texts).sort()).toEqual(['en-US', 'pl-PL']);
    expect(texts['en-US']!.type).toBe('doc');
    const bound = (await db.em().execute(
      `select count(*)::int as n
         from sales_channel_newsletter_consent_definitions b
         join newsletter_consent_definitions d on d.id = b.newsletter_consent_definition_id
        where d.code = 'newsletter_marketing'`,
    )) as Array<{ n: number }>;
    expect(bound[0]!.n).toBe(0);
  });

  it('leaves an edited default untouched when the seed statement runs again (FR-006)', async () => {
    await db.em().execute(
      `update newsletter_consent_definitions
          set texts = ?::jsonb, reviewed_at = now(), required = false
        where code = 'newsletter_marketing'`,
      [JSON.stringify({ 'en-US': JSON.parse(TEXT) })],
    );
    await db.em().execute(await seedStatement(db));
    const rows = (await db.em().execute(
      `select required, reviewed_at, texts from newsletter_consent_definitions where code = 'newsletter_marketing'`,
    )) as Array<{ required: boolean; reviewed_at: Date | null; texts: Record<string, unknown> }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.required).toBe(false);
    expect(rows[0]!.reviewed_at).not.toBeNull();
    expect(Object.keys(rows[0]!.texts)).toEqual(['en-US']);
  });

  it('erases a subscriber’s consent records with the subscriber (FR-028)', async () => {
    await db.em().execute(
      `insert into newsletter_subscribers (id, email, status, created_at, updated_at)
       values (?, 's196-schema@example.test', 'active', now(), now())`,
      [SUBSCRIBER],
    );
    await db.em().execute(
      `insert into newsletter_subscriber_consents
         (id, subscriber_id, code, type, text, language, granted_at, source, created_at)
       values (?, ?, 'newsletter_marketing', 'marketing', ?::jsonb, 'en-US', now(), 'storefront', now())`,
      [RECORD, SUBSCRIBER, TEXT],
    );
    await db.em().execute(`delete from newsletter_subscribers where id = ?`, [SUBSCRIBER]);
    const left = (await db.em().execute(
      `select count(*)::int as n from newsletter_subscriber_consents where id = ?`,
      [RECORD],
    )) as Array<{ n: number }>;
    expect(left[0]!.n).toBe(0);
  });

  it('refuses to delete a definition a consent record names (FR-002 backstop)', async () => {
    await db.em().execute(
      `insert into newsletter_consent_definitions
         (id, code, type, texts, required, active, position, version, created_at, updated_at)
       values (?, 's196_schema', 'privacy', ?::jsonb, false, true, 1, 1, now(), now())`,
      [DEFINITION, JSON.stringify({ 'en-US': JSON.parse(TEXT) })],
    );
    await db.em().execute(
      `insert into newsletter_subscribers (id, email, status, created_at, updated_at)
       values (?, 's196-schema@example.test', 'active', now(), now())`,
      [SUBSCRIBER],
    );
    await db.em().execute(
      `insert into newsletter_subscriber_consents
         (id, subscriber_id, code, type, text, language, granted_at, source, created_at)
       values (?, ?, 's196_schema', 'privacy', ?::jsonb, 'en-US', now(), 'storefront', now())`,
      [RECORD, SUBSCRIBER, TEXT],
    );
    await expect(
      db.em().execute(`delete from newsletter_consent_definitions where id = ?`, [DEFINITION]),
    ).rejects.toThrow(/foreign key/i);
  });
});
