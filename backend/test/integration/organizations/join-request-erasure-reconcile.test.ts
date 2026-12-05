import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CUSTOMER_ACCOUNT_ANONYMIZED_EVENT } from '@endora-commerce/contracts';
import { enterSystemScope, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { COMMAND_MIDDLEWARE_FIXTURE_ERASURE_HOLD } from '../../../src/apps/example/modules/command_middleware_fixture/manifest.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { runJoinRequestErasureReconcileTick } from '../../../../packages/modules/organizations/src/backend/workers/join-request-expiry-sweep-worker.js';

/** The composed join-request service, as the reconciliation tick and the subscriber see it. */
interface JoinRequestErasure {
  readonly deps: Record<string, unknown>;
  onAccountAnonymized(customerAccountId: string): Promise<void>;
  reconcileErasuresInScope(): Promise<number>;
  hasExpirable(): Promise<boolean>;
  sweepInScope(): Promise<{ expiredCount: number; skippedCount: number }>;
}

/**
 * Issue #2242 — the daily reconciliation of `organization.join_request.erase_texts`
 * (`specs/191-membership-join-requests/` R-19, `specs/189-command-middleware/`
 * D-296.13), end to end, for the two ways the one-shot subscriber leaves a
 * person's join-request texts behind:
 *
 *  (a) an exact `admit` — a legal hold — refuses the erasure: the subscriber
 *      and the reconciliation are both refused while it holds, and the first
 *      reconcile tick after it is lifted erases the texts;
 *  (b) `organizations` is off when `customer_account.anonymized.v1` is
 *      published: nothing erases, and the first reconcile tick once the module
 *      is back erases the texts.
 *
 * On the composed `example` platform, whose `command_middleware_fixture`'s
 * `erasure-hold-marked` names the erasure exactly and refuses it for a request
 * whose id carries its marker; the tick opens its own, unmarked scope, which is
 * the hold lifted. `organizations` is non-deactivatable, so "off" is the
 * platform axis.
 *
 * The reconciliation walks the whole table, so each case runs the composed
 * service rebuilt on its own deps with an account port that reports only the
 * case's account as anonymised: it erases that account's texts and nobody
 * else's.
 */
describe('join request text erasure reconciliation, end to end (#2242)', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 8);
  const accounts: string[] = [];
  const joinRequests: string[] = [];
  let organizationId: string;

  const sql = async <T>(query: string, params: unknown[] = []): Promise<T> =>
    (await h.em().fork().getConnection().execute(query, params)) as T;

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
    organizationId = await seedCrmOrganization(h.em(), `join-request-reconcile-${RUN}`);
  }, 120_000);

  afterAll(async () => {
    if (h) {
      if (joinRequests.length > 0) {
        await sql(`delete from "organization_join_requests" where "id" = any(?::uuid[])`, [`{${joinRequests.join(',')}}`]);
      }
      if (accounts.length > 0) {
        await sql(`delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
      }
    }
    await teardownBackendServer(h);
  });

  /** A customer account of the organisation, already anonymised. */
  async function anonymisedAccount(label: string): Promise<string> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${label}-${RUN}@join-request-reconcile.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Erasure',
      lastName: label,
      emailVerifiedAt: new Date(),
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    await sql(`update "customer_accounts" set "deleted_at" = now(), "anonymized_at" = now() where "id" = ?`, [row.id]);
    return row.id;
  }

  /** A decided join request of `accountId` that still carries its note. */
  async function requestWithNote(accountId: string): Promise<string> {
    const [row] = await sql<Array<{ id: string }>>(
      `insert into "organization_join_requests" ("id", "organization_id", "customer_account_id", "state", "origin", "routing", "requested_tax_id",
         "language", "note", "expires_at", "created_at", "updated_at", "decided_at", "decided_by_kind")
       values (gen_random_uuid(), ?, ?, 'withdrawn', 'port', 'organization_administrators', 'PL0000000000', 'en', 'Reconcile subject note', now(), now(), now(), now(), 'system')
       returning "id"`,
      [organizationId, accountId],
    );
    joinRequests.push(row!.id);
    return row!.id;
  }

  const noteOf = async (requestId: string): Promise<string | null> =>
    (await sql<Array<{ note: string | null }>>(`select "note" from "organization_join_requests" where "id" = ?`, [requestId]))[0]!.note;

  const erasureAudits = async (requestId: string): Promise<number> =>
    (
      await sql<Array<{ n: number }>>(
        `select count(*)::int as "n" from "audit_log_entries" where "action" = 'organization.join_request.erase_texts' and "object_id" = ?`,
        [requestId],
      )
    )[0]!.n;

  const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

  /** The composed service on its own deps, seeing only `accountId` as anonymised. */
  function reconcilingOnly(accountId: string, log: ReturnType<typeof logger>): JoinRequestErasure {
    const composed = h.container.resolve('organizationJoinRequestPort') as JoinRequestErasure;
    const Service = composed.constructor as new (deps: Record<string, unknown>) => JoinRequestErasure;
    return new Service({
      ...composed.deps,
      log,
      accounts: () => ({
        findByIds: async (ids: readonly string[]) => ids.map((id) => ({ id, anonymizedAt: id === accountId ? new Date() : null })),
      }),
    });
  }

  /** The daily job's body, as the queue consumer runs it. */
  const tick = (service: JoinRequestErasure, log: ReturnType<typeof logger>): Promise<void> =>
    runJoinRequestErasureReconcileTick({
      expiry: service,
      isPresent: () => effectiveState.isPresent('organizations'),
      log: log as unknown as PlatformLogger,
    });

  /** Run `fn` in a system scope whose request id carries the exact erasure hold's marker. */
  const underHold = <T>(fn: () => Promise<T>): Promise<T> =>
    enterSystemScope('integration test: an exact hold on the join request text erasure (#2242)', fn, {
      requestMeta: { requestId: `${COMMAND_MIDDLEWARE_FIXTURE_ERASURE_HOLD}${RUN}-${randomUUID().slice(0, 8)}`, ipAddress: null, userAgent: null },
      container: h.container,
    });

  it('(a) an exact admit holds the erasure, and the first reconcile tick after the release erases the texts', async () => {
    const accountId = await anonymisedAccount('held');
    const requestId = await requestWithNote(accountId);
    const log = logger();
    const service = reconcilingOnly(accountId, log);

    // Held: the subscriber's one run is refused, and so is the reconciliation's.
    await expect(underHold(() => service.onAccountAnonymized(accountId))).rejects.toBeTruthy();
    await expect(underHold(() => service.reconcileErasuresInScope())).resolves.toBe(0);
    expect(await noteOf(requestId)).toBe('Reconcile subject note');
    expect(await erasureAudits(requestId)).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ failedCount: 1, failedAccountIds: [accountId] }),
      'organizations: the join-request erasure reconciliation left accounts unerased; the next pass retries them',
    );

    // Released: the tick runs in its own, unmarked scope.
    await tick(service, log);

    expect(await noteOf(requestId)).toBeNull();
    expect(await erasureAudits(requestId)).toBe(1);
    expect(log.info).toHaveBeenCalledWith({ erasedCount: 1 }, 'organizations: join-request erasure reconciliation finished');
  }, 60_000);

  it('(b) organizations is off when the anonymisation is published: nothing erases, and the next tick once it is back does', async () => {
    const accountId = await anonymisedAccount('module-off');
    const requestId = await requestWithNote(accountId);
    const log = logger();
    const service = reconcilingOnly(accountId, log);
    const publish = (customerAccountId: string): Promise<void> =>
      h.eventBus.run(async () => {
        h.eventBus.emit(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT as never, { customerAccountId } as never);
      });

    // The control: with the module on, the published event erases through the subscriber.
    const controlAccountId = await anonymisedAccount('module-on');
    const controlRequestId = await requestWithNote(controlAccountId);
    await publish(controlAccountId);
    expect(await noteOf(controlRequestId)).toBeNull();

    await withModuleOff('organizations', 'platform-unavailable', async () => {
      await publish(accountId);
      // The tick of a module that is off does nothing either.
      await tick(service, log);
    });

    expect(await noteOf(requestId)).toBe('Reconcile subject note');
    expect(await erasureAudits(requestId)).toBe(0);

    await tick(service, log);

    expect(await noteOf(requestId)).toBeNull();
    expect(await erasureAudits(requestId)).toBe(1);
  }, 60_000);
});
