import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { TranslationSnapshotStore } from '@endora-commerce/mod-i18n/backend';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { bumpOverrideRevision, deleteOverrides } from '../../helpers/i18n-override-composition.js';

/**
 * Review of #2443, item 4 (spec 206, FR-053) — the bundle's `ETag` names the
 * override revision its snapshot was read under, so a snapshot must never pair
 * rows from before a write with the revision of that write. If it did, a
 * client that fetched in the window would hold the old text under the new tag
 * and be answered 304 until the next write.
 *
 * A writer bumps the revision inside its own transaction; the snapshot reads
 * the instance rows and the revision in one statement. Until the writer
 * commits, a fill sees neither its row nor its revision; after the commit, the
 * next fill sees both.
 */

const NAMESPACE = 'i18n_rev_consistency';

// Two connections — a writer holding its transaction open and a reader — so
// not the test-transaction `em`, which would see its own uncommitted write.
let db: TestDb;
const em = (): EntityManager => db.orm.em.fork() as EntityManager;

beforeAll(async () => {
  db = await setupTestDb();
  await deleteOverrides(em(), [NAMESPACE]);
});

afterAll(async () => {
  if (db) {
    await deleteOverrides(em(), [NAMESPACE]);
    await db.close();
  }
});

describe('the snapshot pairs rows and revision from one committed state', () => {
  it('does not see an uncommitted write or its revision, and sees both after the commit', async () => {
    const store = new TranslationSnapshotStore({ em });
    const before = await store.get('pl');

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let written!: () => void;
    const inside = new Promise<void>((resolve) => {
      written = resolve;
    });
    const writer = em().transactional(async (tx) => {
      const t = tx as EntityManager;
      await t.execute(
        `insert into "translation_overrides" ` +
          `("id", "surface", "namespace", "key", "language", "sales_channel_id", "shape", "forms", "base_hash", "status", "revision", "created_at", "updated_at") ` +
          `values (gen_random_uuid(), 'platform', ?, 'detail.title', 'pl', null, 'message', ?::jsonb, ?, 'current', 1, now(), now())`,
        [NAMESPACE, JSON.stringify({ other: 'Nowy tytuł' }), '0'.repeat(64)],
      );
      await bumpOverrideRevision(t);
      written();
      await gate;
    });

    await inside;
    store.invalidate('pl');
    const during = await store.get('pl');
    expect(during.overrideRevision).toBe(before.overrideRevision);
    expect(during.instance.get(NAMESPACE)).toBeUndefined();

    release();
    await writer;
    store.invalidate('pl');
    const after = await store.get('pl');
    expect(after.overrideRevision).toBe(before.overrideRevision + 1);
    expect(after.instance.get(NAMESPACE)?.get('detail.title')?.forms).toEqual({ other: 'Nowy tytuł' });
  });
});
