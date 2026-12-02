// The organization moderation policy — `specs/188-policy-points/` WP-B (#1838),
// `contracts/organization-moderation-policy.md`.
//
// `organizations.moderation` is the first `commutative` policy point. The
// moderation setting is its default rule; a deployment, or a third-party
// package the deployment grants it, contributes rules beside it. Any `hold`
// wins, a failing rule holds, and nothing rejects (FR-030 to FR-034). The ref
// lives here, beside the organization hookable actions, so a contributor types
// its `decide` by the owner's schemas and tests against the owner's real
// `combine` without importing the owner's internals.

import { z } from 'zod';
import { isoDateTimeSchema } from './common.js';
import { vatValidationOutcomeSchema, vatValidationProviderSchema } from './organization-registry-lookup.js';
import { POLICY_FAILURE_KINDS, POLICY_REASON_CODE_RE, definePolicyPoint } from './policy-points.js';

/** Why the policy was evaluated: after a self-registration, or after a `deferred` registry lookup resolved (FR-035, FR-036). */
export const organizationModerationTriggerSchema = z.enum(['registered', 'registry_lookup_resolved']);
export type OrganizationModerationTrigger = z.infer<typeof organizationModerationTriggerSchema>;

/** What every rule receives (FR-031). Ids and codes, the normalised tax ID, and the e-mail **domain** only. */
export const organizationModerationInputSchema = z.object({
  trigger: organizationModerationTriggerSchema,
  organization: z.object({
    id: z.string().uuid(),
    /** `Organization.isPersonal` (`specs/177-tax-id-scope/`). */
    isPersonal: z.boolean(),
    country: z.string().length(2),
    /** Normalised (D-290 / OD-11); `null` for a personal organization. */
    taxId: z.string().nullable(),
    /** The first channel binding — the registration channel. */
    salesChannelId: z.string().uuid().nullable(),
  }),
  registryLookup: z.object({
    outcome: vatValidationOutcomeSchema.nullable(),
    provider: vatValidationProviderSchema.nullable(),
  }),
  /** The lower-case domain of the first account's e-mail, never the address. */
  firstAccountEmailDomain: z.string().nullable(),
});
export type OrganizationModerationInput = z.infer<typeof organizationModerationInputSchema>;

/** `approve` or `hold`, with one declared reason code. There is no `reject` (FR-030). */
export const organizationModerationVerdictValueSchema = z.enum(['approve', 'hold']);
export const organizationModerationVerdictSchema = z.object({
  verdict: organizationModerationVerdictValueSchema,
  reasonCode: z.string().regex(POLICY_REASON_CODE_RE),
});
export type OrganizationModerationVerdict = z.infer<typeof organizationModerationVerdictSchema>;

/** One reason of a decision. `codeOwner` is the module whose bundle labels the code. */
export const organizationModerationReasonSchema = z.object({
  moduleId: z.string(),
  participantId: z.string(),
  code: z.string(),
  codeOwner: z.string(),
});
export type OrganizationModerationReason = z.infer<typeof organizationModerationReasonSchema>;

export const organizationModerationDecisionSchema = z.object({
  verdict: organizationModerationVerdictValueSchema,
  reasons: z.array(organizationModerationReasonSchema),
});
export type OrganizationModerationDecision = z.infer<typeof organizationModerationDecisionSchema>;

/** The codes the default rule, and the substitute for a failed rule, may emit. */
export const ORGANIZATION_MODERATION_REASON_CODES = [
  'mode_auto',
  'mode_manual',
  'default_unreadable',
  'participant_failed',
] as const;

/** The module that labels a substituted verdict's code: the point's owner. */
const MODERATION_OWNER = 'organizations';

export const ORGANIZATION_POLICY_POINTS = {
  moderation: definePolicyPoint({
    id: 'organizations.moderation',
    combiner: 'commutative',
    input: organizationModerationInputSchema,
    verdict: organizationModerationVerdictSchema,
    decision: organizationModerationDecisionSchema,
    budgetMs: 5_000,
    defaultReasonCodes: ORGANIZATION_MODERATION_REASON_CODES,
    // FR-034 — a rule that throws, times out or answers out of contract holds.
    onParticipantFailure: () => ({ verdict: 'hold', reasonCode: 'participant_failed' }),
    // FR-033 — hold wins; the decision carries the winners' reasons. The
    // evaluator hands the outcomes sorted by (moduleId, participantId); the
    // reasons are sorted here too, so `combine` is order-independent on its
    // own and not only behind the evaluator (FR-008, `expectCommutativeCombine`).
    combine: (outcomes): OrganizationModerationDecision => {
      const holds = outcomes.filter((outcome) => outcome.verdict.verdict === 'hold');
      const winners = [...(holds.length > 0 ? holds : outcomes)].sort((a, b) =>
        a.moduleId !== b.moduleId
          ? (a.moduleId < b.moduleId ? -1 : 1)
          : a.participantId !== b.participantId
            ? (a.participantId < b.participantId ? -1 : 1)
            : 0,
      );
      return {
        verdict: holds.length > 0 ? 'hold' : 'approve',
        reasons: winners.map((outcome) => ({
          moduleId: outcome.moduleId,
          participantId: outcome.participantId,
          code: outcome.verdict.reasonCode,
          codeOwner: outcome.substituted ? MODERATION_OWNER : outcome.moduleId,
        })),
      };
    },
  }),
} as const;

// ---------------------------------------------------------------------------
// The admin reads (`contracts/organization-moderation-policy.md` §5, FR-040, FR-041)
// ---------------------------------------------------------------------------

/** A reason as the admin shows it: the code, its label in the reader's language (the code when none), and who emitted it. */
export const moderationReasonViewSchema = z.object({
  code: z.string(),
  label: z.string(),
  moduleId: z.string(),
  participantId: z.string(),
});
export type ModerationReasonView = z.infer<typeof moderationReasonViewSchema>;

/** The latest applied evaluation of a pending organization, on the admin list (`moderation`). */
export const organizationModerationSummarySchema = z.object({
  verdict: organizationModerationVerdictValueSchema,
  evaluatedAt: isoDateTimeSchema,
  reasons: z.array(moderationReasonViewSchema),
});
export type OrganizationModerationSummary = z.infer<typeof organizationModerationSummarySchema>;

/** What the rules saw, as codes: never the tax ID, a name or an e-mail (`data-model.md` §5). */
export const moderationInputDigestSchema = z.object({
  country: z.string(),
  registryLookupOutcome: vatValidationOutcomeSchema.nullable(),
  registryProvider: vatValidationProviderSchema.nullable(),
  isPersonal: z.boolean(),
});
export type ModerationInputDigest = z.infer<typeof moderationInputDigestSchema>;

export const moderationEvaluationRecordSchema = z.object({
  id: z.string().uuid(),
  trigger: organizationModerationTriggerSchema,
  verdict: organizationModerationVerdictValueSchema,
  createdAt: isoDateTimeSchema,
  reasons: z.array(moderationReasonViewSchema),
  failed: z.array(z.object({ moduleId: z.string(), participantId: z.string(), kind: z.enum(POLICY_FAILURE_KINDS) })),
  skipped: z.array(z.object({ moduleId: z.string(), participantId: z.string() })),
  inputDigest: moderationInputDigestSchema,
});
export type ModerationEvaluationRecord = z.infer<typeof moderationEvaluationRecordSchema>;

/** `GET /api/v1/admin/organizations/:id/moderation-evaluations` — the latest ten, newest first. */
export const moderationEvaluationListResponseSchema = z.object({
  items: z.array(moderationEvaluationRecordSchema),
});
export type ModerationEvaluationListResponse = z.infer<typeof moderationEvaluationListResponseSchema>;

// ---------------------------------------------------------------------------
// The re-evaluation event (`data-model.md` §6, FR-036)
// ---------------------------------------------------------------------------

/**
 * `organization.tax_id_validation.resolved.v1` — a pending organization's
 * `deferred` registry lookup resolved. Ids and codes only.
 */
export interface OrganizationTaxIdValidationResolvedEvent {
  readonly organizationId: string;
  readonly outcome: 'validated' | 'failed' | 'unverified';
}
