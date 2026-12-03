import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineModuleSettingsManifest } from '@endora-commerce/contracts';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { gatedEntityManager, readBarrier, type GatedRead } from '../../helpers/boot-race.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';

/**
 * Issue #2130 — the API and the worker both reconcile every module's settings
 * manifest at boot (`compose-app.ts`). On a database that has never booted,
 * both look each group and setting up by code, both find it missing and both
 * create it; before the fix the slower process died on
 * `setting_groups_code_unique` / `settings_code_unique` (Postgres 23505) and
 * aborted its boot.
 *
 * The race is reproduced for real: two reconcilers, each on its own
 * EntityManager fork (so its own pooled connection), apply the same manifest
 * concurrently, held at a read barrier (`helpers/boot-race.ts`) so the
 * interleaving does not depend on timing — without it this file passed over
 * the unfixed reconciler. The manifest's codes are stamped for this run, so
 * they are missing at the start exactly as every code is on a fresh instance,
 * and no other file's row is touched. The group and one setting are scoped to
 * the system-default channel, so the scope rows race too.
 */
describe('settings — concurrent boot manifest reconciliation (issue #2130)', () => {
  const stamp = `t2130_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const groupCode = `${stamp}_group`;
  const settingCodes = [`${stamp}.a`, `${stamp}.b`, `${stamp}.c`];
  let db: TestDb;
  let channelCode: string;

  beforeAll(async () => {
    db = await setupTestDb();
    const rows = (await db.orm.em
      .fork()
      .execute('select "code" from "sales_channels" where "id" = ?', [
        db.systemDefaultChannelId,
      ])) as Array<{ code: string }>;
    channelCode = rows[0]!.code;
  });
  afterAll(async () => {
    // Only the rows this file created.
    const em = db.orm.em.fork();
    await em.execute(
      `delete from "setting_sales_channels" where "setting_id" in
         (select "id" from "settings" where "code" like ?)`,
      [`${stamp}%`],
    );
    await em.execute(
      `delete from "setting_group_sales_channels" where "setting_group_id" in
         (select "id" from "setting_groups" where "code" = ?)`,
      [groupCode],
    );
    await em.execute('delete from "settings" where "code" like ?', [`${stamp}%`]);
    await em.execute('delete from "setting_groups" where "code" = ?', [groupCode]);
    await db.close();
  });

  it('two reconcilers racing to create the same missing group and settings both resolve, one row each', async () => {
    const manifest = defineModuleSettingsManifest({
      moduleCode: stamp,
      groups: [{ code: groupCode, name: 'Concurrent boot', salesChannelCodes: [channelCode] }],
      settings: settingCodes.map((code, index) => ({
        code,
        name: code,
        groupCode,
        valueType: 'string' as const,
        defaultValue: `value-${index}`,
        ...(index === 0 ? { salesChannelCodes: [channelCode] } : {}),
      })),
    });

    // Each reconciler's first look-up of each stamped code waits for the
    // other's, so both have read it as missing before either writes.
    const barrier = readBarrier();
    const keyOf = (method: GatedRead, args: unknown[]): string | null => {
      const code = (args[1] as { code?: unknown } | undefined)?.code;
      return method === 'findOne' && typeof code === 'string' && code.startsWith(stamp)
        ? code
        : null;
    };
    const api = new ManifestReconciler(gatedEntityManager(db.orm.em.fork(), barrier, keyOf));
    const worker = new ManifestReconciler(gatedEntityManager(db.orm.em.fork(), barrier, keyOf));
    const [a, b] = await Promise.allSettled([api.apply([manifest]), worker.apply([manifest])]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    const em = db.orm.em.fork();
    const groups = (await em.execute(
      'select "code", count(*)::int as "n" from "setting_groups" where "code" = ? group by "code"',
      [groupCode],
    )) as Array<{ code: string; n: number }>;
    expect(groups).toEqual([{ code: groupCode, n: 1 }]);
    const settings = (await em.execute(
      `select "code", count(*)::int as "n" from "settings" where "code" like ?
        group by "code" order by "code"`,
      [`${stamp}%`],
    )) as Array<{ code: string; n: number }>;
    expect(settings).toEqual(settingCodes.map((code) => ({ code, n: 1 })));

    // The declared scopes are there, once each.
    const groupScopes = (await em.execute(
      `select count(*)::int as "n" from "setting_group_sales_channels" gsc
         join "setting_groups" g on g."id" = gsc."setting_group_id"
        where g."code" = ? and gsc."sales_channel_id" = ?`,
      [groupCode, db.systemDefaultChannelId],
    )) as Array<{ n: number }>;
    expect(groupScopes[0]!.n).toBe(1);
    const settingScopes = (await em.execute(
      `select s."code" from "setting_sales_channels" ssc
         join "settings" s on s."id" = ssc."setting_id"
        where s."code" like ? and ssc."sales_channel_id" = ?`,
      [`${stamp}%`, db.systemDefaultChannelId],
    )) as Array<{ code: string }>;
    expect(settingScopes).toEqual([{ code: settingCodes[0] }]);

    // Each row was created by exactly one of the two processes.
    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect(a.value.totalAddedGroups + b.value.totalAddedGroups).toBe(1);
      expect(a.value.totalAddedSettings + b.value.totalAddedSettings).toBe(settingCodes.length);
    }
  });
});
