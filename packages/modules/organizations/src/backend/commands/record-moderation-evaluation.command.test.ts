import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { OrganizationModerationDecision } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort, PolicyTraceEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { Organization, type OrganizationStatus } from '../entities/organization.entity.js';
import { OrganizationModerationEvaluation } from '../entities/organization-moderation-evaluation.entity.js';
import { ORGANIZATION_AUDIT_KEYS } from '../services/organization-audit-state.js';
import {
  MODERATION_SOURCE,
  makeRecordModerationEvaluationCommand,
  type RecordModerationEvaluationInput,
} from './record-moderation-evaluation.command.js';

/**
 * `specs/188-policy-points/` T040 (FR-037, FR-038, FR-039) —
 * `organization.moderation.record_evaluation` through the real
 * {@link CommandBus}, over a fake ORM whose transaction holds the rows and the
 * audit entries until it commits.
 */

const ORG = '00000000-0000-4000-8000-000000188101';
// Values a tenant owns, which must never reach the audit log.
const SENTINEL_NAME = 'S188-SENTINEL-NAME';
const SENTINEL_TAX_ID = 'PL188SENTINEL1';

function organization(status: OrganizationStatus, version = 3): Organization {
  return {
    id: ORG,
    name: SENTINEL_NAME,
    taxId: SENTINEL_TAX_ID,
    status,
    version,
    approvedAt: null,
    approvedByAdminUserId: null,
    deletedAt: null,
  } as unknown as Organization;
}

function harness(options: { status?: OrganizationStatus; version?: number; failCommit?: boolean } = {}) {
  const org = organization(options.status ?? 'pending_verification', options.version ?? 3);
  const committedAudit: Array<Record<string, unknown>> = [];
  const committedRows: OrganizationModerationEvaluation[] = [];
  let pendingAudit: Array<Record<string, unknown>> = [];
  let pendingRows: OrganizationModerationEvaluation[] = [];
  let transactions = 0;
  const em = {
    async findOne(entity: unknown, where: { id?: string }) {
      return entity === Organization && where.id === ORG ? org : null;
    },
    create(entity: unknown, data: Record<string, unknown>) {
      expect(entity).toBe(OrganizationModerationEvaluation);
      return Object.assign(new OrganizationModerationEvaluation(), data);
    },
    persist(row: OrganizationModerationEvaluation) {
      pendingRows.push(row);
      return em;
    },
    async flush() {
      if (org.status === 'active' && org.approvedAt && org.version === (options.version ?? 3)) org.version += 1;
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      transactions += 1;
      pendingAudit = [];
      pendingRows = [];
      const result = await cb(em as unknown as EntityManager);
      if (options.failCommit) {
        pendingAudit = [];
        pendingRows = [];
        throw new Error('commit failed');
      }
      committedAudit.push(...pendingAudit);
      committedRows.push(...pendingRows);
      return result;
    },
  };
  const audit = {
    recordWithin(_em: EntityManager, entry: Record<string, unknown>) {
      pendingAudit.push(entry);
      return {} as never;
    },
    async record() {
      throw new Error('the moderation record is audited inside its transaction');
    },
  } as unknown as AuditPort;
  const events = new EventBus<Record<string, EventBase>>();
  const emitted: Array<Record<string, unknown>> = [];
  events.on('organization.status_changed.v1', (payload) => {
    emitted.push(payload as unknown as Record<string, unknown>);
  });
  const bus = new CommandBus({ em: { fork: () => em } } as unknown as MikroORM, audit, events);
  const run = (input: RecordModerationEvaluationInput) =>
    withSystemScope('organizations unit test: record the moderation evaluation', () =>
      bus.run(makeRecordModerationEvaluationCommand(input)),
    );
  return { org, committedAudit, committedRows, emitted, run, transactions: () => transactions };
}

const decision = (verdict: 'approve' | 'hold'): OrganizationModerationDecision => ({
  verdict,
  reasons:
    verdict === 'approve'
      ? [
          { moduleId: 'acme_rules', participantId: 'registry', code: 'registry_validated', codeOwner: 'acme_rules' },
          { moduleId: 'organizations', participantId: 'default', code: 'mode_auto', codeOwner: 'organizations' },
        ]
      : [{ moduleId: 'acme_rules', participantId: 'registry', code: 'participant_failed', codeOwner: 'organizations' }],
});

const trace: PolicyTraceEntry[] = [
  { moduleId: 'acme_off', participantId: 'domains', origin: 'deployment', outcome: 'skipped-absent', durationMs: 0 },
  { moduleId: 'acme_rules', participantId: 'registry', origin: 'deployment', outcome: 'failed', failure: 'timeout', durationMs: 5000 },
  { moduleId: 'organizations', participantId: 'default', origin: 'core', outcome: 'decided', durationMs: 1 },
];

const input = (verdict: 'approve' | 'hold', expectedVersion = 3): RecordModerationEvaluationInput => ({
  organizationId: ORG,
  expectedVersion,
  trigger: 'registered',
  decision: decision(verdict),
  trace,
  inputDigest: { country: 'PL', registryLookupOutcome: 'validated', registryProvider: 'vies', isPersonal: false },
});

describe('organization.moderation.record_evaluation (188 T040)', () => {
  it('records a hold in one transaction, with one entry and no approval', async () => {
    const h = harness();
    const result = await h.run(input('hold'));

    expect(h.transactions()).toBe(1);
    expect(result).toEqual({ applied: true, evaluationId: expect.any(String) });
    expect(h.org.status).toBe('pending_verification');
    expect(h.committedRows).toHaveLength(1);
    expect(h.committedRows[0]).toMatchObject({
      organizationId: ORG,
      trigger: 'registered',
      verdict: 'hold',
      reasons: decision('hold').reasons,
      failed: [{ moduleId: 'acme_rules', participantId: 'registry', kind: 'timeout' }],
      skipped: [{ moduleId: 'acme_off', participantId: 'domains' }],
      organizationVersion: 3,
    });
    expect(h.committedAudit.map((entry) => entry['action'])).toEqual(['organization.moderation.record_evaluation']);
    expect(h.committedAudit[0]).toMatchObject({
      objectType: 'organization',
      objectId: ORG,
      actorAdminUserId: null,
      stateBefore: null,
      stateAfter: {
        evaluationId: (result as { evaluationId: string }).evaluationId,
        trigger: 'registered',
        verdict: 'hold',
        reasonCodes: ['acme_rules:registry:participant_failed'],
        failedParticipants: ['acme_rules:registry:timeout'],
        skippedParticipants: ['acme_off:domains'],
      },
    });
    expect(h.emitted).toEqual([]);
  });

  it('on approve runs the approve Command as a child, in the same transaction, with the moderation source', async () => {
    const h = harness();
    const result = await h.run(input('approve'));

    expect(h.transactions()).toBe(1);
    expect(result.applied).toBe(true);
    expect(h.org.status).toBe('active');
    expect(h.org.approvedByAdminUserId).toBeNull();
    expect(h.committedAudit.map((entry) => entry['action']).sort()).toEqual([
      'organization.approved',
      'organization.moderation.record_evaluation',
    ]);
    const approved = h.committedAudit.find((entry) => entry['action'] === 'organization.approved')!;
    // Issue #2672 — the moderation's code is the entry's own column, not a key of the state.
    expect(approved).toMatchObject({ actorAdminUserId: null, callerSource: MODERATION_SOURCE, stateAfter: { status: 'active' } });
    expect(approved['stateAfter']).not.toHaveProperty('source');
    expect(MODERATION_SOURCE).toBe('organizations.moderation');
    const recorded = h.committedAudit.find((entry) => entry['action'] === 'organization.moderation.record_evaluation')!;
    expect(recorded['stateAfter']).toMatchObject({
      verdict: 'approve',
      reasonCodes: ['acme_rules:registry:registry_validated', 'organizations:default:mode_auto'],
    });
    expect(h.emitted).toEqual([expect.objectContaining({ organizationId: ORG, newStatus: 'active', notifyCustomer: true })]);
  });

  it('writes nothing when the organization moved on: another status, another version, or gone (FR-039)', async () => {
    for (const h of [harness({ status: 'active' }), harness({ status: 'rejected' }), harness({ version: 4 })]) {
      const result = await h.run(input('approve'));
      expect(result).toEqual({ applied: false });
      expect(h.committedRows).toEqual([]);
      expect(h.committedAudit).toEqual([]);
      expect(h.emitted).toEqual([]);
    }
    const missing = harness();
    const result = await missing.run({ ...input('hold'), organizationId: '00000000-0000-4000-8000-0000001881ff' });
    expect(result).toEqual({ applied: false });
    expect(missing.committedAudit).toEqual([]);
  });

  it('rolls the row, the approval and both entries back together when the commit fails', async () => {
    const h = harness({ failCommit: true });
    await expect(h.run(input('approve'))).rejects.toThrow('commit failed');
    expect(h.committedRows).toEqual([]);
    expect(h.committedAudit).toEqual([]);
    expect(h.emitted).toEqual([]);
  });

  it('records only classified keys, and no tenant value (audit-state.md §6)', async () => {
    const h = harness();
    await h.run(input('approve'));
    const keys = h.committedAudit.flatMap((entry) =>
      [entry['stateBefore'], entry['stateAfter']].flatMap((state) => (state ? Object.keys(state as object) : [])),
    );
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(ORGANIZATION_AUDIT_KEYS.has(key), key).toBe(true);
    expectNoAuditValues(h.committedAudit as never, [SENTINEL_NAME, SENTINEL_TAX_ID]);
  });
});
