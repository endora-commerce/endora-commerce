import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { SalesChannel, enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { deleteForms, insertFormEntry, publishEntriesForm, type PublishedForm } from '../../helpers/seed-forms.js';
import type { NewsletterErasureService } from '../../../../packages/modules/newsletter/dist/backend/services/erasure.service.js';
import type { ReturnErasurePorts, ReturnErasureService } from '../../../../packages/modules/returns/src/backend/services/return-erasure-service.js';
import { COMMAND_MIDDLEWARE_FIXTURE_REFUSE_ALL } from '../../../src/apps/example/modules/command_middleware_fixture/manifest.js';

/** What each module's composed erasure service offers its two triggers. */
interface ErasureTriggers {
  eraseForAccount(customerAccountId: string): Promise<number>;
  /** What the module's erasure pass calls for an anonymised account (issue #3915). */
  erase(customerAccountId: string): Promise<number>;
}

/**
 * Issue #2189, `specs/189-command-middleware/` D-296.13, FR-066 (and T102) —
 * the erasures no field set carries, declared in their manifests'
 * `erasureActions`, pass a catch-all `admit`: `newsletter_subscriber.erase_for_account`,
 * `forms.entries.erase_for_account` and `return_case.erase_personal_data`. Before
 * the ruling `refuse-all-marked` (`'*'`) refused each of them, from the event and
 * from the reconciliation alike.
 *
 * On the composed `example` platform, as `anonymization-sweep-admission.test.ts`
 * (#2161): `command_middleware_fixture`'s `refuse-all-marked` refuses every
 * Command of a request whose id carries its marker. Each module's composed
 * erasure service runs both of its triggers inside a system scope carrying the
 * marker — the event's body (`eraseForAccount`) and what the erasure
 * pass calls (`erase`) — for an account already anonymised. Each erases
 * and writes its one audit entry. That an exact listing still refuses them is
 * the composition's (`compose.forms.test.ts`). Beside them, two erasures with
 * other triggers: `return_case.guest_data.erase` from the retention sweep, and
 * `organization.join_request.erase_texts` from the anonymisation subscriber,
 * where it runs as a root Command (#2224 review).
 */
describe('manifest-declared erasures under a catch-all admit (#2189, D-296.13)', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 8);
  const accounts: string[] = [];
  const emails: string[] = [];
  const forms: string[] = [];
  const cases: string[] = [];
  const joinRequests: string[] = [];
  let organizationId: string;
  let channelId: string;
  let form: PublishedForm;

  const sql = async <T>(query: string, params: unknown[] = []): Promise<T> =>
    (await h.em().getConnection().execute(query, params)) as T;

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
    organizationId = await seedCrmOrganization(h.em(), `manifest-erasure-${RUN}`);
    channelId = (await h.em().fork().findOneOrFail(SalesChannel, { code: 'default' })).id;
    form = await publishEntriesForm(h, `Manifest erasure ${RUN}`);
    forms.push(form.detail.id);
  }, 120_000);

  afterAll(async () => {
    if (h) {
      await deleteForms(h, forms);
      if (cases.length > 0) await sql(`delete from "return_cases" where "id" = any(?::uuid[])`, [`{${cases.join(',')}}`]);
      if (joinRequests.length > 0) {
        await sql(`delete from "organization_join_requests" where "id" = any(?::uuid[])`, [`{${joinRequests.join(',')}}`]);
      }
      if (emails.length > 0) {
        await sql(`delete from "newsletter_subscribers" where "email" = any(?::text[])`, [`{${emails.join(',')}}`]);
        await sql(`delete from "newsletter_suppressions" where "email" = any(?::text[])`, [`{${emails.join(',')}}`]);
      }
      if (accounts.length > 0) {
        await sql(`delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
      }
    }
    await teardownBackendServer(h);
  });

  /** Run `fn` in a system scope whose request id carries the catch-all marker. */
  const refusingAll = <T>(fn: () => Promise<T>): Promise<T> =>
    enterSystemScope('integration test: manifest-declared erasures under a catch-all admit (#2189)', fn, {
      requestMeta: { requestId: `${COMMAND_MIDDLEWARE_FIXTURE_REFUSE_ALL}${RUN}-${randomUUID().slice(0, 8)}`, ipAddress: null, userAgent: null },
      container: h.container,
    });

  /** A customer account of the organisation, already anonymised. */
  async function anonymisedAccount(label: string): Promise<string> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${label}-${RUN}@manifest-erasure.test`,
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

  const auditCount = async (action: string, objectId: string): Promise<number> =>
    (
      await sql<Array<{ n: number }>>(`select count(*)::int as "n" from "audit_log_entries" where "action" = ? and "object_id" = ?`, [
        action,
        objectId,
      ])
    )[0]!.n;

  const service = (name: string): ErasureTriggers => h.container.resolve(name) as ErasureTriggers;

  /** The rows of one module an account holds, and how many are left. */
  interface Subject {
    readonly action: string;
    readonly service: string;
    /** What the pass calls, where that is not the service's `erase`. */
    pass?(accountId: string): Promise<unknown>;
    seed(accountId: string, label: string): Promise<void>;
    left(accountId: string): Promise<number>;
  }

  const SUBJECTS: readonly Subject[] = [
    {
      action: 'newsletter_subscriber.erase_for_account',
      service: 'newsletterErasureService',
      pass(accountId) {
        type Handed = Parameters<NewsletterErasureService['eraseInPass']>[1];
        return h.container.resolve<NewsletterErasureService>('newsletterErasureService').eraseInPass(accountId, {
          links: h.container.resolve<Handed['links']>('newsletterAccountLinkService'),
          proofs: h.container.resolve<Handed['proofs']>('newsletterSubscriberErasureArchive'),
          sendsNotices: false,
        });
      },
      async seed(accountId, label) {
        const email = `nl-${label}-${RUN}@manifest-erasure.test`;
        emails.push(email);
        await sql(
          `insert into "newsletter_subscribers" ("id", "email", "status", "customer_account_id", "organization_id", "consent_at", "created_at", "updated_at")
           values (gen_random_uuid(), ?, 'active', ?, ?, now(), now(), now())`,
          [email, accountId, organizationId],
        );
      },
      async left(accountId) {
        return (await sql<Array<{ n: number }>>(`select count(*)::int as "n" from "newsletter_subscribers" where "customer_account_id" = ?`, [accountId]))[0]!.n;
      },
    },
    {
      action: 'forms.entries.erase_for_account',
      service: 'formsErasureService',
      async seed(accountId, label) {
        await insertFormEntry(h, {
          form,
          salesChannelId: channelId,
          submittedAt: new Date(),
          answers: { name: `manifest-erasure-${label}` },
          submitterEmail: null,
          owner: { customerAccountId: accountId, organizationId },
        });
      },
      async left(accountId) {
        return (await sql<Array<{ n: number }>>(`select count(*)::int as "n" from "form_entries" where "customer_account_id" = ?`, [accountId]))[0]!.n;
      },
    },
    {
      action: 'return_case.erase_personal_data',
      service: 'returnsErasureService',
      pass(accountId) {
        const returns = h.container.resolve<ReturnErasureService>('returnsErasureService');
        return returns.eraseCases(accountId, (returns as unknown as { deps: { ports(): ReturnErasurePorts } }).deps.ports());
      },
      async seed(accountId) {
        const [row] = await sql<Array<{ id: string }>>(
          `insert into "return_cases" ("id", "kind", "sales_channel_id", "customer_account_id", "organization_id", "status_code", "currency",
             "purchase_date", "contact", "submitted_at", "created_at", "updated_at")
           values (gen_random_uuid(), 'complaint', ?, ?, ?, 'submitted', 'PLN', '2026-10-01', ?::jsonb, now(), now(), now()) returning "id"`,
          [channelId, accountId, organizationId, JSON.stringify({ name: 'Erasure Subject' })],
        );
        cases.push(row!.id);
      },
      async left(accountId) {
        return (
          await sql<Array<{ n: number }>>(
            `select count(*)::int as "n" from "return_cases" where "customer_account_id" = ? and "personal_data_erased_at" is null`,
            [accountId],
          )
        )[0]!.n;
      },
    },
  ];

  it('the marker is live: an undeclared Command in the same scope is refused', async () => {
    const bus = h.container.resolve('commandBus') as CommandBus;
    await expect(
      refusingAll(() => bus.run({ action: 'manifest_erasure_probe.noop', objectType: 'probe', objectId: RUN, run: async () => ({ result: 1, skipAudit: true }) })),
    ).rejects.toMatchObject({ code: 'COMMAND_MIDDLEWARE_FIXTURE_REFUSED' });
  });

  it("return_case.guest_data.erase: the retention sweep passes a '*' admit that refuses everything (#2189)", async () => {
    const [row] = await sql<Array<{ id: string }>>(
      `insert into "return_cases" ("id", "kind", "sales_channel_id", "customer_account_id", "organization_id", "guest_session_id",
         "tracking_version", "status_code", "currency", "purchase_date", "contact", "submitted_at", "closed_at", "created_at", "updated_at")
       values (gen_random_uuid(), 'complaint', ?, null, null, gen_random_uuid(), 1, 'closed', 'PLN', '2026-01-01', ?::jsonb,
               now() - interval '5 years', now() - interval '5 years', now(), now()) returning "id"`,
      [channelId, JSON.stringify({ name: 'Guest Erasure Subject' })],
    );
    cases.push(row!.id);
    // The composed sweep on its own deps — its grant, retention and entity
    // manager — with a bus that runs this test's case alone: the walk still
    // reads every due case in the database, and another file's case is passed
    // over as not there, so it neither counts nor fails this file (#2256).
    type Sweep = { sweep(now: Date): Promise<number> };
    const composed = h.container.resolve('returnsGuestDataErasure') as Sweep & { readonly deps: Record<string, unknown> };
    const bus = composed.deps.commandBus as Pick<CommandBus, 'run'>;
    const Service = composed.constructor as new (deps: Record<string, unknown>) => Sweep;
    const guest = new Service({
      ...composed.deps,
      commandBus: { run: (command: { objectId?: unknown }) => (command.objectId === row!.id ? bus.run(command as never) : Promise.resolve(null)) },
    });

    await expect(refusingAll(() => guest.sweep(new Date()))).resolves.toBe(1);

    const [erased] = await sql<Array<{ at: Date | null }>>(`select "personal_data_erased_at" as "at" from "return_cases" where "id" = ?`, [row!.id]);
    expect(erased!.at).not.toBeNull();
    expect(await auditCount('return_case.guest_data.erase', row!.id)).toBe(1);
  }, 60_000);

  it("organization.join_request.erase_texts: the anonymisation subscriber passes a '*' admit that refuses everything (#2224)", async () => {
    const accountId = await anonymisedAccount('join-request');
    const [row] = await sql<Array<{ id: string }>>(
      `insert into "organization_join_requests" ("id", "organization_id", "customer_account_id", "state", "origin", "routing", "requested_tax_id",
         "language", "note", "expires_at", "created_at", "updated_at", "decided_at", "decided_by_kind")
       values (gen_random_uuid(), ?, ?, 'withdrawn', 'port', 'organization_administrators', 'PL0000000000', 'en', 'Erasure subject note', now(), now(), now(), now(), 'system')
       returning "id"`,
      [organizationId, accountId],
    );
    joinRequests.push(row!.id);
    const port = h.container.resolve('organizationJoinRequestPort') as { onAccountAnonymized(customerAccountId: string): Promise<void> };

    await refusingAll(() => port.onAccountAnonymized(accountId));

    const [erased] = await sql<Array<{ note: string | null }>>(`select "note" from "organization_join_requests" where "id" = ?`, [row!.id]);
    expect(erased!.note).toBeNull();
    expect(await auditCount('organization.join_request.erase_texts', row!.id)).toBe(1);
  }, 60_000);

  it("organization.join_request.erase_texts: the daily reconciliation catches up on a run the subscriber never made, past a '*' admit (#2242)", async () => {
    const anonymised = await anonymisedAccount('join-request-reconcile');
    const live = await anonymisedAccount('join-request-live');
    const request = async (accountId: string): Promise<string> => {
      const [row] = await sql<Array<{ id: string }>>(
        `insert into "organization_join_requests" ("id", "organization_id", "customer_account_id", "state", "origin", "routing", "requested_tax_id",
           "language", "note", "expires_at", "created_at", "updated_at", "decided_at", "decided_by_kind")
         values (gen_random_uuid(), ?, ?, 'withdrawn', 'port', 'organization_administrators', 'PL0000000000', 'en', 'Erasure subject note', now(), now(), now(), now(), 'system')
         returning "id"`,
        [organizationId, accountId],
      );
      joinRequests.push(row!.id);
      return row!.id;
    };
    const missed = await request(anonymised);
    const kept = await request(live);
    // The composed service on its own deps, with an account port that reports
    // only `anonymised` as anonymised: the walk covers the whole table, and
    // erases this test's request alone (`live` stands for a live account).
    const composed = h.container.resolve('organizationJoinRequestPort') as { readonly deps: Record<string, unknown>; constructor: unknown };
    const Service = composed.constructor as new (deps: Record<string, unknown>) => { reconcileErasuresInScope(): Promise<number> };
    const scoped = new Service({
      ...composed.deps,
      accounts: () => ({
        findByIds: async (ids: readonly string[]) => ids.map((id) => ({ id, anonymizedAt: id === anonymised ? new Date() : null })),
      }),
    });

    await expect(refusingAll(() => scoped.reconcileErasuresInScope())).resolves.toBe(1);

    const notes = await sql<Array<{ id: string; note: string | null }>>(
      `select "id", "note" from "organization_join_requests" where "id" = any(?::uuid[])`,
      [`{${missed},${kept}}`],
    );
    expect(Object.fromEntries(notes.map((row) => [row.id, row.note]))).toEqual({ [missed]: null, [kept]: 'Erasure subject note' });
    expect(await auditCount('organization.join_request.erase_texts', missed)).toBe(1);
  }, 60_000);

  describe.each(SUBJECTS.map((subject) => [subject.action, subject] as const))('%s', (_action, subject) => {
    it("the event's erasure passes a '*' admit that refuses everything: the data goes, one audit entry", async () => {
      const accountId = await anonymisedAccount(`event-${subject.service}`);
      await subject.seed(accountId, 'event');
      expect(await subject.left(accountId)).toBe(1);

      await expect(refusingAll(() => service(subject.service).eraseForAccount(accountId))).resolves.toBe(1);

      expect(await subject.left(accountId)).toBe(0);
      expect(await auditCount(subject.action, accountId)).toBe(1);
    }, 60_000);

    it("the erasure pass gets by a '*' admit that refuses everything: the data goes, one audit entry", async () => {
      const accountId = await anonymisedAccount(`pass-${subject.service}`);
      await subject.seed(accountId, 'pass');

      await expect(refusingAll(() => subject.pass?.(accountId) ?? service(subject.service).erase(accountId))).resolves.toBe(1);

      expect(await subject.left(accountId)).toBe(0);
      expect(await auditCount(subject.action, accountId)).toBe(1);
    }, 60_000);
  });
});
