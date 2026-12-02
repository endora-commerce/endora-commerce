import {
  RegistrationConflictVerdictSchema,
  type RegistrationConflictInput,
  type RegistrationConflictVerdict,
} from '@endora-commerce/contracts';
import { PolicyEvaluationError, type PolicyEvaluator } from '@endora-commerce/platform/kernel';

/**
 * The registration-conflict policy (`specs/191-membership-join-requests/`
 * research R-9, `contracts/registration-conflict-policy.md`): what a storefront
 * registration on a tax ID that already exists does. `organizations` owns the
 * `chain` point `organizations.registrationConflict`
 * (`REGISTRATION_CONFLICT_POLICY_POINT`), binds it with `ctx.policyPoint` in
 * `backend/index.ts`, and asks it once, in `RegistrationService`.
 */

export type RegistrationConflictDecision = RegistrationConflictVerdict['decision'];

/** `organizations.registration.conflict_policy`'s default, and what anything unreadable reads as. */
export const REGISTRATION_CONFLICT_POLICY_DEFAULT: RegistrationConflictDecision = 'refuse';

const decisionSchema = RegistrationConflictVerdictSchema.shape.decision;

/**
 * The default participant (§3): the setting, read per call through the
 * caller's reader — the settings module's cache is the only one. Unset, out of
 * the enum, or unreadable, it answers `refuse` (SC-001).
 */
export function registrationConflictDefault(
  readSetting: () => Promise<unknown>,
): () => Promise<RegistrationConflictVerdict> {
  return async () => {
    let value: unknown;
    try {
      value = await readSetting();
    } catch {
      value = undefined;
    }
    const parsed = decisionSchema.safeParse(value);
    return { decision: parsed.success ? parsed.data : REGISTRATION_CONFLICT_POLICY_DEFAULT };
  };
}

/**
 * The owner's invariant (§4 step 2): a join request needs exactly one target.
 * A message refuses the decision; `decideRegistrationConflict` reads that as
 * `refuse`. A target that is not active may still be asked: the request is
 * routed to the operator (FR-045).
 */
export function validateRegistrationConflict(
  decision: RegistrationConflictVerdict,
  input: Readonly<RegistrationConflictInput>,
): string | undefined {
  if (decision.decision !== 'join_request') return undefined;
  if (input.match === 'ambiguous') return 'a join request needs one company; the tax ID matched an ambiguous set';
  if (input.target === null) return 'a join request needs a target company';
  return undefined;
}

/**
 * Ask the point (§5). Every failure the evaluation reports — a participant
 * that threw, overran its budget or answered outside the schema, a decision
 * the owner refused — is `refuse` (fail-closed, §4 step 1): the registrant
 * gets today's `409 ORGANIZATION_TAX_ID_EXISTS`, never a `500`. Anything else
 * (no tenant context, a module switched off) is not a policy answer and is
 * raised.
 */
export async function decideRegistrationConflict(
  evaluator: Pick<PolicyEvaluator<RegistrationConflictInput, RegistrationConflictVerdict>, 'evaluate'>,
  input: RegistrationConflictInput,
  log?: { warn(details: Record<string, unknown>, message: string): void },
): Promise<RegistrationConflictDecision> {
  try {
    const { decision } = await evaluator.evaluate(input);
    // The validation already ran inside the evaluation; held here too so a
    // caller handed a looser evaluator still cannot turn ambiguity into a request.
    return validateRegistrationConflict(decision, input) === undefined ? decision.decision : 'refuse';
  } catch (error) {
    if (!(error instanceof PolicyEvaluationError)) throw error;
    log?.warn(
      {
        cause: error.cause,
        participants: error.trace.map((entry) => `${entry.moduleId}:${entry.participantId}:${entry.failure ?? entry.outcome}`),
      },
      'organizations.registration_conflict.evaluation_refused',
    );
    return 'refuse';
  }
}
