import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { gatedEntityManager, readBarrier, type GatedRead } from '../../helpers/boot-race.js';
import {
  PREDEFINED_TEMPLATES,
  reconcilePredefinedTemplates,
} from '../../../../packages/modules/product_feeds/src/backend/seeds/predefined-templates.js';

/**
 * Issue #2130 — the API and the worker both install the predefined feed
 * templates at boot. On a database that has never booted, both look each
 * template up by `systemCode`, both find it missing and both create it; before
 * the fix the slower process failed on one of the template's two unique
 * indexes (Postgres 23505) — observed on `product_feed_templates_name_uq`,
 * not on the `system_code` one the look-up is by. The plugin logs that failure
 * rather than aborting boot, so the cost was a lost reconcile and an error in
 * the log, not an outage.
 *
 * Two reconcilers, each on its own EntityManager fork (so its own pooled
 * connection) and held at a read barrier (`helpers/boot-race.ts`) so the
 * interleaving does not depend on timing, race over a database of this file's
 * own in first-boot state: every migration applied and no template installed
 * yet.
 */
describe('product feeds — concurrent boot template reconciliation (issue #2130)', () => {
  let db: FirstBootTestDb;

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'product_feeds_concurrent_boot' });
  });
  afterAll(async () => {
    await db.close();
  });

  async function templates(): Promise<Array<{ system_code: string; n: number; fields: number }>> {
    return (await db.orm.em.fork().execute(
      `select t."system_code", count(distinct t."id")::int as "n", count(f."id")::int as "fields"
         from "product_feed_templates" t
         left join "product_feed_template_fields" f on f."feed_template_id" = t."id"
        where t."system_code" is not null
        group by t."system_code" order by t."system_code"`,
    )) as Array<{ system_code: string; n: number; fields: number }>;
  }

  it('two reconcilers racing to install the same templates both resolve, one template each', async () => {
    expect(await templates()).toEqual([]);

    // Each reconciler's first look-up of each template waits for the other's,
    // so both have read it as missing before either writes it.
    const barrier = readBarrier();
    const keyOf = (method: GatedRead, args: unknown[]): string | null => {
      const systemCode = (args[1] as { systemCode?: unknown } | undefined)?.systemCode;
      return method === 'findOne' && typeof systemCode === 'string' ? systemCode : null;
    };
    const [a, b] = await Promise.allSettled([
      reconcilePredefinedTemplates(gatedEntityManager(db.orm.em.fork(), barrier, keyOf)),
      reconcilePredefinedTemplates(gatedEntityManager(db.orm.em.fork(), barrier, keyOf)),
    ]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    // One row per system code, carrying its fields once — not twice, which is
    // what a template installed by both processes' field inserts would hold.
    const expected = [...PREDEFINED_TEMPLATES]
      .map((t) => ({ system_code: t.systemCode, n: 1, fields: t.fields.length }))
      .sort((x, y) => (x.system_code < y.system_code ? -1 : 1));
    const actual = [...(await templates())].sort((x, y) =>
      x.system_code < y.system_code ? -1 : 1,
    );
    expect(actual).toEqual(expected);

    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect(a.value + b.value).toBe(PREDEFINED_TEMPLATES.length);
    }
  });
});
