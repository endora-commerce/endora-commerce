import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  POLICY_BUDGET_DEFAULT_MS,
  POLICY_PARTICIPANT_ID_RE,
  POLICY_POINT_ID_RE,
  POLICY_REASON_CODE_RE,
  PolicyContributionDeclarationSchema,
  PolicyPointDeclarationSchema,
  definePolicyPoint,
  policyReasonLabelKey,
  toPolicyPointDeclaration,
  type ChainPolicyPoint,
  type CommutativePolicyPoint,
  type PolicyOutcome,
} from './policy-points.js';

/**
 * `specs/188-policy-points/` T003 (FR-001, FR-002, FR-009, FR-041;
 * `contracts/policy-points-api.md` §1): the platform-free half of a policy
 * point — the ref an owner publishes, its manifest declaration, and the
 * reason-code label key.
 */

const input = z.object({ organizationId: z.string() });
const verdict = z.object({ verdict: z.enum(['approve', 'hold']), reasonCode: z.string() });
const decision = z.object({ verdict: z.enum(['approve', 'hold']), reasons: z.array(z.string()) });

const chainSpec = {
  id: 'widgets.screening',
  combiner: 'chain' as const,
  input,
  verdict,
  defaultReasonCodes: ['mode_auto', 'mode_manual'],
};

const commutativeSpec = {
  id: 'widgets.moderation',
  combiner: 'commutative' as const,
  input,
  verdict,
  decision,
  defaultReasonCodes: ['mode_auto'],
  combine: (outcomes: readonly PolicyOutcome<z.infer<typeof verdict>>[]) => ({
    verdict: outcomes.some((o) => o.verdict.verdict === 'hold') ? ('hold' as const) : ('approve' as const),
    reasons: outcomes.map((o) => o.verdict.reasonCode),
  }),
};

describe('definePolicyPoint (188 T003, FR-001)', () => {
  it('builds a frozen chain ref whose decision schema is its verdict schema and whose budget defaults to 500 ms', () => {
    const ref = definePolicyPoint(chainSpec);
    expect(ref.id).toBe('widgets.screening');
    expect(ref.combiner).toBe('chain');
    expect(ref.decision).toBe(verdict);
    expect(ref.budgetMs).toBe(POLICY_BUDGET_DEFAULT_MS);
    expect(POLICY_BUDGET_DEFAULT_MS).toBe(500);
    expect(Object.isFrozen(ref)).toBe(true);
    expect(Object.isFrozen(ref.defaultReasonCodes)).toBe(true);
    expectTypeOf(ref).toEqualTypeOf<ChainPolicyPoint<{ organizationId: string }, z.infer<typeof verdict>>>();
  });

  it('builds a commutative ref that keeps its combine and decision schema', () => {
    const ref = definePolicyPoint({ ...commutativeSpec, budgetMs: 5000 });
    expect(ref.combiner).toBe('commutative');
    expect(ref.decision).toBe(decision);
    expect(ref.budgetMs).toBe(5000);
    expectTypeOf(ref).toMatchTypeOf<
      CommutativePolicyPoint<{ organizationId: string }, z.infer<typeof verdict>, z.infer<typeof decision>>
    >();
  });

  it('refuses a malformed id, naming the grammar', () => {
    for (const id of ['widgets', 'Widgets.screening', 'widgets.Screening', 'widgets.screen-ing', 'widgets.a.b', '']) {
      expect(() => definePolicyPoint({ ...chainSpec, id }), id).toThrow(/policy point id/);
    }
  });

  it('refuses a budget outside 1..10000 ms and a fractional one', () => {
    for (const budgetMs of [0, -1, 10_001, 1.5]) {
      expect(() => definePolicyPoint({ ...chainSpec, budgetMs }), String(budgetMs)).toThrow(/budget/);
    }
    expect(definePolicyPoint({ ...chainSpec, budgetMs: 1 }).budgetMs).toBe(1);
    expect(definePolicyPoint({ ...chainSpec, budgetMs: 10_000 }).budgetMs).toBe(10_000);
  });

  it('refuses a verdict schema that is not an object (research R-5)', () => {
    expect(() => definePolicyPoint({ ...chainSpec, verdict: z.string() as never })).toThrow(/verdict schema/);
  });

  it('refuses duplicate or malformed default reason codes', () => {
    expect(() => definePolicyPoint({ ...chainSpec, defaultReasonCodes: ['a_code', 'a_code'] })).toThrow(/twice/);
    expect(() => definePolicyPoint({ ...chainSpec, defaultReasonCodes: ['Bad-Code'] })).toThrow(/reason code/);
  });

  it('refuses a commutative point without a combine function', () => {
    const { combine: _drop, ...rest } = commutativeSpec;
    expect(() => definePolicyPoint(rest as never)).toThrow(/combine/);
  });
});

describe('toPolicyPointDeclaration (188 T003, data-model.md §1.1)', () => {
  it('derives the manifest entry, with onFailure from the presence of a substitute', () => {
    const refuse = definePolicyPoint(chainSpec);
    expect(toPolicyPointDeclaration(refuse)).toEqual({
      id: 'widgets.screening',
      combiner: 'chain',
      budgetMs: 500,
      onFailure: 'refuse',
      defaultReasonCodes: ['mode_auto', 'mode_manual'],
    });
    const substitute = definePolicyPoint({
      ...commutativeSpec,
      defaultReasonCodes: ['mode_auto', 'participant_failed'],
      onParticipantFailure: () => ({ verdict: 'hold' as const, reasonCode: 'participant_failed' }),
    });
    const declaration = toPolicyPointDeclaration(substitute);
    expect(declaration.onFailure).toBe('substitute');
    expect(PolicyPointDeclarationSchema.parse(declaration)).toEqual(declaration);
  });
});

describe('the declaration schemas and grammars (188 T003)', () => {
  it('holds the three grammars of contracts/policy-points-api.md §1', () => {
    expect(POLICY_POINT_ID_RE.test('organizations.registrationConflict')).toBe(true);
    expect(POLICY_PARTICIPANT_ID_RE.test('registry-confirmed')).toBe(true);
    expect(POLICY_PARTICIPANT_ID_RE.test('Registry')).toBe(false);
    expect(POLICY_REASON_CODE_RE.test('registry_confirmed')).toBe(true);
    expect(POLICY_REASON_CODE_RE.test('1code')).toBe(false);
  });

  it('parses a contribution and refuses a short reason, duplicate codes and unknown keys', () => {
    const contribution = {
      point: 'organizations.moderation',
      id: 'registry-confirmed',
      reasonCodes: ['registry_confirmed', 'registry_not_confirmed'],
      reason: 'Holds a new business whose tax ID the registry did not confirm.',
    };
    expect(PolicyContributionDeclarationSchema.parse(contribution)).toEqual(contribution);
    expect(PolicyContributionDeclarationSchema.safeParse({ ...contribution, reason: 'too short' }).success).toBe(false);
    expect(
      PolicyContributionDeclarationSchema.safeParse({ ...contribution, reasonCodes: ['a_code', 'a_code'] }).success,
    ).toBe(false);
    expect(PolicyContributionDeclarationSchema.safeParse({ ...contribution, override: true }).success).toBe(false);
    expect(PolicyContributionDeclarationSchema.safeParse({ ...contribution, id: 'Bad Id' }).success).toBe(false);
  });
});

describe('policyReasonLabelKey (188 T003, FR-041)', () => {
  it('is `<pointId>.reason.<code>`', () => {
    expect(policyReasonLabelKey('organizations.moderation', 'mode_manual')).toBe(
      'organizations.moderation.reason.mode_manual',
    );
  });
});
