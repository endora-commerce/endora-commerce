import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { runDictionarySeedReconcilerFor } from '../../helpers/dictionary-services.js';
import { COUNTRY_SEED } from '../../../../packages/modules/dictionaries/src/backend/seed/countries.js';

/**
 * Issue #2130 — the API and the worker both run the dictionary seed reconciler
 * at boot. On a database that has never booted, both read every country and
 * every seeded translation as missing and both insert them; before the fix the
 * slower process died on `countries_pkey` (Postgres 23505) and aborted its
 * boot.
 *
 * The race is reproduced for real: two reconcilers, each on its own
 * EntityManager fork (so its own pooled connection), run concurrently over a
 * database of this file's own in first-boot state — every migration applied
 * and no reconciler run yet, so `countries` and `dictionary_translations` are
 * empty because nothing put a row in them.
 */
describe('dictionaries — concurrent boot seed reconciliation (issue #2130)', () => {
  let db: FirstBootTestDb;

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'dictionaries_concurrent_boot' });
  });
  afterAll(async () => {
    await db.close();
  });

  async function count(sql: string): Promise<number> {
    const rows = (await db.orm.em.fork().execute(sql)) as Array<{ n: number }>;
    return rows[0]!.n;
  }

  it('two reconcilers racing on an empty dictionary both resolve, one row per key', async () => {
    expect(await count('select count(*)::int as "n" from "countries"')).toBe(0);
    expect(await count('select count(*)::int as "n" from "dictionary_translations"')).toBe(0);

    const api = (): EntityManager => db.orm.em.fork();
    const worker = (): EntityManager => db.orm.em.fork();
    const [a, b] = await Promise.allSettled([
      runDictionarySeedReconcilerFor(api),
      runDictionarySeedReconcilerFor(worker),
    ]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    const countries = await count('select count(*)::int as "n" from "countries"');
    expect(countries).toBe(COUNTRY_SEED.length);
    const translations = await count('select count(*)::int as "n" from "dictionary_translations"');
    expect(translations).toBeGreaterThan(0);

    // Each row was inserted by exactly one of the two processes.
    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect(a.value.countriesInserted + b.value.countriesInserted).toBe(countries);
      expect(a.value.translationsInserted + b.value.translationsInserted).toBe(translations);
    }

    // And a third boot, after both, finds nothing left to do.
    const third = await runDictionarySeedReconcilerFor(() => db.orm.em.fork());
    expect(third.countriesInserted).toBe(0);
    expect(third.translationsInserted).toBe(0);
    expect(third.currenciesInserted).toBe(0);
  });
});
