import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { CustomerAccount, EmailDelivery, Organization } from '../../helpers/package-entities.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { MODERATION_POLICY_FIXTURE_DOMAINS } from '../../../src/apps/example/modules/moderation_policy_fixture/manifest.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { manifest as organizationsManifest } from '../../../../packages/modules/organizations/src/manifest.js';
import { registeredOrganizationId } from '../../helpers/approve-registered-organization.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';

/**
 * `specs/188-policy-points/` — the organization moderation policy, measured
 * against PostgreSQL on the composed platform.
 *
 * T041 (US2, FR-035, FR-037, FR-038, FR-045, SC-002, SC-005): with no
 * contributed rule the outcomes are the previous release's — `auto` approves
 * through the approve Command as the `system` actor with the source
 * `organizations.moderation`, sends the approval mail and emits
 * `organization.status_changed.v1`; `manual` stays pending — and each
 * registration writes one evaluation row, audited. Nothing ever rejects.
 *
 * T049 (US3, FR-033, FR-034, D-295 item 6) and T061 (XVII): the `example`
 * deployment's `moderation_policy_fixture` contributes two rules. A contributed
 * hold wins over every approve, a rule that throws or runs out of its budget
 * holds with `participant_failed`, `manual` holds whatever the rules approve,
 * and switched off the rules are skipped, listed as skipped, and take part
 * again once switched back on — no restart.
 *
 * T057 (US4, FR-036): an administrator's retry that resolves a `deferred`
 * registry lookup of a pending Organization evaluates the policy again, with
 * the trigger `registry_lookup_resolved`; a lookup still deferred, or an
 * Organization no longer pending, is not evaluated again.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

interface EvaluationRow {
  organization_id: string;
  trigger: string;
  verdict: string;
  reasons: Array<{ moduleId: string; participantId: string; code: string; codeOwner: string }>;
  failed: Array<{ moduleId: string; participantId: string; kind: string }>;
  skipped: Array<{ moduleId: string; participantId: string }>;
  input_digest: Record<string, unknown>;
  organization_version: number;
}

async function evaluationRows(h: BackendServerHandle, organizationId: string): Promise<EvaluationRow[]> {
  return h
    .em()
    .fork()
    .getConnection()
    .execute<EvaluationRow[]>(
      `select * from "organization_moderation_evaluations" where "organization_id" = ? order by "created_at" asc`,
      [organizationId],
    );
}

async function setModerationMode(h: BackendServerHandle, value: 'auto' | 'manual'): Promise<void> {
  const res = await h.app.inject({
    method: 'PUT',
    url: '/api/v1/admin/settings/organizations.moderation.mode/value',
    cookies: ADMIN,
    payload: { scope: 'all', value },
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
}

let registrationSeq = 0;
/** A storefront self-registration; the moderation reactor runs before the response. */
async function register(
  h: BackendServerHandle,
  label: string,
  options: { emailDomain?: string; taxId?: string } = {},
): Promise<{ organizationId: string; email: string }> {
  const stamp = `${String(Date.now()).slice(-6)}${(registrationSeq++).toString().padStart(2, '0')}`;
  const email = `moderation-188-${label}-${stamp}@${options.emailDomain ?? 'example.test'}`;
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/organizations/register',
    payload: {
      organization: {
        name: `Moderation 188 ${label} ${stamp}`,
        taxId: options.taxId ?? `PL${uniqueNip()}`,
        registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
      },
      firstUser: { email, password: 'a-very-strong-password-123!', firstName: 'Anna', lastName: 'Nowak' },
      acceptedTermsVersion: '1.0.0',
    },
  });
  expect(res.statusCode, res.body).toBe(202);
  return { organizationId: await registeredOrganizationId(h, email), email };
}

async function statusOf(h: BackendServerHandle, organizationId: string): Promise<string> {
  const em = h.em().fork();
  return (await em.findOneOrFail(Organization, { id: organizationId })).status;
}

async function auditEntries(h: BackendServerHandle, organizationId: string): Promise<AuditLogEntry[]> {
  return h.em().fork().find(AuditLogEntry, { objectType: 'organization', objectId: organizationId }, { orderBy: { actedAt: 'asc' } });
}

describe('organization moderation policy — no contributed rule (188 T041)', () => {
  let h: BackendServerHandle;
  const statusChanges: Array<{ organizationId: string; newStatus: string }> = [];
  let off: () => void = () => undefined;

  beforeAll(async () => {
    h = await setupBackendServer();
    await new ManifestReconciler(h.em()).apply([organizationsManifest.settings!]);
    off = h.eventBus.on('organization.status_changed.v1' as never, ((payload: { organizationId: string; newStatus: string }) => {
      statusChanges.push({ organizationId: payload.organizationId, newStatus: payload.newStatus });
    }) as never);
  });

  afterAll(async () => {
    off();
    await setModerationMode(h, 'manual');
    await teardownBackendServer(h);
  });

  it('auto approves as the system with the moderation source, mails, emits, and records one evaluation', async () => {
    await setModerationMode(h, 'auto');
    const { organizationId } = await register(h, 'auto');

    expect(await statusOf(h, organizationId)).toBe('active');
    const entries = await auditEntries(h, organizationId);
    const approved = entries.filter((entry) => entry.action === 'organization.approved');
    expect(approved).toHaveLength(1);
    expect(approved[0]!.actorAdminUserId ?? null).toBeNull();
    // Issue #2672 — the moderation's code is the entry's own column, not a key of the state.
    expect(approved[0]!.stateAfter).toMatchObject({ status: 'active', approvedByAdminUserId: null });
    expect(approved[0]!.stateAfter).not.toHaveProperty('source');
    expect(approved[0]!.callerSource).toBe('organizations.moderation');
    const recorded = entries.filter((entry) => entry.action === 'organization.moderation.record_evaluation');
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.actorAdminUserId ?? null).toBeNull();
    expect(recorded[0]!.stateAfter).toMatchObject({
      trigger: 'registered',
      verdict: 'approve',
      reasonCodes: ['organizations:default:mode_auto'],
      failedParticipants: [],
      skippedParticipants: [],
    });

    const rows = await evaluationRows(h, organizationId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      trigger: 'registered',
      verdict: 'approve',
      reasons: [{ moduleId: 'organizations', participantId: 'default', code: 'mode_auto', codeOwner: 'organizations' }],
      failed: [],
      skipped: [],
      input_digest: { country: 'PL', isPersonal: false },
    });
    expect(statusChanges.filter((change) => change.organizationId === organizationId)).toEqual([
      { organizationId, newStatus: 'active' },
    ]);
    await expect
      .poll(async () => h.em().fork().count(EmailDelivery, { messageId: { $like: `organization.approved.${organizationId}.%` } }))
      .toBe(1);
  });

  it('manual stays pending, records one hold, approves nothing and mails no approval', async () => {
    await setModerationMode(h, 'manual');
    const { organizationId } = await register(h, 'manual');

    expect(await statusOf(h, organizationId)).toBe('pending_verification');
    const rows = await evaluationRows(h, organizationId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      verdict: 'hold',
      reasons: [{ moduleId: 'organizations', participantId: 'default', code: 'mode_manual', codeOwner: 'organizations' }],
    });
    const actions = (await auditEntries(h, organizationId)).map((entry) => entry.action);
    expect(actions).toContain('organization.moderation.record_evaluation');
    expect(actions).not.toContain('organization.approved');
    expect(statusChanges.filter((change) => change.organizationId === organizationId)).toEqual([]);
    expect(await h.em().fork().count(EmailDelivery, { messageId: { $like: `organization.approved.${organizationId}.%` } })).toBe(0);
  });

  it('a deferred lookup resolving later under auto approves nothing and records nothing (FR-045, T057)', async () => {
    // Registered under `manual` with a deferred registry lookup; the harness's
    // fake answers `validated` for a tax ID ending in 00000.
    await setModerationMode(h, 'manual');
    const em = h.em().fork();
    const stamp = `${String(Date.now()).slice(-6)}${(registrationSeq++).toString().padStart(2, '0')}`;
    const organization = em.create(Organization, {
      name: `Moderation 188 resolved ${stamp}`,
      taxId: `PL9${stamp}00000`,
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
      vatValidationOutcome: 'deferred',
      vatValidationProvider: 'vies',
      vatValidatedAt: new Date(),
    });
    await em.persist(organization).flush();
    h.eventBus.emit('organization.registered.v1' as never, {
      eventId: crypto.randomUUID(),
      occurredAt: new Date().toISOString(),
      organizationId: organization.id,
    } as never);
    await expect.poll(async () => (await evaluationRows(h, organization.id)).length).toBe(1);

    // The setting becomes `auto`, then an administrator re-runs the lookup and it resolves.
    await setModerationMode(h, 'auto');
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${organization.id}/vat-validations`,
      cookies: ADMIN,
      payload: { providerHint: 'vies' },
    });
    expect(res.statusCode, res.body).toBe(200);
    // A re-evaluation would have been dispatched by the route's own request; one more round trip settles it.
    const settle = await h.app.inject({ method: 'GET', url: `/api/v1/admin/organizations/${organization.id}`, cookies: ADMIN });
    expect(settle.statusCode, settle.body).toBe(200);

    expect((await h.em().fork().findOneOrFail(Organization, { id: organization.id })).vatValidationOutcome).toBe('validated');
    expect(await statusOf(h, organization.id)).toBe('pending_verification');
    expect(await evaluationRows(h, organization.id)).toHaveLength(1);
    const actions = (await auditEntries(h, organization.id)).map((entry) => entry.action);
    expect(actions.filter((action) => action === 'organization.moderation.record_evaluation')).toHaveLength(1);
    expect(actions).not.toContain('organization.approved');
  });

  it('rejects nothing under either setting (SC-005)', async () => {
    const created: string[] = [];
    for (const mode of ['auto', 'manual'] as const) {
      await setModerationMode(h, mode);
      created.push((await register(h, `never-reject-${mode}`)).organizationId);
    }
    for (const organizationId of created) {
      expect(await statusOf(h, organizationId)).not.toBe('rejected');
      expect((await auditEntries(h, organizationId)).map((entry) => entry.action)).not.toContain('organization.rejected');
    }
  });
});

describe('organization moderation policy — contributed rules (188 T049, T061)', () => {
  const FIXTURE = 'moderation_policy_fixture';
  let h: BackendServerHandle;
  let seq = 0;

  /**
   * A pending Organization whose registry lookup already answered, and its
   * Administrator — then the registration event, which the reactor answers.
   * The lookup outcome cannot be chosen through the storefront registration,
   * so the trigger is the event itself.
   */
  async function seedRegistered(
    label: string,
    domain: string,
    outcome: 'validated' | 'failed' | 'deferred',
    taxIdSuffix = '',
  ): Promise<string> {
    const em = h.em().fork();
    const stamp = `${String(Date.now()).slice(-6)}${(seq++).toString().padStart(2, '0')}`;
    const organization = em.create(Organization, {
      name: `Moderation 188 ${label} ${stamp}`,
      taxId: `PL8${stamp}${taxIdSuffix}`,
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
      vatValidationOutcome: outcome,
      vatValidationProvider: 'mf_pl',
      vatValidatedAt: new Date(),
    });
    await em.persist(organization).flush();
    await em
      .persist(
        em.create(CustomerAccount, {
          organizationId: organization.id,
          email: `moderation-188-${label}-${stamp}@${domain}`,
          passwordHash: 'x'.repeat(60),
          firstName: 'Org',
          lastName: 'Admin',
          organizationRoleId: await predefinedRoleIdOf(em, organization.id, 'administrator'),
          emailVerifiedAt: new Date(),
        }),
      )
      .flush();
    h.eventBus.emit('organization.registered.v1' as never, {
      eventId: crypto.randomUUID(),
      occurredAt: new Date().toISOString(),
      organizationId: organization.id,
    } as never);
    await expect.poll(async () => (await evaluationRows(h, organization.id)).length).toBe(1);
    return organization.id;
  }

  async function withFixture<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
    const before = registryCache.enabledIds();
    registryCache.__setEnabledForTesting(enabled ? [...new Set([...before, FIXTURE])] : before.filter((id) => id !== FIXTURE));
    try {
      return await run();
    } finally {
      registryCache.__setEnabledForTesting([...before]);
    }
  }

  const codes = (row: EvaluationRow | undefined): string[] =>
    (row?.reasons ?? []).map((reason) => `${reason.moduleId}:${reason.participantId}:${reason.code}`);

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
    await new ManifestReconciler(h.em()).apply([organizationsManifest.settings!]);
  });

  afterAll(async () => {
    await setModerationMode(h, 'manual');
    await teardownBackendServer(h);
  });

  it('approves a validated lookup under auto, with the contributor\'s code in the audit entry', async () => {
    await setModerationMode(h, 'auto');
    const organizationId = await seedRegistered('validated', MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY, 'validated');

    expect(await statusOf(h, organizationId)).toBe('active');
    const [row] = await evaluationRows(h, organizationId);
    expect(row!.verdict).toBe('approve');
    expect(codes(row)).toEqual([
      'moderation_policy_fixture:domains:no_objection',
      'moderation_policy_fixture:registry:registry_validated',
      'organizations:default:mode_auto',
    ]);
    expect(row!.reasons.find((reason) => reason.code === 'registry_validated')!.codeOwner).toBe(FIXTURE);
    const recorded = (await auditEntries(h, organizationId)).find((entry) => entry.action === 'organization.moderation.record_evaluation');
    expect((recorded!.stateAfter as { reasonCodes: string[] }).reasonCodes).toContain('moderation_policy_fixture:registry:registry_validated');
    const approved = (await auditEntries(h, organizationId)).find((entry) => entry.action === 'organization.approved');
    expect(approved!.callerSource).toBe('organizations.moderation');
  });

  it('holds a failed lookup under auto, with only the holding reason', async () => {
    await setModerationMode(h, 'auto');
    const organizationId = await seedRegistered('failed', MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY, 'failed');

    expect(await statusOf(h, organizationId)).toBe('pending_verification');
    const [row] = await evaluationRows(h, organizationId);
    expect(row!.verdict).toBe('hold');
    expect(codes(row)).toEqual(['moderation_policy_fixture:registry:registry_not_validated']);
  });

  it('an approve plus a hold is a hold (FR-033)', async () => {
    await setModerationMode(h, 'auto');
    const { organizationId } = await register(h, 'listed', { emailDomain: MODERATION_POLICY_FIXTURE_DOMAINS.HOLD });

    expect(await statusOf(h, organizationId)).toBe('pending_verification');
    const [row] = await evaluationRows(h, organizationId);
    expect(row!.verdict).toBe('hold');
    expect(codes(row)).toEqual(['moderation_policy_fixture:domains:domain_listed']);
    expect((await auditEntries(h, organizationId)).map((entry) => entry.action)).not.toContain('organization.approved');
  });

  it('a throwing rule and a timed-out rule each hold with participant_failed (FR-034)', async () => {
    await setModerationMode(h, 'auto');
    for (const [domain, kind] of [
      [MODERATION_POLICY_FIXTURE_DOMAINS.THROW, 'threw'],
      [MODERATION_POLICY_FIXTURE_DOMAINS.SLOW, 'timeout'],
    ] as const) {
      const { organizationId } = await register(h, kind, { emailDomain: domain });
      expect(await statusOf(h, organizationId)).toBe('pending_verification');
      const [row] = await evaluationRows(h, organizationId);
      expect(row!.verdict).toBe('hold');
      expect(row!.reasons).toEqual([
        { moduleId: FIXTURE, participantId: 'domains', code: 'participant_failed', codeOwner: 'organizations' },
      ]);
      expect(row!.failed).toEqual([{ moduleId: FIXTURE, participantId: 'domains', kind }]);
      const recorded = (await auditEntries(h, organizationId)).find((entry) => entry.action === 'organization.moderation.record_evaluation');
      expect(recorded!.stateAfter).toMatchObject({ failedParticipants: [`${FIXTURE}:domains:${kind}`] });
    }
  }, 30_000);

  it('under manual, every contributed approve still holds (D-295 item 6)', async () => {
    await setModerationMode(h, 'manual');
    const organizationId = await seedRegistered('manual', MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY, 'validated');

    expect(await statusOf(h, organizationId)).toBe('pending_verification');
    const [row] = await evaluationRows(h, organizationId);
    expect(row!.verdict).toBe('hold');
    expect(codes(row)).toEqual(['organizations:default:mode_manual']);
  });

  /** An administrator's "Validate now", answered by the harness's fake registry by the tax ID's last digits. */
  const validateNow = async (organizationId: string): Promise<void> => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${organizationId}/vat-validations`,
      cookies: ADMIN,
      payload: { providerHint: 'vies' },
    });
    expect(res.statusCode, res.body).toBe(200);
  };

  it('re-evaluates when a deferred lookup resolves, and the second evaluation approves (T057, FR-036)', async () => {
    await setModerationMode(h, 'auto');
    // The harness's fake answers `validated` for a tax ID ending in 00000.
    const organizationId = await seedRegistered('deferred', MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY, 'deferred', '00000');
    const [first] = await evaluationRows(h, organizationId);
    expect(first).toMatchObject({ trigger: 'registered', verdict: 'hold' });
    expect(codes(first)).toEqual(['moderation_policy_fixture:registry:registry_not_validated']);

    await validateNow(organizationId);
    await expect.poll(async () => (await evaluationRows(h, organizationId)).length).toBe(2);
    const second = (await evaluationRows(h, organizationId))[1]!;
    expect(second).toMatchObject({ trigger: 'registry_lookup_resolved', verdict: 'approve' });
    expect(codes(second)).toContain('moderation_policy_fixture:registry:registry_validated');
    await expect.poll(() => statusOf(h, organizationId)).toBe('active');
  });

  it('does not re-evaluate a lookup that is still deferred, nor one of an organization no longer pending', async () => {
    await setModerationMode(h, 'auto');
    // …and `deferred` for one ending in 99999.
    const stillDeferred = await seedRegistered('still-deferred', MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY, 'deferred', '99999');
    await validateNow(stillDeferred);

    const notPending = await seedRegistered('not-pending', MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY, 'deferred', '00000');
    await h.em().fork().getConnection().execute(`update "organizations" set "status" = 'blocked' where "id" = ?`, [notPending]);
    await validateNow(notPending);

    // A re-evaluation would have been dispatched by the route's own request; one more round trip settles it.
    await validateNow(stillDeferred);
    expect(await evaluationRows(h, stillDeferred)).toHaveLength(1);
    expect(await evaluationRows(h, notPending)).toHaveLength(1);
  });

  it('switched off, the rules are skipped and listed; switched on, they take part again (T061, XVII)', async () => {
    await setModerationMode(h, 'auto');
    const off = await withFixture(false, () => register(h, 'off', { emailDomain: MODERATION_POLICY_FIXTURE_DOMAINS.HOLD }));
    expect(await statusOf(h, off.organizationId)).toBe('active');
    const [offRow] = await evaluationRows(h, off.organizationId);
    expect(offRow!.verdict).toBe('approve');
    expect(codes(offRow)).toEqual(['organizations:default:mode_auto']);
    expect(offRow!.skipped).toEqual([
      { moduleId: FIXTURE, participantId: 'domains' },
      { moduleId: FIXTURE, participantId: 'registry' },
    ]);
    const recorded = (await auditEntries(h, off.organizationId)).find((entry) => entry.action === 'organization.moderation.record_evaluation');
    expect(recorded!.stateAfter).toMatchObject({ skippedParticipants: [`${FIXTURE}:domains`, `${FIXTURE}:registry`] });

    const on = await withFixture(true, () => register(h, 'on', { emailDomain: MODERATION_POLICY_FIXTURE_DOMAINS.HOLD }));
    expect(await statusOf(h, on.organizationId)).toBe('pending_verification');
    const [onRow] = await evaluationRows(h, on.organizationId);
    expect(codes(onRow)).toEqual(['moderation_policy_fixture:domains:domain_listed']);
    expect(onRow!.skipped).toEqual([]);
  });
});
