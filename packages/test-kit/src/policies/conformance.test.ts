import { AssertionError } from 'node:assert';
import { definePolicyPoint, type PolicyContributionDeclaration } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { evaluatePolicyPointForTest, expectPolicyParticipantConformance, type TestParticipant } from './index.js';

/**
 * `specs/188-policy-points/` T022 (FR-018, US6): a contributor tests its
 * participant against the owner's real ref, so a core upgrade that changes
 * the combiner or the schemas turns the contributor's suite red.
 */

const input = z.object({ outcome: z.enum(['validated', 'failed']) });
type Input = z.infer<typeof input>;
const verdict = z.object({ verdict: z.enum(['approve', 'hold']), reasonCode: z.string() });
type Verdict = z.infer<typeof verdict>;
type Decision = { readonly verdict: 'approve' | 'hold'; readonly reasons: readonly string[] };

const holdWins = (outcomes: readonly { verdict: Verdict }[]): Decision => {
  const hold = outcomes.filter((o) => o.verdict.verdict === 'hold');
  const winners = hold.length > 0 ? hold : outcomes;
  return { verdict: hold.length > 0 ? 'hold' : 'approve', reasons: winners.map((o) => o.verdict.reasonCode) };
};

const moderation = (combine = holdWins) =>
  definePolicyPoint({
    id: 'owner.moderation',
    combiner: 'commutative',
    input,
    verdict,
    decision: z.object({ verdict: z.enum(['approve', 'hold']), reasons: z.array(z.string()) }),
    combine,
    defaultReasonCodes: ['mode_auto', 'mode_manual'],
    budgetMs: 50,
  });
const MODERATION = moderation();

const declaration = (extra: Partial<PolicyContributionDeclaration> = {}): PolicyContributionDeclaration => ({
  point: 'owner.moderation',
  id: 'registry-confirmed',
  reasonCodes: ['registry_confirmed', 'registry_not_confirmed'],
  reason: 'Holds a business whose tax ID the registry did not confirm.',
  ...extra,
});

const registryRule: TestParticipant<Input, Verdict> = {
  moduleId: 'acme_rules',
  declaration: declaration(),
  decide: ((i: Input) =>
    i.outcome === 'validated'
      ? { verdict: 'approve', reasonCode: 'registry_confirmed' }
      : { verdict: 'hold', reasonCode: 'registry_not_confirmed' }) as never,
};

const CASES = [
  { name: 'validated', input: { outcome: 'validated' as const }, defaultVerdicts: [{ verdict: 'approve' as const, reasonCode: 'mode_auto' }] },
  { name: 'failed', input: { outcome: 'failed' as const }, defaultVerdicts: [{ verdict: 'approve' as const, reasonCode: 'mode_auto' }] },
];

describe('expectPolicyParticipantConformance (188 T022, FR-018)', () => {
  it('returns the decisions with and without the participant', async () => {
    const results = await expectPolicyParticipantConformance(MODERATION, registryRule, CASES);
    expect(results).toEqual([
      { name: 'validated', without: { verdict: 'approve', reasons: ['mode_auto'] }, with: { verdict: 'approve', reasons: ['registry_confirmed', 'mode_auto'] } },
      { name: 'failed', without: { verdict: 'approve', reasons: ['mode_auto'] }, with: { verdict: 'hold', reasons: ['registry_not_confirmed'] } },
    ]);
  });

  it('fails on an invalid decision', async () => {
    const strict = definePolicyPoint({ ...MODERATION, decision: z.object({ verdict: z.literal('approve'), reasons: z.array(z.string()) }) });
    await expect(expectPolicyParticipantConformance(strict, registryRule, CASES)).rejects.toThrow(/decision-invalid/);
  });

  it('fails on a budget overrun, a write attempt and an undeclared reason code', async () => {
    const slow = { ...registryRule, decide: (() => new Promise((r) => setTimeout(() => r({ verdict: 'hold', reasonCode: 'registry_confirmed' }), 120))) as never };
    await expect(expectPolicyParticipantConformance(MODERATION, slow, CASES)).rejects.toThrow(/timeout/);

    const { EventBus } = await import('@endora-commerce/platform/events');
    const bus = new EventBus();
    const writes = { ...registryRule, decide: (() => (bus.emit('x.happened', { eventId: 'e', occurredAt: 'now' }), { verdict: 'hold', reasonCode: 'registry_confirmed' })) as never };
    await expect(expectPolicyParticipantConformance(MODERATION, writes, CASES)).rejects.toThrow(/write-attempt/);

    const undeclared = { ...registryRule, decide: (() => ({ verdict: 'hold', reasonCode: 'nobody_declared' })) as never };
    await expect(expectPolicyParticipantConformance(MODERATION, undeclared, CASES)).rejects.toThrow(/invalid-verdict/);
  });

  it('fails on an undeclared override, caught by the differential previous', async () => {
    const chain = definePolicyPoint({ id: 'owner.conflict', combiner: 'chain', input, verdict, defaultReasonCodes: ['mode_auto', 'mode_manual'] });
    const ignoresPrevious: TestParticipant<Input, Verdict> = {
      moduleId: 'acme_rules',
      declaration: declaration({ point: 'owner.conflict', id: 'always-hold' }),
      decide: (() => ({ verdict: 'hold', reasonCode: 'registry_not_confirmed' })) as never,
    };
    const cases = [
      {
        name: 'any',
        input: { outcome: 'validated' as const },
        defaultVerdicts: [
          { verdict: 'approve' as const, reasonCode: 'mode_auto' },
          { verdict: 'hold' as const, reasonCode: 'mode_manual' },
        ],
      },
    ];
    await expect(expectPolicyParticipantConformance(chain, ignoresPrevious, cases)).rejects.toThrow(/policy-override/);
    const declared = { ...ignoresPrevious, declaration: declaration({ point: 'owner.conflict', id: 'always-hold', overrides: true }) };
    await expect(expectPolicyParticipantConformance(chain, declared, cases)).resolves.toHaveLength(1);
  });

  it('fails on a missing en or pl label when bundles are given, naming the key', async () => {
    const en = { 'owner.moderation.reason.registry_confirmed': 'Confirmed', 'owner.moderation.reason.registry_not_confirmed': 'Not confirmed' };
    await expect(expectPolicyParticipantConformance(MODERATION, registryRule, CASES, { bundles: { en, pl: en } })).resolves.toHaveLength(2);
    const pl = { 'owner.moderation.reason.registry_confirmed': 'Potwierdzony' };
    const failure = await expectPolicyParticipantConformance(MODERATION, registryRule, CASES, { bundles: { en, pl } }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AssertionError);
    expect((failure as Error).message).toMatch(/pl.*owner\.moderation\.reason\.registry_not_confirmed/);
  });

  it('turns red when the owner’s combine changes (the fixture ref’s upgrade)', async () => {
    const before = await expectPolicyParticipantConformance(MODERATION, registryRule, CASES);
    const approveWins = moderation((outcomes) => ({
      verdict: outcomes.some((o) => o.verdict.verdict === 'approve') ? 'approve' : 'hold',
      reasons: outcomes.map((o) => o.verdict.reasonCode),
    }));
    const after = await expectPolicyParticipantConformance(approveWins, registryRule, CASES);
    // The contributor's own assertion on the returned decisions is what goes red.
    expect(after).not.toEqual(before);
    expect(after.find((c) => c.name === 'failed')?.with.verdict).toBe('approve');
  });
});

describe('evaluatePolicyPointForTest (188 T022)', () => {
  it('evaluates the owner’s real ref with a supplied default and no composition', async () => {
    const result = await evaluatePolicyPointForTest(
      MODERATION,
      { default: () => ({ verdict: 'hold' as const, reasonCode: 'mode_manual' }), participants: [registryRule] },
      { outcome: 'validated' },
    );
    expect(result.decision).toEqual({ verdict: 'hold', reasons: ['mode_manual'] });
    expect(result.trace.map((entry) => entry.moduleId)).toEqual(['acme_rules', 'owner']);
  });
});
