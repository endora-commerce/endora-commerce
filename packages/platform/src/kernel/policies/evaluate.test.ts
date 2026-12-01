import {
  definePolicyPoint,
  toPolicyPointDeclaration,
  type AnyPolicyPointRef,
  type ModuleOrigin,
  type PolicyOutcome,
} from '@endora-commerce/contracts';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { withOrgScope, withSystemScope } from '../../tenancy/escape-hatch.js';
import { MissingTenantContextError, runWithoutTenantContext } from '../../tenancy/tenant-context.js';
import type { PlatformLogger } from '../logging.js';
import { PolicyEvaluationError } from './errors.js';
import { PolicyRegistry } from './registry.js';
import type { PolicyEvaluator, PolicyPointOptions } from './types.js';

/**
 * `specs/188-policy-points/` T011 (FR-005, FR-008 – FR-011, FR-014, FR-050;
 * `contracts/policy-points-api.md` §4): the run-time semantics of one
 * evaluation.
 */

const REASON = 'A fixture participant whose decision the test reads back.';
const input = z.object({ n: z.number(), nested: z.object({ tag: z.string() }) });
type Input = z.infer<typeof input>;
const value = z.object({ value: z.number(), reasonCode: z.string().optional() });
type Value = z.infer<typeof value>;
const INPUT: Input = { n: 1, nested: { tag: 't' } };

const chainRef = (extra: object = {}) =>
  definePolicyPoint({ id: 'owner.screening', combiner: 'chain', input, verdict: value, defaultReasonCodes: ['base'], ...extra });

const sum = (outcomes: readonly PolicyOutcome<Value>[]): number => outcomes.reduce((total, o) => total + o.verdict.value, 0);
const voteRef = (extra: object = {}) =>
  definePolicyPoint({
    id: 'owner.vote',
    combiner: 'commutative',
    input,
    verdict: value,
    decision: z.number().nonnegative(),
    combine: sum,
    defaultReasonCodes: ['base', 'failed'],
    ...extra,
  });

interface Participant {
  readonly moduleId: string;
  readonly id: string;
  readonly decide: (...args: never[]) => unknown;
  readonly reasonCodes?: readonly string[];
  readonly origin?: ModuleOrigin;
}

const logger = (): PlatformLogger & { warns: unknown[][] } => {
  const warns: unknown[][] = [];
  return { info: () => undefined, error: () => undefined, warn: (...args: unknown[]) => void warns.push(args), warns };
};

function build<I, V, D>(
  ref: AnyPolicyPointRef,
  options: PolicyPointOptions<I, V, D>,
  participants: readonly Participant[],
  extra: { deps?: Record<string, readonly string[]>; log?: PlatformLogger; isPresent?: (id: string) => boolean; grants?: string[] } = {},
): PolicyEvaluator<I, D> {
  const registry = new PolicyRegistry({ isPresent: extra.isPresent ?? (() => true), log: extra.log ?? logger() });
  const evaluator = registry.definePoint('owner', ref, options as never) as unknown as PolicyEvaluator<I, D>;
  for (const participant of participants) {
    registry.registerParticipants(participant.moduleId, [{ id: participant.id, point: ref, decide: participant.decide } as never]);
  }
  const origins: Record<string, ModuleOrigin> = { owner: 'core' };
  for (const participant of participants) origins[participant.moduleId] = participant.origin ?? 'deployment';
  registry.seal(
    {
      policyPoints: [{ moduleId: 'owner', ...toPolicyPointDeclaration(ref) }],
      policyContributions: participants.map((participant) => ({
        moduleId: participant.moduleId,
        point: ref.id,
        id: participant.id,
        reasonCodes: [...(participant.reasonCodes ?? [])],
        reason: REASON,
      })),
      moduleDependencies: extra.deps ?? {},
      policyParticipantGrants: Object.fromEntries(
        (extra.grants ?? []).map((moduleId) => [ref.id, [{ moduleId, packageName: `@pkg/${moduleId}`, reason: REASON }]]),
      ),
    },
    {
      origins,
      installedPackageNames: Object.fromEntries((extra.grants ?? []).map((moduleId) => [moduleId, `@pkg/${moduleId}`])),
    },
  );
  return evaluator;
}

const inScope = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('policy evaluate test', fn);

describe('evaluate — input and chain (188 T011, FR-005, FR-006)', () => {
  it('hands every participant the parsed, deep-frozen input', async () => {
    const seen: unknown[] = [];
    const evaluator = build(chainRef(), { default: (i) => (seen.push(i), { value: 0 }) }, [
      { moduleId: 'acme', id: 'look', decide: ((i: Input, p: Value) => (seen.push(i), { value: p.value })) as never },
    ]);
    await inScope(() => evaluator.evaluate({ ...INPUT, extra: 'stripped' } as Input));
    for (const received of seen) {
      expect(received).toEqual(INPUT);
      expect(Object.isFrozen(received)).toBe(true);
      expect(Object.isFrozen((received as Input).nested)).toBe(true);
    }
  });

  it('freezes a copy of the input, never the caller’s own objects that zod passes through by reference', async () => {
    const loose = definePolicyPoint({ id: 'owner.loose', combiner: 'chain', input: z.object({ bag: z.unknown() }), verdict: value, defaultReasonCodes: [] });
    const bag = { live: 1 };
    let received: { bag: unknown } | undefined;
    const evaluator = build(loose, { default: (i: { bag: unknown }) => ((received = i), { value: 0 }) }, []);
    await inScope(() => evaluator.evaluate({ bag }));
    expect(Object.isFrozen(bag)).toBe(false);
    expect(Object.isFrozen(received!.bag)).toBe(true);
    expect(received!.bag).toEqual(bag);
  });

  it('runs the default first, then each participant with the previous verdict; the decision is the last verdict', async () => {
    const evaluator = build(chainRef(), { default: () => ({ value: 1, reasonCode: 'base' }) }, [
      { moduleId: 'b_mod', id: 'double', decide: ((_: Input, p: Value) => ({ value: p.value * 2 })) as never },
      { moduleId: 'a_mod', id: 'add-one', decide: ((_: Input, p: Value) => ({ value: p.value + 1 })) as never },
    ], { deps: { b_mod: ['a_mod'] } });
    const result = await inScope(() => evaluator.evaluate(INPUT));
    expect(result.decision).toEqual({ value: 4 });
    expect(result.trace.map((entry) => `${entry.moduleId}#${entry.participantId}`)).toEqual([
      'owner#default',
      'a_mod#add-one',
      'b_mod#double',
    ]);
  });
});

describe('evaluate — commutative (188 T011, FR-008, research R-25)', () => {
  it('gives the same decision whatever the registration order, a granted package among the participants', async () => {
    const participants: Participant[] = [
      { moduleId: 'zz_deploy', id: 'two', decide: (() => ({ value: 2 })) as never },
      { moduleId: 'pkg_mod', id: 'three', decide: (() => ({ value: 3 })) as never, origin: 'package' },
      { moduleId: 'aa_core', id: 'four', decide: (() => ({ value: 4 })) as never, origin: 'core' },
    ];
    const one = build(voteRef(), { default: () => ({ value: 1 }) }, participants, { grants: ['pkg_mod'] });
    const two = build(voteRef(), { default: () => ({ value: 1 }) }, [...participants].reverse(), { grants: ['pkg_mod'] });
    const [first, second] = await inScope(() => Promise.all([one.evaluate(INPUT), two.evaluate(INPUT)]));
    expect(first.decision).toBe(10);
    expect(second.decision).toBe(10);
    expect(first.trace).toEqual(second.trace.map((entry) => ({ ...entry, durationMs: expect.any(Number) })));
    expect(first.trace.map((entry) => [entry.moduleId, entry.origin])).toEqual([
      ['aa_core', 'core'],
      ['owner', 'core'],
      ['pkg_mod', 'package'],
      ['zz_deploy', 'deployment'],
    ]);
  });
});

describe('evaluate — participant failures (188 T011, FR-009, FR-010)', () => {
  const substitute = { onParticipantFailure: () => ({ value: 0, reasonCode: 'failed' }) };

  it('treats a throw, a timeout and an invalid verdict as failures, each with the substitute attributed to it', async () => {
    const log = logger();
    let lateResolved = false;
    const evaluator = build(voteRef({ ...substitute, budgetMs: 20 }), { default: () => ({ value: 1, reasonCode: 'base' }) }, [
      { moduleId: 'a_throw', id: 'boom', decide: (() => { throw new Error('boom'); }) as never },
      {
        moduleId: 'b_slow',
        id: 'late',
        decide: (() => new Promise((resolve) => setTimeout(() => ((lateResolved = true), resolve({ value: 100 })), 60))) as never,
      },
      { moduleId: 'c_shape', id: 'bad', decide: (() => ({ value: 'not a number' })) as never },
      { moduleId: 'd_code', id: 'undeclared', decide: (() => ({ value: 1, reasonCode: 'nobody_declared' })) as never },
      { moduleId: 'e_late', id: 'rejects', decide: (() => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 40))) as never },
    ], { log });
    const result = await inScope(() => evaluator.evaluate(INPUT));
    const failures = Object.fromEntries(result.trace.filter((e) => e.outcome === 'failed').map((e) => [e.moduleId, e.failure]));
    expect(failures).toEqual({ a_throw: 'threw', b_slow: 'timeout', c_shape: 'invalid-verdict', d_code: 'invalid-verdict', e_late: 'timeout' });
    for (const entry of result.trace.filter((e) => e.outcome === 'failed')) expect(entry.verdict).toEqual({ value: 0, reasonCode: 'failed' });
    expect(result.decision).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(lateResolved).toBe(true);
    // The late rejection is swallowed and logged once; the late result changed nothing.
    expect(log.warns.filter(([, msg]) => msg === 'kernel.policy-late-failure')).toHaveLength(1);
  });

  it('hands combine the substitute marked substituted', async () => {
    const combine = vi.fn(sum);
    const evaluator = build(voteRef({ ...substitute, combine }), { default: () => ({ value: 1 }) }, [
      { moduleId: 'acme', id: 'boom', decide: (() => { throw new Error('boom'); }) as never },
    ]);
    await inScope(() => evaluator.evaluate(INPUT));
    expect(combine.mock.calls[0]![0]).toEqual([
      { moduleId: 'acme', participantId: 'boom', verdict: { value: 0, reasonCode: 'failed' }, substituted: true },
      { moduleId: 'owner', participantId: 'default', verdict: { value: 1 }, substituted: false },
    ]);
  });

  it('fails closed without a substitute, and only after every participant has settled', async () => {
    let slowSettled = false;
    const evaluator = build(voteRef(), { default: () => ({ value: 1 }) }, [
      { moduleId: 'a_throw', id: 'boom', decide: (() => { throw new Error('boom'); }) as never },
      { moduleId: 'b_slow', id: 'slow', decide: (() => new Promise((r) => setTimeout(() => ((slowSettled = true), r({ value: 1 })), 30))) as never },
    ]);
    const error = await inScope(() => evaluator.evaluate(INPUT)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PolicyEvaluationError);
    expect(slowSettled).toBe(true);
    const failure = error as PolicyEvaluationError;
    expect(failure.cause).toBe('participant-failed');
    expect(failure.code).toBe('POLICY_EVALUATION_FAILED');
    expect(failure.statusCode).toBe(500);
    expect(failure.pointId).toBe('owner.vote');
    expect(failure.trace.find((entry) => entry.moduleId === 'a_throw')).toMatchObject({ outcome: 'failed', failure: 'threw' });
  });

  it('tells the client a generic sentence and keeps the detail for the server log', async () => {
    const errors: unknown[][] = [];
    const log = { info: () => undefined, warn: () => undefined, error: (...args: unknown[]) => void errors.push(args) };
    const evaluator = build(voteRef({ combine: () => { throw new Error('secret-internal'); } }), { default: () => ({ value: 1 }) }, [
      { moduleId: 'a_mod', id: 'one', decide: (() => ({ value: 1 })) as never },
    ], { log });
    const failure = (await inScope(() => evaluator.evaluate(INPUT)).catch((caught: unknown) => caught)) as PolicyEvaluationError;
    expect(failure).toBeInstanceOf(PolicyEvaluationError);
    expect(failure.message).toBe("Policy point 'owner.vote' could not be decided.");
    expect(failure.message).not.toMatch(/secret-internal|a_mod/);
    expect(failure.detail).toMatch(/combine threw: Error: secret-internal/);
    expect(errors).toEqual([[expect.objectContaining({ point: 'owner.vote', cause: 'decision-invalid', detail: failure.detail }), 'kernel.policy-not-decided']]);
  });
});

describe('evaluate — the decision (188 T011, FR-011, FR-014)', () => {
  it('refuses a decision its schema rejects, and one the owner’s validate refuses', async () => {
    const invalid = build(voteRef(), { default: () => ({ value: -5 }) }, []);
    await expect(inScope(() => invalid.evaluate(INPUT))).rejects.toMatchObject({ cause: 'decision-invalid' });
    const refused = build(voteRef(), { default: () => ({ value: 3 }), validate: (d: number) => (d > 2 ? 'too high' : undefined) }, []);
    await expect(inScope(() => refused.evaluate(INPUT))).rejects.toMatchObject({ cause: 'decision-refused' });
  });

  it('returns one trace entry per participant: decided, skipped as absent, or failed, with verdict and duration', async () => {
    const evaluator = build(chainRef(), { default: () => ({ value: 1 }) }, [
      { moduleId: 'acme_off', id: 'off', decide: ((_: Input, p: Value) => p) as never },
      { moduleId: 'acme_on', id: 'on', decide: ((_: Input, p: Value) => ({ value: p.value + 1 })) as never },
    ], { isPresent: (id) => id !== 'acme_off', deps: { acme_on: ['acme_off'] } });
    const { trace } = await inScope(() => evaluator.evaluate(INPUT));
    expect(trace).toEqual([
      { moduleId: 'owner', participantId: 'default', origin: 'core', outcome: 'decided', verdict: { value: 1 }, durationMs: expect.any(Number) },
      { moduleId: 'acme_off', participantId: 'off', origin: 'deployment', outcome: 'skipped-absent', durationMs: 0 },
      { moduleId: 'acme_on', participantId: 'on', origin: 'deployment', outcome: 'decided', verdict: { value: 2 }, durationMs: expect.any(Number), readPrevious: true },
    ]);
  });
});

describe('evaluate — context (188 T011, research R-10, FR-050)', () => {
  it('refuses to run without a tenant context', async () => {
    const evaluator = build(chainRef(), { default: () => ({ value: 1 }) }, []);
    await expect(runWithoutTenantContext(() => evaluator.evaluate(INPUT))).rejects.toBeInstanceOf(MissingTenantContextError);
  });

  it('runs a chain point inside a request-shaped context with a 300 ms budget', async () => {
    const evaluator = build(chainRef({ budgetMs: 300 }), { default: () => ({ value: 1 }) }, [
      { moduleId: 'acme', id: 'refine', decide: (async (_: Input, p: Value) => ({ value: p.value + 1 })) as never },
    ]);
    const result = await withOrgScope('00000000-0000-4000-8000-000000000001', 'request-shaped test', () => evaluator.evaluate(INPUT));
    expect(result.decision).toEqual({ value: 2 });
    for (const entry of result.trace) expect(entry.durationMs).toBeLessThan(300);
  });
});
