import type { PolicyOutcome } from './policy-points.js';
import { toPolicyPointDeclaration } from './policy-points.js';
import { describe, expect, it } from 'vitest';
import {
  ORGANIZATION_MODERATION_REASON_CODES,
  ORGANIZATION_POLICY_POINTS,
  moderationEvaluationRecordSchema,
  organizationModerationDecisionSchema,
  organizationModerationInputSchema,
  organizationModerationSummarySchema,
  organizationModerationVerdictSchema,
  type OrganizationModerationVerdict,
} from './organizations.moderation-policy.js';

/**
 * `specs/188-policy-points/` T038 (FR-030, FR-033, FR-034) — the first
 * `commutative` point, `organizations.moderation`: its schemas, and its
 * `combine` (hold wins, the winners' reasons, `codeOwner` for a substitute).
 * The commutativity proof over sample sets runs in the organizations package
 * (`organization-moderation-policy.test.ts`), because this package cannot
 * depend on `@endora-commerce/test-kit`, which depends on it.
 */

const point = ORGANIZATION_POLICY_POINTS.moderation;
const ORG = '00000000-0000-4000-8000-000000188001';

const input = {
  trigger: 'registered' as const,
  organization: { id: ORG, isPersonal: false, country: 'PL', taxId: 'PL5260001246', salesChannelId: null },
  registryLookup: { outcome: 'validated' as const, provider: 'vies' as const },
  firstAccountEmailDomain: 'example.test',
};

const outcome = (
  moduleId: string,
  participantId: string,
  verdict: OrganizationModerationVerdict,
  substituted = false,
): PolicyOutcome<OrganizationModerationVerdict> => ({ moduleId, participantId, verdict, substituted });

describe('organizations.moderation — schemas (188 T038)', () => {
  it('declares a commutative point with a 5 s budget, a substitute and the four default codes', () => {
    expect(toPolicyPointDeclaration(point)).toEqual({
      id: 'organizations.moderation',
      combiner: 'commutative',
      budgetMs: 5_000,
      onFailure: 'substitute',
      defaultReasonCodes: ['mode_auto', 'mode_manual', 'default_unreadable', 'participant_failed'],
    });
    expect([...ORGANIZATION_MODERATION_REASON_CODES]).toEqual(point.defaultReasonCodes);
  });

  it('parses the input, and refuses an unknown trigger and a two-letter country it was not given', () => {
    expect(organizationModerationInputSchema.parse(input)).toEqual(input);
    expect(organizationModerationInputSchema.safeParse({ ...input, trigger: 'manual' }).success).toBe(false);
    expect(
      organizationModerationInputSchema.safeParse({ ...input, organization: { ...input.organization, country: 'POL' } }).success,
    ).toBe(false);
    expect(
      organizationModerationInputSchema.safeParse({ ...input, registryLookup: { outcome: null, provider: null } }).success,
    ).toBe(true);
  });

  it('has no reject verdict, in a participant verdict or in a decision (FR-030)', () => {
    expect(organizationModerationVerdictSchema.safeParse({ verdict: 'approve', reasonCode: 'mode_auto' }).success).toBe(true);
    expect(organizationModerationVerdictSchema.safeParse({ verdict: 'hold', reasonCode: 'mode_manual' }).success).toBe(true);
    expect(organizationModerationVerdictSchema.safeParse({ verdict: 'reject', reasonCode: 'mode_manual' }).success).toBe(false);
    expect(organizationModerationVerdictSchema.safeParse({ verdict: 'hold', reasonCode: 'Not A Code' }).success).toBe(false);
    expect(organizationModerationDecisionSchema.safeParse({ verdict: 'reject', reasons: [] }).success).toBe(false);
  });

  it('a participant failure substitutes a hold with participant_failed (FR-034)', () => {
    expect(point.onParticipantFailure?.({ moduleId: 'acme', participantId: 'erp', kind: 'timeout' }, undefined)).toEqual({
      verdict: 'hold',
      reasonCode: 'participant_failed',
    });
  });

  it('the admin read shapes parse a summary and a record', () => {
    const reason = { code: 'mode_manual', label: 'Manual moderation', moduleId: 'organizations', participantId: 'default' };
    expect(
      organizationModerationSummarySchema.parse({ verdict: 'hold', evaluatedAt: '2026-11-30T10:00:00.000Z', reasons: [reason] }),
    ).toMatchObject({ verdict: 'hold' });
    expect(
      moderationEvaluationRecordSchema.parse({
        id: ORG,
        trigger: 'registry_lookup_resolved',
        verdict: 'approve',
        createdAt: '2026-11-30T10:00:00.000Z',
        reasons: [reason],
        failed: [{ moduleId: 'acme', participantId: 'erp', kind: 'threw' }],
        skipped: [{ moduleId: 'acme_off', participantId: 'erp' }],
        inputDigest: { country: 'PL', registryLookupOutcome: null, registryProvider: null, isPersonal: false },
      }),
    ).toMatchObject({ trigger: 'registry_lookup_resolved' });
  });
});

describe('organizations.moderation — combine (188 T038, FR-033)', () => {
  it('approves when every rule approves, with every approving reason', () => {
    const decision = point.combine([
      outcome('acme', 'registry', { verdict: 'approve', reasonCode: 'registry_validated' }),
      outcome('organizations', 'default', { verdict: 'approve', reasonCode: 'mode_auto' }),
    ]);
    expect(decision).toEqual({
      verdict: 'approve',
      reasons: [
        { moduleId: 'acme', participantId: 'registry', code: 'registry_validated', codeOwner: 'acme' },
        { moduleId: 'organizations', participantId: 'default', code: 'mode_auto', codeOwner: 'organizations' },
      ],
    });
  });

  it('a hold wins over every approve, and carries only the holding reasons', () => {
    const decision = point.combine([
      outcome('acme', 'registry', { verdict: 'approve', reasonCode: 'registry_validated' }),
      outcome('beta', 'domains', { verdict: 'hold', reasonCode: 'domain_listed' }),
      outcome('organizations', 'default', { verdict: 'hold', reasonCode: 'mode_manual' }),
    ]);
    expect(decision.verdict).toBe('hold');
    expect(decision.reasons.map((reason) => reason.code)).toEqual(['domain_listed', 'mode_manual']);
  });

  it('a substitute is labelled by organizations, whatever module failed', () => {
    const decision = point.combine([
      outcome('acme', 'registry', { verdict: 'hold', reasonCode: 'participant_failed' }, true),
      outcome('organizations', 'default', { verdict: 'approve', reasonCode: 'mode_auto' }),
    ]);
    expect(decision).toEqual({
      verdict: 'hold',
      reasons: [{ moduleId: 'acme', participantId: 'registry', code: 'participant_failed', codeOwner: 'organizations' }],
    });
  });

  it('every decision it returns parses under the decision schema', () => {
    const decision = point.combine([outcome('organizations', 'default', { verdict: 'hold', reasonCode: 'default_unreadable' })]);
    expect(organizationModerationDecisionSchema.parse(decision)).toEqual(decision);
  });
});
