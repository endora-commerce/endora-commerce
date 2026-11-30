import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { EmailDelivery, Organization } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { manifest as organizationsManifest } from '../../../../packages/modules/organizations/src/manifest.js';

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
        taxId: options.taxId ?? `PL7${stamp}`,
        registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
      },
      firstUser: { email, password: 'a-very-strong-password-123!', firstName: 'Anna', lastName: 'Nowak' },
      acceptedTermsVersion: '1.0.0',
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  return { organizationId: (res.json() as { data: { organization: { id: string } } }).data.organization.id, email };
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
    expect(approved[0]!.stateAfter).toMatchObject({ status: 'active', approvedByAdminUserId: null, source: 'organizations.moderation' });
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
