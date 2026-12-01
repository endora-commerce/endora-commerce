import { AssertionError } from 'node:assert';
import { definePolicyPoint, type PolicyOutcome } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { expectCommutativeCombine } from './index.js';

/**
 * `specs/188-policy-points/` T023 (FR-008, FR-018, research R-6): an owner
 * proves its `combine` order-independent over sample outcome sets — every
 * permutation up to six outcomes, 50 seeded shuffles above that.
 */

const verdict = z.object({ value: z.number() });
type Value = z.infer<typeof verdict>;
const point = (combine: (outcomes: readonly PolicyOutcome<Value>[]) => number) =>
  definePolicyPoint({ id: 'owner.vote', combiner: 'commutative', input: z.object({}), verdict, decision: z.number(), combine, defaultReasonCodes: [] });

const outcome = (moduleId: string, value: number): PolicyOutcome<Value> => ({ moduleId, participantId: 'p', verdict: { value }, substituted: false });
const sample = (size: number) => Array.from({ length: size }, (_, i) => outcome(`m${i}`, i + 1));

describe('expectCommutativeCombine (188 T023)', () => {
  it('passes a commutative combine over every permutation of six and over shuffles of twelve', () => {
    let calls = 0;
    const sum = point((outcomes) => (calls += 1, outcomes.reduce((total, o) => total + o.verdict.value, 0)));
    expectCommutativeCombine(sum, [sample(6)]);
    expect(calls).toBe(720);
    calls = 0;
    expectCommutativeCombine(sum, [sample(12)]);
    expect(calls).toBe(51);
  });

  it('detects a non-commutative combine, naming the sample', () => {
    const first = point((outcomes) => outcomes[0]!.verdict.value);
    expect(() => expectCommutativeCombine(first, [sample(1), sample(3)])).toThrow(AssertionError);
    expect(() => expectCommutativeCombine(first, [sample(1), sample(3)])).toThrow(/sample 1/);
    expect(() => expectCommutativeCombine(first, [sample(9)])).toThrow(/not order-independent/);
  });
});
