import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminOrganizationListResponseSchema,
  moderationEvaluationListResponseSchema,
} from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { AdminRole, AdminUser, Organization, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/188-policy-points/` T050 (FR-040, FR-041, FR-044) — the moderation
 * queue's reasons, and an Organization's evaluation history, as the admin
 * reads them.
 *
 *  - The list carries `moderation` only for a pending Organization: the latest
 *    evaluation, or `null` ("No automatic evaluation") when none was recorded.
 *  - Each reason is labelled in the reader's language from the bundle of the
 *    module that owns the code, and a code with no label answers the code.
 *  - `GET /:id/moderation-evaluations` answers the latest ten, newest first,
 *    under `customers:read` and the Organization reach (out of reach: 404).
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const NO_CUSTOMERS = `stub-188-no-customers-${Date.now()}`;
const REP = `stub-188-rep-${Date.now()}`;
const CUSTOMERS_READ_ONLY = `stub-188-customers-read-${Date.now()}`;

describe('the moderation queue and evaluation history (188 T050)', () => {
  let h: BackendServerHandle;
  const stamp = String(Date.now()).slice(-7);
  let seq = 0;
  let withHistory: string;
  let withoutEvaluation: string;
  let unlabelled: string;
  let activeWithRow: string;

  async function organization(status: 'pending_verification' | 'active'): Promise<string> {
    const em = h.em().fork();
    const org = em.create(Organization, {
      name: `Queue 188 ${stamp} ${seq}`,
      taxId: `PL188Q${stamp}${(seq++).toString().padStart(2, '0')}`,
      status,
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
    });
    await em.persist(org).flush();
    return org.id;
  }

  async function evaluation(
    organizationId: string,
    minutesAgo: number,
    verdict: 'approve' | 'hold',
    reasons: Array<{ moduleId: string; participantId: string; code: string; codeOwner: string }>,
    extra: { failed?: unknown[]; skipped?: unknown[]; trigger?: string } = {},
  ): Promise<void> {
    await h
      .em()
      .fork()
      .getConnection()
      .execute(
        `insert into "organization_moderation_evaluations"
           ("id", "organization_id", "trigger", "verdict", "reasons", "failed", "skipped", "input_digest", "organization_version", "created_at")
         values (?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, 1, now() - (? || ' minutes')::interval)`,
        [
          randomUUID(),
          organizationId,
          extra.trigger ?? 'registered',
          verdict,
          JSON.stringify(reasons),
          JSON.stringify(extra.failed ?? []),
          JSON.stringify(extra.skipped ?? []),
          JSON.stringify({ country: 'PL', registryLookupOutcome: 'deferred', registryProvider: 'mf_pl', isPersonal: false }),
          String(minutesAgo),
        ],
      );
  }

  const MANUAL = { moduleId: 'organizations', participantId: 'default', code: 'mode_manual', codeOwner: 'organizations' };
  const FAILED = { moduleId: 'acme_rules', participantId: 'erp', code: 'participant_failed', codeOwner: 'organizations' };

  async function setPreferredLanguage(value: 'pl' | 'en' | null): Promise<void> {
    const em = h.em().fork();
    const admin = await em.findOneOrFail(AdminUser, { id: TEST_ADMIN_ID });
    admin.preferredLanguage = value;
    await em.flush();
  }

  const get = (url: string, cookie = ADMIN.b2b_session) =>
    h.app.inject({ method: 'GET', url, cookies: { b2b_session: cookie } });

  async function queue(): Promise<Map<string, unknown>> {
    const res = await get('/api/v1/admin/organizations?filter[status]=pending_verification&pageSize=200');
    expect(res.statusCode, res.body).toBe(200);
    const body = adminOrganizationListResponseSchema.parse(res.json());
    return new Map(body.data.map((item) => [item.id, item.moderation]));
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    withHistory = await organization('pending_verification');
    withoutEvaluation = await organization('pending_verification');
    unlabelled = await organization('pending_verification');
    activeWithRow = await organization('active');
    await evaluation(withHistory, 30, 'hold', [MANUAL]);
    await evaluation(withHistory, 5, 'hold', [FAILED], {
      trigger: 'registry_lookup_resolved',
      failed: [{ moduleId: 'acme_rules', participantId: 'erp', kind: 'timeout' }],
      skipped: [{ moduleId: 'acme_off', participantId: 'domains' }],
    });
    await evaluation(unlabelled, 1, 'hold', [{ moduleId: 'organizations', participantId: 'default', code: 'not_labelled_anywhere', codeOwner: 'organizations' }]);
    await evaluation(activeWithRow, 1, 'approve', [MANUAL]);

    await withSystemScope('188 T050: two operators without the reach', async () => {
      const em = h.em().fork();
      const noCustomers = em.create(AdminRole, { code: `no_customers_188_${stamp}`, name: 'No customers 188', permissions: ['orders:read'] });
      // A role holding `customers:read` and nothing else, unscoped by any sales-rep assignment.
      const customersReadOnly = em.create(AdminRole, { code: `customers_read_188_${stamp}`, name: 'Customers read 188', permissions: ['customers:read'] });
      let repRole = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!repRole) {
        repRole = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['customers:read'] });
      } else if (!repRole.permissions.includes('customers:read')) {
        repRole.permissions = [...repRole.permissions, 'customers:read'];
      }
      await em.persist([noCustomers, customersReadOnly, repRole]).flush();
      const user = (role: string, label: string) =>
        em.create(AdminUser, { email: `queue-188-${label}-${stamp}@scope.local`, passwordHash: 'x'.repeat(60), adminRoleId: role, firstName: '188', lastName: label });
      const reader = user(noCustomers.id, 'none');
      const rep = user(repRole.id, 'rep');
      const readOnly = user(customersReadOnly.id, 'read-only');
      // The history's Organization is another representative's, so `rep` is out of its reach.
      const owner = user(repRole.id, 'owner');
      await em.persist([reader, rep, readOnly, owner]).flush();
      await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId: withHistory, adminUserId: owner.id })).flush();
      ADMIN_COOKIES[NO_CUSTOMERS] = { adminUserId: reader.id };
      ADMIN_COOKIES[REP] = { adminUserId: rep.id };
      ADMIN_COOKIES[CUSTOMERS_READ_ONLY] = { adminUserId: readOnly.id };
    });
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[NO_CUSTOMERS];
    delete ADMIN_COOKIES[REP];
    delete ADMIN_COOKIES[CUSTOMERS_READ_ONLY];
    await setPreferredLanguage(null);
    await teardownBackendServer(h);
  });

  it('summarises the latest evaluation of a pending organization only, and null when none (FR-044)', async () => {
    await setPreferredLanguage('en');
    const items = await queue();
    expect(items.get(withHistory)).toEqual({
      verdict: 'hold',
      evaluatedAt: expect.any(String),
      reasons: [{ code: 'participant_failed', label: 'A moderation rule failed', moduleId: 'acme_rules', participantId: 'erp' }],
    });
    expect(items.get(withoutEvaluation)).toBeNull();

    const all = await get('/api/v1/admin/organizations?pageSize=200');
    const active = adminOrganizationListResponseSchema.parse(all.json()).data.find((item) => item.id === activeWithRow);
    expect(active).toBeDefined();
    expect(active).not.toHaveProperty('moderation');
  });

  it('labels a reason in the reader’s language, and answers the code when no bundle labels it (FR-041)', async () => {
    await setPreferredLanguage('pl');
    const items = await queue();
    expect((items.get(withHistory) as { reasons: Array<{ label: string }> }).reasons[0]!.label).toBe('Reguła moderacji nie zadziałała');
    expect((items.get(unlabelled) as { reasons: Array<{ code: string; label: string }> }).reasons[0]).toMatchObject({
      code: 'not_labelled_anywhere',
      label: 'not_labelled_anywhere',
    });

    const history = await get(`/api/v1/admin/organizations/${withHistory}/moderation-evaluations`);
    expect(moderationEvaluationListResponseSchema.parse(history.json()).items[1]!.reasons[0]!.label).toBe('Tryb moderacji jest ręczny');
  });

  it('answers the history newest first, with the failed and skipped rules, the trigger and the digest', async () => {
    await setPreferredLanguage('en');
    const res = await get(`/api/v1/admin/organizations/${withHistory}/moderation-evaluations`);
    expect(res.statusCode, res.body).toBe(200);
    const { items } = moderationEvaluationListResponseSchema.parse(res.json());
    expect(items.map((item) => item.trigger)).toEqual(['registry_lookup_resolved', 'registered']);
    expect(items[0]).toMatchObject({
      verdict: 'hold',
      failed: [{ moduleId: 'acme_rules', participantId: 'erp', kind: 'timeout' }],
      skipped: [{ moduleId: 'acme_off', participantId: 'domains' }],
      inputDigest: { country: 'PL', registryLookupOutcome: 'deferred', registryProvider: 'mf_pl', isPersonal: false },
    });
    expect(items[1]!.reasons).toEqual([{ code: 'mode_manual', label: 'Moderation mode is manual', moduleId: 'organizations', participantId: 'default' }]);

    const none = await get(`/api/v1/admin/organizations/${withoutEvaluation}/moderation-evaluations`);
    expect(moderationEvaluationListResponseSchema.parse(none.json()).items).toEqual([]);
  });

  it('keeps the latest ten', async () => {
    const busy = await organization('pending_verification');
    for (let minutes = 12; minutes >= 1; minutes -= 1) await evaluation(busy, minutes, 'hold', [MANUAL]);
    const { items } = moderationEvaluationListResponseSchema.parse((await get(`/api/v1/admin/organizations/${busy}/moderation-evaluations`)).json());
    expect(items).toHaveLength(10);
  });

  it('is gated by customers:read and the organization reach', async () => {
    const refused = await get(`/api/v1/admin/organizations/${withHistory}/moderation-evaluations`, NO_CUSTOMERS);
    expect(refused.statusCode, refused.body).toBe(403);
    const outOfReach = await get(`/api/v1/admin/organizations/${withHistory}/moderation-evaluations`, REP);
    expect(outOfReach.statusCode, outOfReach.body).toBe(404);
    const unknown = await get(`/api/v1/admin/organizations/${randomUUID()}/moderation-evaluations`);
    expect(unknown.statusCode).toBe(404);
  });

  it('answers a role holding only customers:read, for an organization within its reach (FR-040)', async () => {
    const res = await get(`/api/v1/admin/organizations/${withHistory}/moderation-evaluations`, CUSTOMERS_READ_ONLY);
    expect(res.statusCode, res.body).toBe(200);
    expect(moderationEvaluationListResponseSchema.parse(res.json()).items.map((item) => item.trigger)).toEqual([
      'registry_lookup_resolved',
      'registered',
    ]);
  });
});
