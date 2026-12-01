// `@endora-commerce/test-kit/policies` — `specs/188-policy-points/` US6 (FR-018,
// `contracts/policy-points-api.md` §5).
//
// A contributor tests its participant against the owner's **real** ref — its
// schemas, its combiner, its budget and its failure treatment — so a core
// upgrade that changes any of them turns the contributor's suite red instead
// of surprising a production deployment. An owner proves its `combine`
// order-independent. Every evaluation here runs the platform's own evaluator,
// through a sealed `PolicyRegistry`, never a copy of its rules.

import { AssertionError } from 'node:assert';
import { isDeepStrictEqual } from 'node:util';
import {
  policyReasonLabelKey,
  toPolicyPointDeclaration,
  type AnyPolicyPointRef,
  type CommutativePolicyPoint,
  type ModuleOrigin,
  type PolicyContributionDeclaration,
  type PolicyOutcome,
  type PolicyPointRef,
} from '@endora-commerce/contracts';
import { PolicyRegistry } from '@endora-commerce/platform/composition';
import type { PolicyEvaluation, PolicyParticipantEntry, PolicyPointOptions, PolicyTraceEntry } from '@endora-commerce/platform/kernel';
import { PolicyEvaluationError } from '@endora-commerce/platform/kernel';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';

/** One participant under test: its manifest entry itself, and its decision. */
export interface TestParticipant<I, V> {
  readonly moduleId: string;
  /** The `policyContributions` entry, as the manifest writes it. */
  readonly declaration: PolicyContributionDeclaration;
  /** `(input, ctx)` for a commutative point, `(input, previous, ctx)` for a chain one. */
  readonly decide: PolicyParticipantEntry['decide'];
  /** Defaults to `deployment`. A `package` participant is granted the point, as a deployment would. */
  readonly origin?: ModuleOrigin | undefined;
  /** Phantom carrier for the input and verdict types; never set. */
  readonly __types?: { readonly input: I; readonly verdict: V };
}

export interface EvaluatePolicyPointSetup<I, V, D> {
  readonly default: (input: I) => V | Promise<V>;
  readonly participants?: readonly TestParticipant<I, V>[] | undefined;
  readonly isPresent?: ((moduleId: string) => boolean) | undefined;
  readonly validate?: ((decision: D, input: I) => string | undefined) | undefined;
  /** The tie-break for two same-tier participants of a chain point. */
  readonly policyOrder?: readonly string[] | undefined;
  /** Each module's transitive dependencies, for a chain point's order. */
  readonly moduleDependencies?: Readonly<Record<string, readonly string[]>> | undefined;
}

const ownerOf = (ref: AnyPolicyPointRef): string => ref.id.slice(0, ref.id.indexOf('.'));

export interface SealedPolicyRegistryInput {
  readonly points?: readonly { readonly moduleId: string; readonly ref: AnyPolicyPointRef; readonly options: PolicyPointOptions<never, never, never> }[];
  readonly participants?: readonly {
    readonly moduleId: string;
    readonly declaration: PolicyContributionDeclaration;
    readonly decide: PolicyParticipantEntry['decide'];
    readonly origin?: ModuleOrigin | undefined;
  }[];
  readonly moduleDependencies?: Readonly<Record<string, readonly string[]>>;
  readonly policyOrder?: Readonly<Record<string, readonly string[]>>;
  readonly isPresent?: ((moduleId: string) => boolean) | undefined;
}

/**
 * A sealed registry for a module's unit test, like `sealedCommandHookRegistry`:
 * each point bound by its owner, each participant registered and declared, a
 * `package` participant granted the point it names.
 */
export function sealedPolicyRegistry(input: SealedPolicyRegistryInput): PolicyRegistry {
  const registry = new PolicyRegistry({
    ...(input.isPresent === undefined ? {} : { isPresent: input.isPresent }),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  for (const point of input.points ?? []) {
    registry.definePoint(point.moduleId, point.ref, point.options as PolicyPointOptions<unknown, unknown, unknown>);
  }
  const refs = new Map((input.points ?? []).map((point) => [point.ref.id, point.ref]));
  const origins: Record<string, ModuleOrigin> = {};
  for (const point of input.points ?? []) origins[point.moduleId] = 'core';
  const grants: Record<string, { moduleId: string; packageName: string; reason: string }[]> = {};
  const names: Record<string, string> = {};
  for (const participant of input.participants ?? []) {
    const ref = refs.get(participant.declaration.point);
    if (ref === undefined) {
      throw new Error(`[test-kit/policies] participant '${participant.moduleId}#${participant.declaration.id}' names point '${participant.declaration.point}', which no supplied point declares.`);
    }
    registry.registerParticipants(participant.moduleId, [{ id: participant.declaration.id, point: ref, decide: participant.decide } as PolicyParticipantEntry]);
    origins[participant.moduleId] = participant.origin ?? 'deployment';
    if (participant.origin === 'package') {
      names[participant.moduleId] = `test:${participant.moduleId}`;
      const list = (grants[participant.declaration.point] ??= []);
      if (!list.some((grant) => grant.moduleId === participant.moduleId)) {
        list.push({ moduleId: participant.moduleId, packageName: names[participant.moduleId]!, reason: 'Granted by the test kit for a conformance test.' });
      }
    }
  }
  registry.seal(
    {
      policyPoints: (input.points ?? []).map((point) => ({ moduleId: point.moduleId, ...toPolicyPointDeclaration(point.ref) })),
      policyContributions: (input.participants ?? []).map((participant) => ({ moduleId: participant.moduleId, ...participant.declaration })),
      moduleDependencies: input.moduleDependencies ?? {},
      ...(input.policyOrder === undefined ? {} : { policyOrder: input.policyOrder }),
      policyParticipantGrants: grants,
    },
    { origins, installedPackageNames: names },
  );
  return registry;
}

/** Evaluate a point with no composition: the owner's real ref, a supplied default, and participants. */
export async function evaluatePolicyPointForTest<I, V, D>(
  ref: PolicyPointRef<I, V, D>,
  setup: EvaluatePolicyPointSetup<NoInfer<I>, NoInfer<V>, NoInfer<D>>,
  input: NoInfer<I>,
): Promise<PolicyEvaluation<D>> {
  const owner = ownerOf(ref);
  const registry = new PolicyRegistry({
    ...(setup.isPresent === undefined ? {} : { isPresent: setup.isPresent }),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const evaluator = registry.definePoint<I, V, D>(owner, ref, {
    default: (i) => setup.default(i as I),
    ...(setup.validate === undefined ? {} : { validate: (d, i) => setup.validate!(d, i as I) }),
  });
  const origins: Record<string, ModuleOrigin> = { [owner]: 'core' };
  const names: Record<string, string> = {};
  const grants: Record<string, { moduleId: string; packageName: string; reason: string }[]> = {};
  for (const participant of setup.participants ?? []) {
    registry.registerParticipants(participant.moduleId, [
      { id: participant.declaration.id, point: ref, decide: participant.decide } as PolicyParticipantEntry,
    ]);
    origins[participant.moduleId] = participant.origin ?? 'deployment';
    if (participant.origin === 'package') {
      names[participant.moduleId] = `test:${participant.moduleId}`;
      (grants[ref.id] ??= []).push({ moduleId: participant.moduleId, packageName: names[participant.moduleId]!, reason: 'Granted by the test kit for a conformance test.' });
    }
  }
  registry.seal(
    {
      policyPoints: [{ moduleId: owner, ...toPolicyPointDeclaration(ref) }],
      policyContributions: (setup.participants ?? []).map((participant) => ({ moduleId: participant.moduleId, ...participant.declaration })),
      moduleDependencies: setup.moduleDependencies ?? {},
      ...(setup.policyOrder === undefined ? {} : { policyOrder: { [ref.id]: setup.policyOrder } }),
      policyParticipantGrants: grants,
    },
    { origins, installedPackageNames: names },
  );
  const run = (): Promise<PolicyEvaluation<D>> => evaluator.evaluate(input);
  return getTenantContext() === undefined ? withSystemScope('test-kit: evaluate a policy point', run) : run();
}

export interface ConformanceCase<I, V> {
  readonly name: string;
  readonly input: I;
  /** The default's verdicts to evaluate against. For a chain point, two or more give the differential `previous`. */
  readonly defaultVerdicts: readonly V[];
  /** Chain only: the `previous` verdicts to vary over; defaults to `defaultVerdicts`. */
  readonly previous?: readonly V[];
}

const participantFailure = (trace: readonly PolicyTraceEntry[], participant: TestParticipant<unknown, unknown>): PolicyTraceEntry | undefined =>
  trace.find((entry) => entry.moduleId === participant.moduleId && entry.participantId === participant.declaration.id && entry.outcome === 'failed');

/**
 * Runs every case with and without `participant`, against each default
 * verdict, and fails on: an invalid decision, a budget overrun, a write
 * attempt, an undeclared reason code, an undeclared override (a chain
 * decision unchanged under two different `previous`), and — given `bundles`
 * — a missing en or pl label for a declared reason code. Returns both
 * decisions per case, for the first default verdict, for the author's own
 * assertions.
 */
export async function expectPolicyParticipantConformance<I, V, D>(
  ref: PolicyPointRef<I, V, D>,
  participant: TestParticipant<NoInfer<I>, NoInfer<V>>,
  cases: readonly ConformanceCase<NoInfer<I>, NoInfer<V>>[],
  options: { readonly bundles?: { readonly en: Readonly<Record<string, string>>; readonly pl: Readonly<Record<string, string>> } } = {},
): Promise<ReadonlyArray<{ readonly name: string; readonly without: D; readonly with: D }>> {
  const label = `${participant.moduleId}#${participant.declaration.id} on '${ref.id}'`;
  if (participant.declaration.point !== ref.id) {
    throw new AssertionError({ message: `[test-kit/policies] ${label}: the declaration names point '${participant.declaration.point}'.` });
  }
  if (options.bundles !== undefined) {
    for (const language of ['en', 'pl'] as const) {
      for (const code of participant.declaration.reasonCodes) {
        const key = policyReasonLabelKey(ref.id, code);
        if (typeof options.bundles[language][key] !== 'string') {
          throw new AssertionError({ message: `[test-kit/policies] ${label}: the ${language} bundle has no label for '${key}'.` });
        }
      }
    }
  }

  const evaluate = async (testCase: ConformanceCase<I, V>, defaultVerdict: V, withParticipant: boolean): Promise<PolicyEvaluation<D>> => {
    try {
      const result = await evaluatePolicyPointForTest(ref, { default: () => defaultVerdict, participants: withParticipant ? [participant] : [] }, testCase.input);
      const failed = withParticipant ? participantFailure(result.trace, participant as TestParticipant<unknown, unknown>) : undefined;
      if (failed !== undefined) {
        throw new AssertionError({ message: `[test-kit/policies] ${label}, case '${testCase.name}': the participant failed (${failed.failure}); the point substituted its verdict.` });
      }
      return result;
    } catch (error) {
      if (error instanceof PolicyEvaluationError) {
        const failed = participantFailure(error.trace, participant as TestParticipant<unknown, unknown>);
        throw new AssertionError({
          message:
            `[test-kit/policies] ${label}, case '${testCase.name}'${withParticipant ? '' : ' (without the participant)'}: ` +
            (failed !== undefined ? `the participant failed (${failed.failure}).` : `the evaluation was refused (${error.cause}).`),
        });
      }
      throw error;
    }
  };

  const results: { name: string; without: D; with: D }[] = [];
  for (const testCase of cases) {
    if (testCase.defaultVerdicts.length === 0) {
      throw new AssertionError({ message: `[test-kit/policies] case '${testCase.name}' supplies no default verdict.` });
    }
    let first: { without: D; with: D } | undefined;
    const withDecisions: D[] = [];
    for (const defaultVerdict of testCase.previous ?? testCase.defaultVerdicts) {
      const without = (await evaluate(testCase, defaultVerdict, false)).decision;
      const withIt = (await evaluate(testCase, defaultVerdict, true)).decision;
      withDecisions.push(withIt);
      first ??= { without, with: withIt };
    }
    // The differential `previous` (research R-5): a chain participant whose
    // verdict does not move when `previous` moves replaces rather than refines.
    const previousValues = testCase.previous ?? testCase.defaultVerdicts;
    const varied = previousValues.some((value) => !isDeepStrictEqual(value, previousValues[0]));
    if (ref.combiner === 'chain' && participant.declaration.overrides !== true && varied && withDecisions.every((d) => isDeepStrictEqual(d, withDecisions[0]))) {
      throw new AssertionError({
        message:
          `[test-kit/policies] ${label}, case '${testCase.name}': policy-override — the decision is the same whatever the previous ` +
          'verdict, so the participant replaces rather than refines it. Declare `overrides: true` in its manifest entry, or read `previous`.',
      });
    }
    results.push({ name: testCase.name, ...first! });
  }
  return results;
}

function* permutations<T>(items: readonly T[]): Generator<T[]> {
  if (items.length <= 1) {
    yield [...items];
    return;
  }
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) yield [items[i]!, ...tail];
  }
}

/** mulberry32: a seeded generator, so a failing shuffle reproduces. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EXHAUSTIVE_UP_TO = 6;
const SHUFFLES = 50;

/** Owners: every permutation (six outcomes or fewer) or 50 seeded shuffles give one decision. */
export function expectCommutativeCombine<I, V, D>(
  ref: CommutativePolicyPoint<I, V, D>,
  samples: readonly (readonly PolicyOutcome<V>[])[],
): void {
  samples.forEach((sample, index) => {
    const orders: (readonly PolicyOutcome<V>[])[] = [];
    if (sample.length <= EXHAUSTIVE_UP_TO) {
      for (const order of permutations(sample)) orders.push(order);
    } else {
      orders.push([...sample]);
      const random = seeded(index + 1);
      for (let n = 0; n < SHUFFLES; n += 1) {
        const shuffled = [...sample];
        for (let i = shuffled.length - 1; i > 0; i -= 1) {
          const j = Math.floor(random() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
        }
        orders.push(shuffled);
      }
    }
    const baseline = ref.combine(orders[0]!);
    for (const order of orders.slice(1)) {
      const decision = ref.combine(order);
      if (!isDeepStrictEqual(decision, baseline)) {
        const describe = (o: readonly PolicyOutcome<V>[]): string => o.map((x) => `${x.moduleId}#${x.participantId}`).join(', ');
        throw new AssertionError({
          message:
            `[test-kit/policies] '${ref.id}' combine is not order-independent on sample ${index}: ` +
            `[${describe(orders[0]!)}] and [${describe(order)}] give different decisions.`,
        });
      }
    }
  });
}

