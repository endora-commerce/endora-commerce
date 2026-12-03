import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditLogEntry, enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import {
  COMMAND_MIDDLEWARE_FIXTURE_ERASURE_HOLD,
  COMMAND_MIDDLEWARE_FIXTURE_REFUSE_ALL,
} from '../../../src/apps/example/modules/command_middleware_fixture/manifest.js';
import { commandMiddlewareFixtureObserved } from '../../../src/apps/example/modules/command_middleware_fixture/backend.js';
// `dist`, not `src`: the composed `customers` module runs from `dist`, and the
// tick recognises the sweep's `AnonymizationSweepError` by class, so the tick
// under test must be the same module instance as the sweep that throws it.
import {
  runAnonymizationSweepTick,
  type AnonymizationSweepWorker,
} from '../../../../packages/modules/customers/dist/backend/workers/anonymization-sweep-worker.js';

const DAY_MS = 86_400_000;
/** Past the default `customers.deletion_retention_days` of 365. */
const DELETED_DAYS_AGO = 400;

/**
 * Issue #2161, `specs/189-command-middleware/` D-296.11, FR-063 — a catch-all
 * `admit` never blocks a declared erasure; only an `admit` that names the
 * erasure's action exactly can refuse it, and the retention sweep logs that
 * refusal at `error`.
 *
 * On the composed `example` platform, whose `command_middleware_fixture`
 * overlay contributes two `admit`s acting only on a request id carrying their
 * marker: `refuse-all-marked` (`'*'`) refuses every Command, and
 * `erasure-hold-marked` names `customer_account.anonymized` and
 * `organization.anonymized` exactly. An installed package cannot declare an
 * `admit` (D-296.3), so the deployment's overlay is where such a rule lives.
 *
 * A B2C account soft-deleted past the retention window, with its personal
 * organisation, is swept by the composed module's own sweep worker inside a
 * system scope carrying the marker. Under the catch-all rule both erasures
 * commit, each with exactly one audit row, and a second sweep writes nothing.
 * Under the exact listing the sweep fails, the tick logs the account's
 * refusal at `error`, nothing is erased and the account stays due.
 */
describe('the retention sweep under admission middleware (#2161, D-296.11)', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 8);
  const accounts: string[] = [];
  const organizations: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
  }, 120_000);

  afterAll(async () => {
    if (h) {
      const connection = h.em().getConnection();
      if (accounts.length > 0) {
        await connection.execute(`delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
      }
      if (organizations.length > 0) {
        await connection.execute(`delete from "organizations" where "id" = any(?::uuid[])`, [`{${organizations.join(',')}}`]);
      }
    }
    await teardownBackendServer(h);
  });

  const sweeper = (): AnonymizationSweepWorker =>
    (h.container.cradle as unknown as { customers: { handle(): { anonymizationSweepWorker: AnonymizationSweepWorker } } })
      .customers.handle().anonymizationSweepWorker;

  /** One sweep in a system scope whose request id carries `marker`. */
  const sweepMarked = (marker: string): Promise<number> =>
    enterSystemScope('integration test: the retention sweep under admission middleware (#2161)', () => sweeper().sweep(), {
      requestMeta: { requestId: `${marker}${RUN}-${randomUUID().slice(0, 8)}`, ipAddress: null, userAgent: null },
      container: h.container,
    });

  /** A B2C subject: a personal organisation and its one account, soft-deleted past the window. */
  async function deletedIndividual(label: string): Promise<{ accountId: string; organizationId: string }> {
    const em = h.em().fork();
    const accountId = randomUUID();
    const org = em.create(Organization, {
      name: `Admission ${label} ${RUN}`,
      legalName: null,
      taxId: null,
      personalAccountId: accountId,
      status: 'active',
      vatStatus: 'vat_exempt',
      isPersonal: true,
      registeredAddress: { street: 'Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
    } as never);
    await em.persist(org).flush();
    organizations.push(org.id);
    const account = em.create(CustomerAccount, {
      id: accountId,
      organizationId: org.id,
      email: `${label}-${RUN}@sweep-admission.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Admission',
      lastName: label,
      emailVerifiedAt: new Date(),
      deletedAt: new Date(Date.now() - DELETED_DAYS_AGO * DAY_MS),
    } as never);
    await em.persist(account).flush();
    accounts.push(accountId);
    return { accountId, organizationId: org.id };
  }

  const auditRows = (action: string, objectId: string) => h.em().fork().find(AuditLogEntry, { action, objectId });

  const anonymizedAt = async (id: string): Promise<Date | null> =>
    (await h.em().fork().findOneOrFail(CustomerAccount, { id }, { filters: false })).anonymizedAt ?? null;

  it("both erasures pass a '*' admit that refuses everything: one audit row each, anonymizedAt set, a second sweep writes nothing", async () => {
    const subject = await deletedIndividual('catch-all');

    // The work list is the whole database's; another file's subject failing is not this file's failure.
    await sweepMarked(COMMAND_MIDDLEWARE_FIXTURE_REFUSE_ALL).catch(() => undefined);

    expect(await anonymizedAt(subject.accountId)).not.toBeNull();
    expect(await auditRows('customer_account.anonymized', subject.accountId)).toHaveLength(1);
    expect(await auditRows('organization.anonymized', subject.organizationId)).toHaveLength(1);
    // `observe` still ran, and saw the erasure admitted and audited.
    await vi.waitFor(
      () =>
        expect(
          commandMiddlewareFixtureObserved().some((record) =>
            record.outcome.commands.some(
              (command) =>
                command.action === 'organization.anonymized' &&
                command.objectId === subject.organizationId &&
                !command.refused &&
                command.audited,
            ),
          ),
        ).toBe(true),
      { timeout: 5000 },
    );

    await sweepMarked(COMMAND_MIDDLEWARE_FIXTURE_REFUSE_ALL).catch(() => undefined);
    expect(await auditRows('customer_account.anonymized', subject.accountId)).toHaveLength(1);
    expect(await auditRows('organization.anonymized', subject.organizationId)).toHaveLength(1);
  }, 120_000);

  it('an admit that names the erasure exactly refuses it: the tick throws and logs the error line, nothing is erased, the account stays due', async () => {
    const subject = await deletedIndividual('held');
    const lines: Array<{ level: string; obj: Record<string, unknown>; msg: string }> = [];
    const record =
      (level: string) =>
      (obj: unknown, msg?: string): void =>
        void lines.push({ level, obj: obj as Record<string, unknown>, msg: msg ?? '' });
    const log = { info: record('info'), warn: record('warn'), error: record('error'), debug: record('debug') };

    await expect(
      runAnonymizationSweepTick({
        sweeper: { hasDue: async () => true, sweep: () => sweepMarked(COMMAND_MIDDLEWARE_FIXTURE_ERASURE_HOLD) },
        log: log as never,
      }),
    ).rejects.toBeInstanceOf(AggregateError);

    expect(
      lines.filter(
        (line) =>
          line.level === 'error' &&
          line.msg === 'customers.anonymization.admission_refused' &&
          line.obj['customerAccountId'] === subject.accountId,
      ),
    ).toEqual([
      {
        level: 'error',
        msg: 'customers.anonymization.admission_refused',
        obj: { customerAccountId: subject.accountId, code: 'COMMAND_MIDDLEWARE_FIXTURE_REFUSED' },
      },
    ]);
    expect(await auditRows('customer_account.anonymized', subject.accountId)).toEqual([]);
    expect(await auditRows('organization.anonymized', subject.organizationId)).toEqual([]);
    expect(await anonymizedAt(subject.accountId)).toBeNull();
    expect(await sweeper().hasDue()).toBe(true);
  }, 120_000);
});
