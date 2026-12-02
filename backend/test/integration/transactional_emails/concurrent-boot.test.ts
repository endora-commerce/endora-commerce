import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModuleManifest } from '@endora-commerce/contracts';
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
 * its own EntityManager (so its own connection), run concurrently against an
 * emptied table. Every existence read happens before either process writes, so
 * both see every code as missing — the exact state of a fresh instance.
 */
describe('transactional emails — concurrent boot reconciliation (issue #2066)', () => {
  let h: BackendServerHandle;
  let manifests: ModuleManifest[];

  beforeAll(async () => {
    h = await setupBackendServer();
    const { REGISTERED_MANIFESTS } = await import(
      '../../../src/lifecycle/registered-manifests.js'
    );
    const declaring: ModuleManifest = {
      id: 'test_concurrent_boot',
      name: 'test_concurrent_boot',
      version: '1.0.0',
      dependencies: [],
      transactionalEmails: [
        { code: 'test_concurrent_boot_a', name: 'A', variables: [] },
        { code: 'test_concurrent_boot_b', name: 'B', variables: [] },
      ],
    } as ModuleManifest;
    manifests = [...REGISTERED_MANIFESTS.map((e) => e.manifest), declaring];
  });
  afterAll(async () => {
    // Put the shipped definitions back as a single boot would leave them.
    await new TransactionalEmailReconciler(h.em, new EmailDefaultsRegistry()).reconcile(
      manifests.filter((m) => m.id !== 'test_concurrent_boot'),
    );
    await teardownBackendServer(h);
  });

  it('two reconcilers on an empty table both resolve, with exactly one row per code', async () => {
    await h.em().nativeDelete(TransactionalEmail, {});
    const declaredCodes = manifests.flatMap((m) => (m.transactionalEmails ?? []).map((e) => e.code));
    expect(declaredCodes.length).toBeGreaterThan(1);

    const api = new TransactionalEmailReconciler(h.em, new EmailDefaultsRegistry());
    const worker = new TransactionalEmailReconciler(h.em, new EmailDefaultsRegistry());
    const [a, b] = await Promise.allSettled([api.reconcile(manifests), worker.reconcile(manifests)]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    const rows = (await h
      .em()
      .getConnection()
      .execute(
        `select "code", count(*)::int as "n" from "transactional_emails" group by "code"`,
      )) as Array<{ code: string; n: number }>;
    expect(rows.map((r) => r.code).sort()).toEqual([...declaredCodes].sort());
    expect(rows.every((r) => r.n === 1)).toBe(true);

    // Every code was created exactly once across the two processes, and each
    // process accounted for every code — the loser as an update of the
    // winner's row rather than as a second insert.
    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect(a.value.created + b.value.created).toBe(declaredCodes.length);
      expect(a.value.created + a.value.updated).toBe(declaredCodes.length);
      expect(b.value.created + b.value.updated).toBe(declaredCodes.length);
    }
  });
});
