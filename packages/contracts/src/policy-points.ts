// Declared policy points — `specs/188-policy-points/` WP-A (#1839),
// `contracts/policy-points-api.md` §1.
//
// The platform-free half of a policy point: the typed ref an owner publishes,
// the manifest declarations derived from it, the grammars and the reason-code
// label key. The runtime half — `ctx.policyPoint`, `ctx.policyParticipants`, the
// evaluator and the participant frame — is `@endora-commerce/platform/kernel`.
//
// One constant serves both sides (research R-3): the owner lists the ref in its
// manifest through `toPolicyPointDeclaration` and binds its default with
// `ctx.policyPoint(ref, …)`, and a contributor imports the same ref, so its
// `decide` is typed by the owner's schemas and its tests run the owner's real
// combiner (`@endora-commerce/test-kit/policies`).

import { z } from 'zod';
import type { ModuleOrigin } from './modules.js';

/** How the participants' verdicts become one decision. The owner of a point declares it (D-295 item 1). */
export type PolicyCombiner = 'chain' | 'commutative';
export const POLICY_COMBINERS = ['chain', 'commutative'] as const satisfies readonly PolicyCombiner[];

/** Why a participant counted as failed (FR-005, FR-009, FR-010). */
export type PolicyFailureKind = 'threw' | 'timeout' | 'invalid-verdict' | 'write-attempt';
export const POLICY_FAILURE_KINDS = ['threw', 'timeout', 'invalid-verdict', 'write-attempt'] as const satisfies readonly PolicyFailureKind[];

/**
 * `<ownerModuleId>.<camelName>` — the prefix before the dot is the owner's module id (FR-002).
 * The prefix must start with a letter, so a platform-internal module whose id starts with `_`
 * (`_lifecycle`, `_i18n`) cannot own a policy point; such a module may still contribute a
 * participant to another module's point.
 */
export const POLICY_POINT_ID_RE = /^[a-z][a-z0-9_]*\.[a-z][A-Za-z0-9]*$/;
/** A participant id, kebab-case, unique per (module, point). The owner's own is `default`. */
export const POLICY_PARTICIPANT_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** A reason code: the closed set a participant declares it may emit (research R-11). */
export const POLICY_REASON_CODE_RE = /^[a-z][a-z0-9_]*$/;

/** The per-participant budget when a point declares none, and its bounds (research R-8). */
export const POLICY_BUDGET_DEFAULT_MS = 500;
export const POLICY_BUDGET_MIN_MS = 1;
export const POLICY_BUDGET_MAX_MS = 10_000;

/** The participant id of a point's owner: its default participant. */
export const POLICY_DEFAULT_PARTICIPANT_ID = 'default';

export interface PolicyParticipantKey {
  readonly moduleId: string;
  readonly participantId: string;
}
export interface PolicyParticipantFailure extends PolicyParticipantKey {
  readonly kind: PolicyFailureKind;
}
/** One participant's verdict, as a `commutative` point's `combine` receives it. It carries no origin (research R-25). */
export interface PolicyOutcome<V> extends PolicyParticipantKey {
  readonly verdict: V;
  /** True when `verdict` is the point's substitute for a failed participant. */
  readonly substituted: boolean;
}

interface PolicyPointBase<I, V, D> {
  /** `<ownerModuleId>.<camelName>`. */
  readonly id: string;
  readonly input: z.ZodType<I>;
  /** Must be a `z.object` (research R-5); a top-level `reasonCode` is checked against the declared codes. */
  readonly verdict: z.ZodType<V>;
  readonly decision: z.ZodType<D>;
  /** Per participant; 1..10 000 ms. */
  readonly budgetMs: number;
  /** The codes the default participant and a substitute may emit. May be empty. */
  readonly defaultReasonCodes: readonly string[];
  /** Absent = fail-closed: `evaluate()` rejects with `PolicyEvaluationError`. */
  readonly onParticipantFailure?: ((failure: PolicyParticipantFailure, previous: V | undefined) => V) | undefined;
}

export interface ChainPolicyPoint<I, V> extends PolicyPointBase<I, V, V> {
  readonly combiner: 'chain';
}
export interface CommutativePolicyPoint<I, V, D> extends PolicyPointBase<I, V, D> {
  readonly combiner: 'commutative';
  /** Must be order-independent. Receives outcomes sorted by (moduleId, participantId); the default included. */
  readonly combine: (outcomes: readonly PolicyOutcome<V>[]) => D;
}
export type PolicyPointRef<I, V, D> = ChainPolicyPoint<I, V> | CommutativePolicyPoint<I, V, D>;
/** Any point's ref, whatever its types — what a reader of the declaration alone accepts. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a ref's types are contravariant in its callbacks.
export type AnyPolicyPointRef = PolicyPointRef<any, any, any>;

/** What an owner writes for a `chain` point: the decision is the last verdict, so there is no decision schema. */
export interface ChainPolicyPointSpec<I, V> {
  readonly id: string;
  readonly combiner: 'chain';
  readonly input: z.ZodType<I>;
  readonly verdict: z.ZodType<V>;
  readonly budgetMs?: number | undefined;
  readonly defaultReasonCodes: readonly string[];
  readonly onParticipantFailure?: ((failure: PolicyParticipantFailure, previous: V | undefined) => V) | undefined;
  readonly decision?: never;
}
export interface CommutativePolicyPointSpec<I, V, D> {
  readonly id: string;
  readonly combiner: 'commutative';
  readonly input: z.ZodType<I>;
  readonly verdict: z.ZodType<V>;
  readonly decision: z.ZodType<D>;
  readonly combine: (outcomes: readonly PolicyOutcome<V>[]) => D;
  readonly budgetMs?: number | undefined;
  readonly defaultReasonCodes: readonly string[];
  readonly onParticipantFailure?: ((failure: PolicyParticipantFailure, previous: V | undefined) => V) | undefined;
}

const uniqueCodes = (codes: readonly string[], ctx: z.RefinementCtx, path: string): void => {
  const seen = new Set<string>();
  codes.forEach((code, index) => {
    if (seen.has(code)) {
      ctx.addIssue({ code: 'custom', path: [path, index], message: `reason code "${code}" is listed twice` });
    }
    seen.add(code);
  });
};

const reasonCodeList = z.array(
  z.string().regex(POLICY_REASON_CODE_RE, 'a reason code is snake_case, e.g. `registry_confirmed`'),
);

/** The manifest entry for one point (`policyPoints`), derived from its ref (`data-model.md` §1.1). */
export const PolicyPointDeclarationSchema = z
  .object({
    id: z.string().regex(POLICY_POINT_ID_RE, 'a policy point id is `<ownerModuleId>.<camelName>`'),
    combiner: z.enum(POLICY_COMBINERS),
    budgetMs: z.number().int().min(POLICY_BUDGET_MIN_MS).max(POLICY_BUDGET_MAX_MS),
    onFailure: z.enum(['refuse', 'substitute']),
    defaultReasonCodes: reasonCodeList,
  })
  .strict()
  .superRefine((value, ctx) => uniqueCodes(value.defaultReasonCodes, ctx, 'defaultReasonCodes'));
export type PolicyPointDeclaration = z.infer<typeof PolicyPointDeclarationSchema>;

/** The manifest entry for one participation (`policyContributions`, `data-model.md` §1.2). */
export const PolicyContributionDeclarationSchema = z
  .object({
    point: z.string().regex(POLICY_POINT_ID_RE, 'a policy point id is `<ownerModuleId>.<camelName>`'),
    id: z.string().regex(POLICY_PARTICIPANT_ID_RE, 'a participant id is kebab-case, e.g. `registry-confirmed`'),
    reasonCodes: reasonCodeList,
    /** Chain only: the participant replaces rather than refines `previous` (research R-5). */
    overrides: z.boolean().optional(),
    /** What the participant decides, for a reviewer. */
    reason: z.string().min(20).max(800),
  })
  .strict()
  .superRefine((value, ctx) => uniqueCodes(value.reasonCodes, ctx, 'reasonCodes'));
export type PolicyContributionDeclaration = z.infer<typeof PolicyContributionDeclarationSchema>;

function refuse(id: string, problem: string): never {
  throw new Error(`[contracts/policy-points] policy point "${id}": ${problem}`);
}

/**
 * Declare a policy point. The owner calls this once per point, in
 * `@endora-commerce/contracts`, and exports the result.
 *
 * Refuses, at module load: a malformed id, a budget outside 1..10 000 ms, a
 * verdict schema that is not a `z.object`, duplicate or malformed default
 * reason codes, and a `commutative` point without `combine`. For `chain`, the
 * decision schema is the verdict schema.
 */
export function definePolicyPoint<I, V>(spec: ChainPolicyPointSpec<I, V>): ChainPolicyPoint<I, V>;
export function definePolicyPoint<I, V, D>(spec: CommutativePolicyPointSpec<I, V, D>): CommutativePolicyPoint<I, V, D>;
export function definePolicyPoint<I, V, D>(
  spec: ChainPolicyPointSpec<I, V> | CommutativePolicyPointSpec<I, V, D>,
): PolicyPointRef<I, V, D> {
  const id = spec.id;
  if (!POLICY_POINT_ID_RE.test(id)) {
    refuse(id, 'the policy point id must be `<ownerModuleId>.<camelName>` (e.g. `organizations.moderation`).');
  }
  const budgetMs = spec.budgetMs ?? POLICY_BUDGET_DEFAULT_MS;
  if (!Number.isInteger(budgetMs) || budgetMs < POLICY_BUDGET_MIN_MS || budgetMs > POLICY_BUDGET_MAX_MS) {
    refuse(id, `the budget is ${budgetMs} ms; a per-participant budget is a whole number of ms in ${POLICY_BUDGET_MIN_MS}..${POLICY_BUDGET_MAX_MS}.`);
  }
  const verdictSchema: unknown = spec.verdict;
  if (!(verdictSchema instanceof z.ZodObject)) {
    refuse(id, 'the verdict schema must be a `z.object(…)`, so a chain participant can be handed `previous` to read.');
  }
  const seen = new Set<string>();
  for (const code of spec.defaultReasonCodes) {
    if (!POLICY_REASON_CODE_RE.test(code)) refuse(id, `the default reason code "${code}" is malformed; a reason code is snake_case.`);
    if (seen.has(code)) refuse(id, `the default reason code "${code}" is listed twice.`);
    seen.add(code);
  }
  const common = {
    id,
    input: spec.input,
    verdict: spec.verdict,
    budgetMs,
    defaultReasonCodes: Object.freeze([...spec.defaultReasonCodes]),
    ...(spec.onParticipantFailure === undefined ? {} : { onParticipantFailure: spec.onParticipantFailure }),
  };
  if (spec.combiner === 'chain') {
    return Object.freeze({ ...common, combiner: 'chain' as const, decision: spec.verdict as unknown as z.ZodType<V> });
  }
  if (spec.combiner !== 'commutative') refuse(id, `the combiner must be 'chain' or 'commutative'.`);
  if (typeof spec.combine !== 'function') refuse(id, 'a commutative point must declare `combine`.');
  return Object.freeze({ ...common, combiner: 'commutative' as const, decision: spec.decision, combine: spec.combine });
}

/** What an owner writes in its manifest's `policyPoints`. */
export function toPolicyPointDeclaration(ref: AnyPolicyPointRef): PolicyPointDeclaration {
  return {
    id: ref.id,
    combiner: ref.combiner,
    budgetMs: ref.budgetMs,
    onFailure: ref.onParticipantFailure === undefined ? 'refuse' : 'substitute',
    defaultReasonCodes: [...ref.defaultReasonCodes],
  };
}

/** `<pointId>.reason.<code>`, looked up in the bundle of the module that emitted the code (FR-041). */
export function policyReasonLabelKey(pointId: string, code: string): string {
  return `${pointId}.reason.${code}`;
}

// ---------------------------------------------------------------------------
// The read-only plan (`GET /api/v1/admin/policy-points`,
// `contracts/admin-and-introspection.md` §1, FR-015, FR-026)
// ---------------------------------------------------------------------------

/**
 * The origins as `MODULE_ORIGINS` states them (`specs/189-command-middleware/`
 * `contracts/module-origin.md` §1). A type import, so this file adds no import
 * cycle with `modules.ts`, which imports the declaration schemas above; the
 * `satisfies` and the `Exclude` below fail the build if the two ever differ.
 */
const PLAN_ORIGINS = ['core', 'deployment', 'package'] as const satisfies readonly ModuleOrigin[];
type MissingPlanOrigin = Exclude<ModuleOrigin, (typeof PLAN_ORIGINS)[number]>;
const planOriginsComplete: [MissingPlanOrigin] extends [never] ? true : never = true;
void planOriginsComplete;

export const PolicyPointPlanPointSchema = z.object({
  id: z.string(),
  owner: z.string(),
  combiner: z.enum(POLICY_COMBINERS),
  budgetMs: z.number().int().positive(),
  onFailure: z.enum(['refuse', 'substitute']),
});
export type PolicyPointPlanPoint = z.infer<typeof PolicyPointPlanPointSchema>;

export const PolicyPointPlanItemSchema = z.object({
  point: z.string(),
  module: z.string(),
  /** `default` for the owner's. */
  participantId: z.string(),
  isDefault: z.boolean(),
  /** Chain: 1-based, the default is 1. Commutative: null. */
  position: z.number().int().positive().nullable(),
  reasonCodes: z.array(z.string()),
  declaredOverride: z.boolean(),
  /** Chain only; per process, since boot: evaluated at least once and never read `previous`. */
  observedOverride: z.boolean().nullable(),
  /** Read live from the effective state. */
  moduleEnabled: z.boolean(),
  origin: z.enum(PLAN_ORIGINS),
  /** True only for a `package` participant admitted by a `policyParticipantGrants` entry. */
  granted: z.boolean(),
});
export type PolicyPointPlanItem = z.infer<typeof PolicyPointPlanItemSchema>;

export const PolicyPointPlanResponseSchema = z.object({
  points: z.array(PolicyPointPlanPointSchema),
  items: z.array(PolicyPointPlanItemSchema),
});
export type PolicyPointPlanResponse = z.infer<typeof PolicyPointPlanResponseSchema>;
