import type { EntityManager } from '@mikro-orm/postgresql';
import {
  isUuidShape,
  POLICY_DEFAULT_PARTICIPANT_ID,
  type CustomerAccountReadPort,
  type ModerationInputDigest,
  type OrganizationModerationDecision,
  type OrganizationModerationInput,
  type OrganizationModerationTrigger,
  type OrganizationModerationVerdict,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { PolicyEvaluationError, type PolicyEvaluator } from '@endora-commerce/platform/kernel';
import { Organization } from '../entities/organization.entity.js';
import {
  makeRecordModerationEvaluationCommand,
  type RecordModerationEvaluationResult,
} from '../commands/record-moderation-evaluation.command.js';
import { predefinedRoleIdOn } from './organization-role-store.js';

/**
 * The organization moderation policy (`specs/188-policy-points/` WP-B,
 * `contracts/organization-moderation-policy.md` §2, §3).
 *
 * `organizations.moderation` is a `commutative` policy point. Its default rule
 * is the moderation setting — `auto` approves, `manual` holds — and every rule
 * a deployment or a granted package contributes is evaluated beside it. Any
 * `hold` wins, a failed rule holds, and there is no rejection. The decision is
 * recorded, and on `approve` applied, by one Command:
 * `organization.moderation.record_evaluation`.
 */

export type ModerationMode = 'auto' | 'manual';

/**
 * The default rule (FR-032). The setting is read at every evaluation; one
 * that cannot be read holds with its own code, where the moderation used to
 * fall back to `manual` silently (research R-19).
 */
export function moderationDefaultRule(
  readMode: () => Promise<ModerationMode | null>,
): () => Promise<OrganizationModerationVerdict> {
  return async () => {
    let mode: ModerationMode | null = null;
    try {
      mode = await readMode();
    } catch {
      mode = null;
    }
    if (mode === 'auto') return { verdict: 'approve', reasonCode: 'mode_auto' };
    if (mode === 'manual') return { verdict: 'hold', reasonCode: 'mode_manual' };
    return { verdict: 'hold', reasonCode: 'default_unreadable' };
  };
}

/** The owner's invariant over a decision (FR-011): it says why. */
export function validateModerationDecision(decision: OrganizationModerationDecision): string | undefined {
  return decision.reasons.length === 0 ? 'a moderation decision carries at least one reason' : undefined;
}

/** What the reactor needs beyond the moderation service's own collaborators. */
export interface ModerationPolicyCollaborators {
  /** The evaluator `ctx.policyPoint` returned, read at each evaluation. */
  readonly policy: () => PolicyEvaluator<OrganizationModerationInput, OrganizationModerationDecision>;
  /** The channels the Organization is bound to, through the kernel's membership reader. */
  readonly registrationChannelIds: (organizationId: string) => Promise<readonly string[]>;
  readonly log?: { warn(details: Record<string, unknown>, message: string): void } | undefined;
}

export interface ModerationReactorDeps extends ModerationPolicyCollaborators {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'listByOrganization'>;
}

/**
 * The domain of the earliest active holder of the Organization's
 * Administrator role, lower-cased — never the address. `listByOrganization`
 * orders by role, then creation, as the moderation e-mail resolves its
 * recipient.
 */
async function firstAccountEmailDomain(deps: ModerationReactorDeps, organizationId: string): Promise<string | null> {
  const members = await deps.customerAccounts.listByOrganization(organizationId, { activeOnly: true });
  const administratorRoleId = await predefinedRoleIdOn(deps.emFactory(), organizationId, 'administrator');
  const email = members.find((member) => member.organizationRoleId === administratorRoleId)?.email;
  const at = email?.lastIndexOf('@') ?? -1;
  return email && at > 0 ? email.slice(at + 1).toLowerCase() : null;
}

/**
 * The reactor (`contracts/organization-moderation-policy.md` §3, research
 * R-14). Runs under the caller's system scope — the subscriber's — so the
 * record's actor is `system`.
 *
 * 1. Load the Organization; return `null` when it is missing or not pending,
 *    noting its `version` otherwise.
 * 2. Build the input from current state.
 * 3. Evaluate outside any transaction, so a rule calling an ERP within its
 *    5 s budget holds none open. A refused decision is logged and nothing is
 *    written: the Organization stays pending, which is fail-safe.
 * 4. On the `registry_lookup_resolved` trigger, stop unless a contributed
 *    rule took part — see {@link contributedRuleTookPart}.
 * 5. Run the record Command, which applies the decision only if the
 *    Organization is still pending at that version (FR-039).
 */
export async function evaluateOrganizationModeration(
  deps: ModerationReactorDeps,
  organizationId: string,
  trigger: OrganizationModerationTrigger,
): Promise<RecordModerationEvaluationResult | null> {
  if (!isUuidShape(organizationId)) return null;
  const org = await deps.emFactory().findOne(Organization, { id: organizationId, deletedAt: null });
  if (!org || org.status !== 'pending_verification') return null;
  const expectedVersion = org.version;

  const channelIds = [...(await deps.registrationChannelIds(org.id))].sort();
  const input: OrganizationModerationInput = {
    trigger,
    organization: {
      id: org.id,
      isPersonal: org.isPersonal,
      country: org.registeredAddress.country,
      taxId: org.taxId ?? null,
      salesChannelId: channelIds[0] ?? null,
    },
    registryLookup: {
      outcome: org.vatValidationOutcome ?? null,
      provider: org.vatValidationProvider ?? null,
    },
    firstAccountEmailDomain: await firstAccountEmailDomain(deps, org.id),
  };
  const inputDigest: ModerationInputDigest = {
    country: input.organization.country,
    registryLookupOutcome: input.registryLookup.outcome,
    registryProvider: input.registryLookup.provider,
    isPersonal: input.organization.isPersonal,
  };

  let evaluation: Awaited<ReturnType<PolicyEvaluator<OrganizationModerationInput, OrganizationModerationDecision>['evaluate']>>;
  try {
    evaluation = await deps.policy().evaluate(input);
  } catch (error) {
    if (!(error instanceof PolicyEvaluationError)) throw error;
    deps.log?.warn(
      {
        organizationId: org.id,
        trigger,
        cause: error.cause,
        participants: error.trace.map((entry) => `${entry.moduleId}:${entry.participantId}:${entry.failure ?? entry.outcome}`),
      },
      'organizations.moderation.evaluation_refused',
    );
    return null;
  }

  // FR-045: with no contributed rule nothing changes, and before WP-B a
  // resolved registry lookup never approved anything. The default rule alone
  // is the moderation setting, which the registration already applied; read
  // again here it would approve an Organization registered under `manual`
  // the moment the setting became `auto` and an administrator re-ran the
  // lookup. So a resolved lookup is acted on only when a contributed rule —
  // the thing that can read the lookup — decided or failed.
  if (trigger === 'registry_lookup_resolved' && !contributedRuleTookPart(evaluation.trace, POINT_OWNER)) {
    return null;
  }

  return deps.commandBus.run(
    makeRecordModerationEvaluationCommand({
      organizationId: org.id,
      expectedVersion,
      trigger,
      decision: evaluation.decision,
      trace: evaluation.trace,
      inputDigest,
    }),
  );
}

/** The module that owns `organizations.moderation`, and so its default rule. */
const POINT_OWNER = 'organizations';

/**
 * Whether any rule other than the owner's default decided or failed in this
 * evaluation. A contributed rule whose module is switched off is
 * `skipped-absent` and does not count: off behaves as if never installed
 * (Principle XVII). Read off the trace, so the platform's published
 * evaluator surface is unchanged; with no contributed rule the evaluation
 * ran the default rule only, which reads the setting and writes nothing.
 */
function contributedRuleTookPart(
  trace: ReadonlyArray<{ readonly moduleId: string; readonly participantId: string; readonly outcome: string }>,
  ownerModuleId: string,
): boolean {
  return trace.some(
    (entry) =>
      !(entry.moduleId === ownerModuleId && entry.participantId === POLICY_DEFAULT_PARTICIPANT_ID) &&
      entry.outcome !== 'skipped-absent',
  );
}
