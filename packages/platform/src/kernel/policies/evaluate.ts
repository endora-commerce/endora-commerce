import type { AnyPolicyPointRef, ModuleOrigin, PolicyFailureKind, PolicyOutcome } from '@endora-commerce/contracts';
import { getTenantContext, MissingTenantContextError } from '../../tenancy/tenant-context.js';
import type { PlatformLogger } from '../logging.js';
import { PolicyEvaluationError } from './errors.js';
import { PolicyParticipantWriteError, runInPolicyParticipantFrame } from './frame.js';
import type { PolicyEvaluation, PolicyParticipantContext, PolicyTraceEntry } from './types.js';

/**
 * One evaluation of a sealed policy point (`specs/188-policy-points/`
 * `contracts/policy-points-api.md` §4, normative). Shared by the registry and
 * by `@endora-commerce/test-kit/policies`, so a contributor's test runs the
 * semantics production runs.
 */

/** A participant as the seal fixed it. */
export interface SealedPolicyParticipant {
  readonly moduleId: string;
  readonly participantId: string;
  readonly origin: ModuleOrigin;
  readonly granted: boolean;
  readonly isDefault: boolean;
  /** The codes a verdict of this participant may carry. */
  readonly reasonCodes: ReadonlySet<string>;
  readonly declaredOverride: boolean;
  /** `(input, ctx)` for the default and commutative participants; `(input, previous, ctx)` for chain contributors. */
  readonly decide: (...args: never[]) => unknown;
  readonly log: PlatformLogger;
}

export interface SealedPolicyPoint {
  readonly ref: AnyPolicyPointRef;
  readonly ownerModuleId: string;
  /** The default first, then contributed participants in sealed order (chain) or any order (commutative). */
  readonly participants: readonly SealedPolicyParticipant[];
  readonly validate?: ((decision: unknown, input: unknown) => string | undefined) | undefined;
}

export interface PolicyEvaluationDeps {
  readonly isPresent: (moduleId: string) => boolean;
  readonly log: PlatformLogger;
  /** Called once per decided chain contributor, with whether it read `previous`. */
  readonly observeChainRead?: ((participant: SealedPolicyParticipant, readPrevious: boolean) => void) | undefined;
}

type Run =
  | { readonly ok: true; readonly verdict: unknown; readonly durationMs: number; readonly readPrevious?: boolean }
  | { readonly ok: false; readonly kind: PolicyFailureKind; readonly durationMs: number };

const TIMED_OUT = Symbol('timed-out');

/**
 * The parsed input, as the participants receive it: a deep-frozen structured
 * clone. `zod` hands some values through by reference (`z.any`, `z.unknown`,
 * `z.custom`, `z.instanceof`), and freezing them in place would freeze the
 * caller's live objects. A value `structuredClone` cannot copy (a function, a
 * class instance with private state) is refused: a point's input is plain
 * data (`contracts/policy-points-api.md` §1).
 */
function frozenInput<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/**
 * The point was not decided. The detail (which participant, what `combine`
 * threw, the owner's refusal) is logged here, where it is known, and kept on
 * the error for the server; the client's envelope carries only a generic
 * sentence with the point id and the cause.
 */
function notDecided(
  pointId: string,
  cause: PolicyEvaluationError['cause'],
  trace: readonly PolicyTraceEntry[],
  detail: string,
  deps: PolicyEvaluationDeps,
): PolicyEvaluationError {
  deps.log.error({ point: pointId, cause, detail, trace }, 'kernel.policy-not-decided');
  return new PolicyEvaluationError(pointId, cause, trace, detail);
}

/** Wrap `previous` so the evaluator can tell whether a chain participant read it (research R-5). */
function tracked(previous: unknown): { readonly proxy: unknown; read(): boolean } {
  let read = false;
  if (previous === null || typeof previous !== 'object') return { proxy: previous, read: () => true };
  const proxy = new Proxy(previous as object, {
    get(target, key, receiver) {
      read = true;
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      read = true;
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      read = true;
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, key) {
      read = true;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  return { proxy, read: () => read };
}

/** A verdict is valid when it parses and its `reasonCode`, if any, is one the participant declared. */
function validVerdict(ref: AnyPolicyPointRef, codes: ReadonlySet<string>, raw: unknown): { ok: true; verdict: unknown } | { ok: false } {
  const parsed = ref.verdict.safeParse(raw);
  if (!parsed.success) return { ok: false };
  const code = (parsed.data as { reasonCode?: unknown }).reasonCode;
  if (code !== undefined && (typeof code !== 'string' || !codes.has(code))) return { ok: false };
  return { ok: true, verdict: deepFreeze(parsed.data) };
}

async function runParticipant(
  point: SealedPolicyPoint,
  participant: SealedPolicyParticipant,
  input: unknown,
  previous: { readonly present: boolean; readonly value: unknown },
  deps: PolicyEvaluationDeps,
): Promise<Run> {
  const { ref } = point;
  const controller = new AbortController();
  const ctx: PolicyParticipantContext = Object.freeze({
    module: Object.freeze({ id: participant.moduleId }),
    participantId: participant.participantId,
    pointId: ref.id,
    signal: controller.signal,
    log: participant.log,
  });
  const watched = previous.present ? tracked(previous.value) : undefined;
  const started = performance.now();
  const frame = runInPolicyParticipantFrame(
    { moduleId: participant.moduleId, participantId: participant.participantId, pointId: ref.id },
    () =>
      watched === undefined
        ? (participant.decide as (i: unknown, c: unknown) => unknown)(input, ctx)
        : (participant.decide as (i: unknown, p: unknown, c: unknown) => unknown)(input, watched.proxy, ctx),
  );
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = frame.result.then(
    (value) => ({ value }),
    (error: unknown) => {
      // A late failure is swallowed and logged once; it never becomes an unhandled rejection (FR-010).
      if (timedOut) {
        deps.log.warn(
          { module: participant.moduleId, participantId: participant.participantId, point: ref.id, error: String(error) },
          'kernel.policy-late-failure',
        );
      }
      return { error };
    },
  );
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ref.budgetMs);
  });
  const outcome = await Promise.race([settled, deadline]);
  clearTimeout(timer);
  const durationMs = Math.round((performance.now() - started) * 1000) / 1000;
  if (outcome === TIMED_OUT) {
    timedOut = true;
    frame.close();
    controller.abort();
    return { ok: false, kind: 'timeout', durationMs };
  }
  if (frame.writeAttempted()) return { ok: false, kind: 'write-attempt', durationMs };
  if ('error' in outcome) {
    return { ok: false, kind: outcome.error instanceof PolicyParticipantWriteError ? 'write-attempt' : 'threw', durationMs };
  }
  const checked = validVerdict(ref, participant.reasonCodes, outcome.value);
  if (!checked.ok) return { ok: false, kind: 'invalid-verdict', durationMs };
  return watched === undefined
    ? { ok: true, verdict: checked.verdict, durationMs }
    : { ok: true, verdict: checked.verdict, durationMs, readPrevious: watched.read() };
}

/** The point's substitute for a failed participant, validated against its default codes; `undefined` when it has none or it is invalid. */
function substitute(point: SealedPolicyPoint, participant: SealedPolicyParticipant, kind: PolicyFailureKind, previous: unknown): unknown {
  const { ref } = point;
  if (ref.onParticipantFailure === undefined) return undefined;
  try {
    const raw = ref.onParticipantFailure({ moduleId: participant.moduleId, participantId: participant.participantId, kind }, previous);
    const checked = validVerdict(ref, new Set(ref.defaultReasonCodes), raw);
    return checked.ok ? checked.verdict : undefined;
  } catch {
    return undefined;
  }
}

interface Settled {
  readonly entry: PolicyTraceEntry;
  /** Present when the participant contributes a verdict, decided or substituted. */
  readonly verdict?: { readonly value: unknown; readonly substituted: boolean };
  readonly failedClosed: boolean;
}

function settle(point: SealedPolicyPoint, participant: SealedPolicyParticipant, run: Run, previous: unknown): Settled {
  const key = { moduleId: participant.moduleId, participantId: participant.participantId, origin: participant.origin };
  if (run.ok) {
    return {
      entry: {
        ...key,
        outcome: 'decided',
        verdict: run.verdict,
        durationMs: run.durationMs,
        ...(run.readPrevious === undefined ? {} : { readPrevious: run.readPrevious }),
      },
      verdict: { value: run.verdict, substituted: false },
      failedClosed: false,
    };
  }
  const replacement = substitute(point, participant, run.kind, previous);
  if (replacement === undefined) {
    return { entry: { ...key, outcome: 'failed', failure: run.kind, durationMs: run.durationMs }, failedClosed: true };
  }
  return {
    entry: { ...key, outcome: 'failed', failure: run.kind, verdict: replacement, durationMs: run.durationMs },
    verdict: { value: replacement, substituted: true },
    failedClosed: false,
  };
}

const byKey = (a: { moduleId: string; participantId: string }, b: { moduleId: string; participantId: string }): number =>
  a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : a.participantId < b.participantId ? -1 : a.participantId > b.participantId ? 1 : 0;

export async function evaluateSealedPolicyPoint(
  point: SealedPolicyPoint,
  rawInput: unknown,
  deps: PolicyEvaluationDeps,
): Promise<PolicyEvaluation<unknown>> {
  const { ref } = point;
  // §4 step 1 — a tenant context, as `CommandBus.run` requires one (research R-10).
  if (getTenantContext() === undefined) {
    throw new MissingTenantContextError(`policy point '${ref.id}' is evaluated outside any tenant context`);
  }
  const input = frozenInput(ref.input.parse(rawInput));
  const trace: PolicyTraceEntry[] = [];
  let failedClosed = false;
  let decision: unknown;

  // §4 step 2 — presence, per evaluation. The default is the owner's and is never dropped.
  const skip = (participant: SealedPolicyParticipant): boolean => {
    if (participant.isDefault || deps.isPresent(participant.moduleId)) return false;
    trace.push({ moduleId: participant.moduleId, participantId: participant.participantId, origin: participant.origin, outcome: 'skipped-absent', durationMs: 0 });
    return true;
  };

  if (ref.combiner === 'chain') {
    // §4 step 4 — the default first, with no `previous`; then each contributor in sealed order.
    let previous: unknown;
    for (const participant of point.participants) {
      if (skip(participant)) continue;
      const run = await runParticipant(point, participant, input, { present: !participant.isDefault, value: previous }, deps);
      const settled = settle(point, participant, run, previous);
      trace.push(settled.entry);
      if (run.ok && !participant.isDefault && run.readPrevious !== undefined) deps.observeChainRead?.(participant, run.readPrevious);
      if (settled.failedClosed) failedClosed = true;
      if (settled.verdict !== undefined) previous = settled.verdict.value;
    }
    decision = previous;
  } else {
    // §4 step 5 — every present participant concurrently, whatever its origin.
    const present = point.participants.filter((participant) => !skip(participant));
    const runs = await Promise.all(
      present.map(async (participant) =>
        settle(point, participant, await runParticipant(point, participant, input, { present: false, value: undefined }, deps), undefined),
      ),
    );
    const sorted = runs
      .map((settled, index) => ({ settled, participant: present[index]! }))
      .sort((a, b) => byKey(a.participant, b.participant));
    trace.push(...sorted.map(({ settled }) => settled.entry));
    trace.sort(byKey);
    failedClosed = sorted.some(({ settled }) => settled.failedClosed);
    if (!failedClosed) {
      const outcomes: PolicyOutcome<unknown>[] = sorted.map(({ settled, participant }) => ({
        moduleId: participant.moduleId,
        participantId: participant.participantId,
        verdict: settled.verdict!.value,
        substituted: settled.verdict!.substituted,
      }));
      try {
        decision = ref.combine(Object.freeze(outcomes));
      } catch (error) {
        throw notDecided(ref.id, 'decision-invalid', trace, `combine threw: ${String(error)}`, deps);
      }
    }
  }

  // §4 step 6 — fail-closed, after every participant has settled.
  if (failedClosed) {
    const failed = trace.filter((entry) => entry.outcome === 'failed').map((entry) => `${entry.moduleId}#${entry.participantId} (${entry.failure})`);
    throw notDecided(ref.id, 'participant-failed', trace, `participant failed: ${failed.join(', ')}`, deps);
  }
  // §4 step 7 — the decision schema, then the owner's invariants.
  const parsed = ref.decision.safeParse(decision);
  if (!parsed.success) {
    throw notDecided(ref.id, 'decision-invalid', trace, 'the decision does not match the point\'s decision schema', deps);
  }
  const refusal = point.validate?.(parsed.data, input);
  if (refusal !== undefined) throw notDecided(ref.id, 'decision-refused', trace, refusal, deps);
  return { decision: parsed.data, trace: Object.freeze(trace) };
}
