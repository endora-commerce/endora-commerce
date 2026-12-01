import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '../../http/error-envelope.js';
import type { PolicyTraceEntry } from './types.js';

/**
 * The errors of a policy point (`specs/188-policy-points/`
 * `contracts/policy-points-api.md` §2). The composition errors are raised when
 * `PolicyRegistry.seal` runs, before any boot hook, and each names the
 * modules, the participants and the point.
 */

const label = (moduleId: string, participantId: string): string => `'${moduleId}#${participantId}'`;

/**
 * A participant failed on a fail-closed point, or the decision was invalid or
 * refused. 500 `POLICY_EVALUATION_FAILED`. The message the client sees is
 * generic; `detail` (participant ids, what `combine` threw, the owner's
 * refusal) stays on the server, and the evaluator logs it.
 */
export class PolicyEvaluationError extends HttpError {
  readonly pointId: string;
  readonly detail: string;
  override readonly cause: 'participant-failed' | 'decision-refused' | 'decision-invalid';
  readonly trace: readonly PolicyTraceEntry[];

  constructor(
    pointId: string,
    cause: 'participant-failed' | 'decision-refused' | 'decision-invalid',
    trace: readonly PolicyTraceEntry[],
    detail: string,
  ) {
    super(500, ERROR_CODES.POLICY_EVALUATION_FAILED, `Policy point '${pointId}' could not be decided.`, {
      pointId,
      cause,
    });
    this.name = 'PolicyEvaluationError';
    this.pointId = pointId;
    this.detail = detail;
    this.cause = cause;
    this.trace = trace;
  }
}

/** A point declared in a composed manifest's `policyPoints` that its owner never binds with `ctx.policyPoint`. */
export class UndeclaredPolicyPointError extends Error {
  constructor(readonly moduleId: string, readonly pointId: string) {
    super(
      `[policies] module '${moduleId}' declares policy point '${pointId}' in its manifest and never binds it with ` +
        '`ctx.policyPoint(ref, { default })`. Bind it, or drop the declaration.',
    );
    this.name = 'UndeclaredPolicyPointError';
  }
}

/** Two modules declare one point id, or one module binds it twice. */
export class DuplicatePolicyPointError extends Error {
  constructor(readonly pointId: string, readonly moduleIds: readonly string[]) {
    super(
      `[policies] policy point '${pointId}' is declared more than once (${moduleIds.join(', ')}). A point has one owner, ` +
        'bound once.',
    );
    this.name = 'DuplicatePolicyPointError';
  }
}

/** `ctx.policyPoint` for an id the module's `policyPoints` does not list, or lists differently from the ref. */
export class PolicyPointNotInManifestError extends Error {
  constructor(readonly moduleId: string, readonly pointId: string, detail: string) {
    super(
      `[policies] module '${moduleId}' binds policy point '${pointId}', and ${detail}. List it in the manifest's ` +
        '`policyPoints` as `toPolicyPointDeclaration(ref)`.',
    );
    this.name = 'PolicyPointNotInManifestError';
  }
}

/** A participant registered in code and missing from its module's `policyContributions`. */
export class UndeclaredPolicyParticipantError extends Error {
  constructor(readonly moduleId: string, readonly participantId: string, readonly pointId: string) {
    super(
      `[policies] participant ${label(moduleId, participantId)} on policy point '${pointId}' is registered and not ` +
        `declared. Add it to '${moduleId}'s manifest \`policyContributions\`, with its reason codes and a reason.`,
    );
    this.name = 'UndeclaredPolicyParticipantError';
  }
}

/** A `policyContributions` entry, on a composed point, that the module never registers. */
export class UnregisteredPolicyParticipantError extends Error {
  constructor(readonly moduleId: string, readonly participantId: string, readonly pointId: string) {
    super(
      `[policies] participant ${label(moduleId, participantId)} on policy point '${pointId}' is declared and never ` +
        'registered. Register it with `ctx.policyParticipants`, or drop the declaration.',
    );
    this.name = 'UnregisteredPolicyParticipantError';
  }
}

/** One module registers one participant id twice on one point. */
export class DuplicatePolicyParticipantError extends Error {
  constructor(readonly moduleId: string, readonly participantId: string, readonly pointId: string) {
    super(`[policies] module '${moduleId}' registers participant '${participantId}' on '${pointId}' twice.`);
    this.name = 'DuplicatePolicyParticipantError';
  }
}

/** Two contributing modules of one origin tier on a `chain` point, with no dependency path and no `policyOrder` entry. */
export class UnorderedPolicyParticipantsError extends Error {
  constructor(readonly pointId: string, readonly moduleIds: readonly [string, string]) {
    super(
      `[policies] modules '${moduleIds[0]}' and '${moduleIds[1]}' both take part in chain policy point '${pointId}', ` +
        'and nothing orders them. Rank them in this deployment\'s divergence.ts, ' +
        `\`policyOrder['${pointId}']\` (first runs first), or make one depend on the other.`,
    );
    this.name = 'UnorderedPolicyParticipantsError';
  }
}

/** A `policyOrder` entry that contradicts a dependency path or names two tiers, or a dependency path against the tier order. */
export class PolicyOrderContradictionError extends Error {
  constructor(readonly pointId: string, detail: string) {
    super(`[policies] the order of chain policy point '${pointId}' is contradictory: ${detail}.`);
    this.name = 'PolicyOrderContradictionError';
  }
}

/** A `policyOrder` entry for a `commutative` point, whose order has no effect. */
export class PolicyOrderOnCommutativePointError extends Error {
  constructor(readonly pointId: string) {
    super(
      `[policies] divergence.ts \`policyOrder\` ranks modules on '${pointId}', which is commutative: its decision does ` +
        'not depend on order. Remove the entry.',
    );
    this.name = 'PolicyOrderOnCommutativePointError';
  }
}

/** `overrides: true` on a contribution to a `commutative` point. */
export class OverrideOnCommutativePointError extends Error {
  constructor(readonly moduleId: string, readonly participantId: string, readonly pointId: string) {
    super(
      `[policies] participant ${label(moduleId, participantId)} declares \`overrides\` on '${pointId}', which is ` +
        'commutative: there is no previous verdict to override. Remove the flag.',
    );
    this.name = 'OverrideOnCommutativePointError';
  }
}

/** D-295 item 5: an installed third-party package takes part in a point this deployment did not grant it. */
export class PackagePolicyParticipantNotGrantedError extends Error {
  constructor(readonly moduleId: string, readonly pointId: string) {
    super(
      `[policies] installed package '${moduleId}' contributes to policy point '${pointId}', and this deployment does not ` +
        `grant it. A package takes part only under a grant: add { moduleId: '${moduleId}', packageName, reason } to ` +
        `\`policyParticipantGrants['${pointId}']\` in the deployment's divergence.ts, or uninstall the package.`,
    );
    this.name = 'PackagePolicyParticipantNotGrantedError';
  }
}

export type PolicyParticipantGrantIssue = 'unknown-point' | 'unknown-module' | 'not-a-package' | 'package-name-mismatch' | 'unused';

const GRANT_REMEDIES: Readonly<Record<PolicyParticipantGrantIssue, string>> = {
  'unknown-point': 'no composed module declares that point',
  'unknown-module': 'this composition holds no module with that id',
  'not-a-package': 'the module is not an installed third-party package, so it needs no grant',
  'package-name-mismatch': 'the module is installed from a package with another name',
  unused: 'the package declares no participation for that point',
};

/** A `policyParticipantGrants` entry that describes nothing: refused as loudly as a missing one (research R-12). */
export class InvalidPolicyParticipantGrantError extends Error {
  readonly pointId: string;
  readonly moduleId: string;
  override readonly cause: PolicyParticipantGrantIssue;

  constructor(cause: PolicyParticipantGrantIssue, pointId: string, moduleId: string, detail?: string) {
    super(
      `[policies] divergence.ts \`policyParticipantGrants['${pointId}']\` grants '${moduleId}', and ` +
        `${GRANT_REMEDIES[cause]}${detail === undefined ? '' : ` (${detail})`} — ${cause}. Remove or correct the entry.`,
    );
    this.name = 'InvalidPolicyParticipantGrantError';
    this.pointId = pointId;
    this.moduleId = moduleId;
    this.cause = cause;
  }
}
