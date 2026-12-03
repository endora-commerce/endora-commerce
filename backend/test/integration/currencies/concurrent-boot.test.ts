import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { gatedEntityManager, readBarrier, type GatedRead } from '../../helpers/boot-race.js';
import { CurrencySeedService } from '../../../../packages/modules/currencies/src/backend/services/currency-seed-service.js';
import { CURRENCY_SEED } from '../../../../packages/modules/dictionaries/src/backend/seed/currencies.js';

/**
 * Issue #2130 — `CurrencySeedService.ensureSeeded` runs at boot in both the
 * API and the worker (the dictionary seed reconciler calls it). On a database
 * that has never booted, both read the catalogue currencies as missing and
 * both insert them; before the fix the slower process died on
 * `currencies_pkey` (Postgres 23505) and aborted its boot.
 *
 * Two seed services, each on its own EntityManager fork (so its own pooled
 * connection) and held at a read barrier (`helpers/boot-race.ts`) so the
 * interleaving does not depend on timing, race over a database of this file's
 * own in first-boot state: the migration's two currencies and nothing else.
 */
describe('currencies — concurrent boot seeding (issue #2130)', () => {
  let db: FirstBootTestDb;

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'currencies_concurrent_boot' });
  });
  afterAll(async () => {
    await db.close();
  });

  async function codes(): Promise<Array<{ code: string; n: number }>> {
    return (await db.orm.em
      .fork()
      .execute(
        'select "code", count(*)::int as "n" from "currencies" group by "code" order by "code"',
      )) as Array<{ code: string; n: number }>;
  }

  it('two seeders racing to insert the same missing currencies both resolve, one row per code', async () => {
    const before = await codes();
    const missing = CURRENCY_SEED.filter((row) => !before.some((b) => b.code === row.code));
    expect(missing.length).toBeGreaterThan(1);

    // Each seeder's read of the table waits for the other's, so both have read
    // the same codes as missing before either inserts.
    const barrier = readBarrier();
    const keyOf = (method: GatedRead, args: unknown[]): string | null =>
      method === 'execute' && String(args[0]).trimStart().startsWith('select')
        ? 'currencies'
        : null;
    const bootingProcess = (): (() => EntityManager) => {
      const seen = new Set<string>();
      return () => gatedEntityManager(db.orm.em.fork(), barrier, keyOf, seen);
    };
    const api = new CurrencySeedService(bootingProcess());
    const worker = new CurrencySeedService(bootingProcess());
    const [a, b] = await Promise.allSettled([
      api.ensureSeeded(CURRENCY_SEED),
      worker.ensureSeeded(CURRENCY_SEED),
    ]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    const after = await codes();
    const expected = [...new Set([...before.map((r) => r.code), ...CURRENCY_SEED.map((r) => r.code)])]
      .sort()
      .map((code) => ({ code, n: 1 }));
    expect([...after].sort((x, y) => (x.code < y.code ? -1 : 1))).toEqual(expected);

    // Each missing code was inserted by exactly one of the two processes.
    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect(a.value + b.value).toBe(missing.length);
    }
  });
});
