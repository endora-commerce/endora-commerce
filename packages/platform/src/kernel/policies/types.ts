import type {
  AnyPolicyPointRef,
  ChainPolicyPoint,
  CommutativePolicyPoint,
  ModuleOrigin,
  PolicyFailureKind,
  PolicyParticipantKey,
} from '@endora-commerce/contracts';
import type { PlatformLogger } from '../logging.js';

/**
 * The module-facing shapes of a policy point (`specs/188-policy-points/`
 * `contracts/policy-points-api.md` §2), published on `./kernel`.
 */

/** What a participant — the default included — is handed beside the input. Nothing in it writes. */
export interface PolicyParticipantContext {
  readonly module: { readonly id: string };
  readonly participantId: string;
  readonly pointId: string;
  /** Aborted when the budget is spent. A participant calling out should pass it on. */
  readonly signal: AbortSignal;
  readonly log: PlatformLogger;
}

/** The owner's side of `ctx.policyPoint(ref, options)`. */
export interface PolicyPointOptions<I, V, D> {
  /** Innermost for `chain`; one outcome among equals for `commutative`. */
  readonly default: (input: Readonly<I>, ctx: PolicyParticipantContext) => V | Promise<V>;
  /** The owner's invariants over the final decision. Return a refusal message, or nothing. */
  readonly validate?: ((decision: D, input: Readonly<I>) => string | undefined) | undefined;
}

/** One contributed participant, typed by the point it names. */
export type PolicyParticipantEntry<R extends AnyPolicyPointRef = AnyPolicyPointRef> =
  R extends ChainPolicyPoint<infer I, infer V>
    ? {
        readonly id: string;
        readonly point: R;
        readonly decide: (input: Readonly<I>, previous: Readonly<V>, ctx: PolicyParticipantContext) => V | Promise<V>;
      }
    : R extends CommutativePolicyPoint<infer I, infer V, infer _D>
      ? {
          readonly id: string;
          readonly point: R;
          readonly decide: (input: Readonly<I>, ctx: PolicyParticipantContext) => V | Promise<V>;
        }
      : never;

/** One participant's part in one evaluation (FR-014). */
export interface PolicyTraceEntry extends PolicyParticipantKey {
  readonly origin: ModuleOrigin;
  readonly outcome: 'decided' | 'skipped-absent' | 'failed';
  readonly failure?: PolicyFailureKind;
  /** The verdict decided, or the substitute for a failed participant. */
  readonly verdict?: unknown;
  readonly durationMs: number;
  /** `chain` contributors only: whether the participant read `previous`. */
  readonly readPrevious?: boolean;
}

export interface PolicyEvaluation<D> {
  readonly decision: D;
  readonly trace: readonly PolicyTraceEntry[];
}

/** What the owner calls. */
export interface PolicyEvaluator<I, D> {
  readonly pointId: string;
  /** Requires an ambient TenantContext. Rejects with `PolicyEvaluationError` when fail-closed. */
  evaluate(input: I): Promise<PolicyEvaluation<D>>;
}
