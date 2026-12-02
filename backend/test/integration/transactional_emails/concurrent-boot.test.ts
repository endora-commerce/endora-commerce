import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmailVariableDescriptor, ModuleManifest } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TransactionalEmailReconciler } from '../../../../packages/modules/transactional_emails/src/backend/services/manifest-reconciler.js';
import { EmailDefaultsRegistry } from '../../../../packages/modules/transactional_emails/src/backend/services/email-defaults-registry.js';
import { TransactionalEmail } from '../../helpers/package-entities.js';

/**
 * Issue #2066 — the API and the worker both run the reconciler at boot. On a
 * database that has never booted, both read every declared code as missing and
 * both insert it; before the fix the slower process died on
 * `transactional_emails_code_unique` (Postgres 23505) and aborted its boot.
 *
 * The race is reproduced for real, not simulated: two reconcilers, each with
 * its own EntityManager (so its own connection), run concurrently. They race
 * over codes stamped for this run, which are missing at the start exactly as
 * every code is on a fresh instance. The stamped manifest is reconciled
 * **first**, so both processes have read those codes as missing long before
 * either reaches its insert.
 *
 * `transactional_emails` is shared with every other file on the worker's
 * database, so the table is never emptied (`check:shared-table-wipes`). The
 * reconciler prunes every code it is not told about and rewrites the
 * module-owned columns of every code it is, so the rest of its input is built
 * from the rows already there: one manifest per owning module and a defaults
 * registry holding each row's current defaults. Reconciling that is a no-op
 * on every existing row — asserted below — and only the stamped rows are new.
 */

interface ExistingRow {
  code: string;
  name: string;
  owner_module: string;
  description: string | null;
  group_code: string | null;
  variables: EmailVariableDescriptor[];
  languages: string[];
  default_subject: Record<string, string>;
  default_content: Record<string, unknown>;
  active: boolean;
}

describe('transactional emails — concurrent boot reconciliation (issue #2066)', () => {
  const stamp = `test_2066_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const raceCodes = [`${stamp}_a`, `${stamp}_b`];
  let h: BackendServerHandle;

  async function readOthers(): Promise<ExistingRow[]> {
    return (await h
      .em()
      .getConnection()
      .execute(
        `select "code", "name", "owner_module", "description", "group_code", "variables",
                "languages", "default_subject", "default_content", "active"
           from "transactional_emails" where "code" not like ? order by "code"`,
        [`${stamp}%`],
      )) as ExistingRow[];
  }

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    // Only the rows this file created.
    await h.em().nativeDelete(TransactionalEmail, { code: { $in: raceCodes } });
    await teardownBackendServer(h);
  });

  it('two reconcilers racing to insert the same missing codes both resolve, one row per code', async () => {
    const before = await readOthers();
    expect(before.length).toBeGreaterThan(0);

    // The installed state, restated as the reconciler's input.
    const byOwner = new Map<string, ExistingRow[]>();
    for (const row of before) byOwner.set(row.owner_module, [...(byOwner.get(row.owner_module) ?? []), row]);
    const installed: ModuleManifest[] = [...byOwner].map(
      ([id, rows]) =>
        ({
          id,
          name: id,
          version: '1.0.0',
          dependencies: [],
          transactionalEmails: rows.map((r) => ({
            code: r.code,
            name: r.name,
            variables: r.variables,
            ...(r.description !== null ? { description: r.description } : {}),
            ...(r.group_code !== null ? { group: r.group_code } : {}),
          })),
        }) as ModuleManifest,
    );
    const racing = {
      id: `${stamp}_mod`,
      name: `${stamp}_mod`,
      version: '1.0.0',
      dependencies: [],
      transactionalEmails: raceCodes.map((code) => ({ code, name: code, variables: [] })),
    } as ModuleManifest;
    const manifests = [racing, ...installed];

    const registry = (): EmailDefaultsRegistry => {
      const defaults = new EmailDefaultsRegistry();
      for (const row of before) {
        defaults.register(
          row.code,
          { defaultSubject: row.default_subject, defaultContent: row.default_content },
          row.owner_module,
        );
      }
      return defaults;
    };

    const api = new TransactionalEmailReconciler(h.em, registry());
    const worker = new TransactionalEmailReconciler(h.em, registry());
    const [a, b] = await Promise.allSettled([api.reconcile(manifests), worker.reconcile(manifests)]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    const raced = (await h
      .em()
      .getConnection()
      .execute(
        `select "code", count(*)::int as "n" from "transactional_emails"
          where "code" like ? group by "code" order by "code"`,
        [`${stamp}%`],
      )) as Array<{ code: string; n: number }>;
    expect(raced).toEqual(raceCodes.map((code) => ({ code, n: 1 })));

    // Each stamped code was inserted once across the two processes; the loser
    // accounted for it as an update of the winner's row, and neither pruned.
    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect(a.value.created + b.value.created).toBe(raceCodes.length);
      expect(a.value.pruned + b.value.pruned).toBe(0);
    }

    // No other file's row was removed, and none has a column the reconciler
    // owns or leaves to operators changed. `updated_at` is not compared: the
    // refresh of an existing row moves it on every boot, this file's own
    // `setupBackendServer` boot included.
    expect(await readOthers()).toEqual(before);
  });
});
