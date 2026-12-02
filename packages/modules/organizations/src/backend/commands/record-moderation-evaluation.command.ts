import { isUuidShape, type ModerationInputDigest, type OrganizationModerationDecision, type OrganizationModerationTrigger } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { PolicyTraceEntry } from '@endora-commerce/platform/kernel';
import { Organization } from '../entities/organization.entity.js';
import { OrganizationModerationEvaluation } from '../entities/organization-moderation-evaluation.entity.js';
import { makeApproveOrganizationCommand } from './approve-organization.command.js';
import { withCallerOptions } from './caller-options.js';

/**
 * The source code the child approval records (`specs/186-aggregate-ports/`
 * D-293.6): the actor is the ambient `system`, and this says which caller ran it.
 */
export const MODERATION_SOURCE = 'organizations.moderation';

export interface RecordModerationEvaluationInput {
  readonly organizationId: string;
  /** The Organization's `version` the evaluation read its input at. */
  readonly expectedVersion: number;
  readonly trigger: OrganizationModerationTrigger;
  readonly decision: OrganizationModerationDecision;
  /** The evaluation's trace: the failed and the skipped participants are taken from it. */
  readonly trace: readonly PolicyTraceEntry[];
  readonly inputDigest: ModerationInputDigest;
}

export type RecordModerationEvaluationResult =
  | { readonly applied: false }
  | { readonly applied: true; readonly evaluationId: string };

const key = (entry: { moduleId: string; participantId: string }): string => `${entry.moduleId}:${entry.participantId}`;
const byKey = (a: { moduleId: string; participantId: string }, b: { moduleId: string; participantId: string }): number =>
  key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

/**
 * `organization.moderation.record_evaluation` (`specs/188-policy-points/`
 * `contracts/organization-moderation-policy.md` §4, FR-037 to FR-039).
 *
 * Records one evaluation of the `organizations.moderation` policy and, on
 * `approve`, approves the Organization through the approve Command run as a
 * **child** — the same Command the admin route and `organizationCommandPort.approve`
 * run — so the record of why and the approval commit together, each with its
 * own audit entry, and the approval's event and e-mail follow the one commit.
 *
 * It re-reads the Organization and writes nothing — no row, no entry — unless
 * it is still `pending_verification` at the version the evaluation noted
 * (FR-039). The approve Command's own version guard runs in the same
 * transaction, so an operator who acted in between rolls the whole Command
 * back; nothing retries it, because the operator decided.
 *
 * Neither hookable nor reversible. The state is codes and ids only
 * (`data-model.md` §7): the reasons as `<module>:<participant>:<code>`, the
 * failed participants with their failure kind, and the skipped ones.
 */
export function makeRecordModerationEvaluationCommand(
  input: RecordModerationEvaluationInput,
): Command<RecordModerationEvaluationResult> {
  const { organizationId, expectedVersion, trigger, decision } = input;
  return {
    action: 'organization.moderation.record_evaluation',
    objectType: 'organization',
    objectId: organizationId,
    run: async (ctx) => {
      const { em } = ctx;
      const org = isUuidShape(organizationId)
        ? await em.findOne(Organization, { id: organizationId, deletedAt: null })
        : null;
      if (!org || org.status !== 'pending_verification' || org.version !== expectedVersion) {
        return { result: { applied: false }, skipAudit: true };
      }

      const failed = input.trace
        .filter((entry) => entry.outcome === 'failed' && entry.failure !== undefined)
        .map((entry) => ({ moduleId: entry.moduleId, participantId: entry.participantId, kind: entry.failure! }))
        .sort(byKey);
      const skipped = input.trace
        .filter((entry) => entry.outcome === 'skipped-absent')
        .map((entry) => ({ moduleId: entry.moduleId, participantId: entry.participantId }))
        .sort(byKey);
      const row = em.create(OrganizationModerationEvaluation, {
        organizationId,
        trigger,
        verdict: decision.verdict,
        reasons: decision.reasons.map((reason) => ({ ...reason })),
        failed,
        skipped,
        inputDigest: { ...input.inputDigest },
        organizationVersion: org.version,
      });
      em.persist(row);
      await em.flush();

      if (decision.verdict === 'approve') {
        // A child, never a second `CommandBus.run`: one transaction (FR-037).
        if (!ctx.run) throw new Error('organization.moderation.record_evaluation runs a child Command and needs the Command Bus.');
        await ctx.run(
          withCallerOptions(makeApproveOrganizationCommand({ organizationId, expectedVersion }), { source: MODERATION_SOURCE }),
        );
      }

      return {
        result: { applied: true, evaluationId: row.id },
        before: null,
        after: {
          evaluationId: row.id,
          trigger,
          verdict: decision.verdict,
          reasonCodes: decision.reasons.map((reason) => `${key(reason)}:${reason.code}`).sort(),
          failedParticipants: failed.map((entry) => `${key(entry)}:${entry.kind}`),
          skippedParticipants: skipped.map(key),
        },
      };
    },
  };
}
