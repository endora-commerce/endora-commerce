import type { ModuleOrigin } from '@endora-commerce/contracts';
import { orderByModuleGraph, type ModuleGraphItem } from '../../commands/ordering.js';
import { PolicyOrderContradictionError, UnorderedPolicyParticipantsError } from './errors.js';

/**
 * The order of one `chain` point's contributed participants
 * (`specs/188-policy-points/` FR-006, FR-019, research R-4, R-25).
 *
 *  1. **Origin tiers**: every `core` participant, then every `package` one,
 *     then every `deployment` one — the deployment owns its instance and so
 *     has the last word, and a granted package never has it over the
 *     deployment that granted it.
 *  2. **Within a tier**, the algorithm command hooks and `admit` middleware
 *     share (`orderByModuleGraph`): a module after every module it depends on,
 *     the deployment's `policyOrder[pointId]` as the tie-break, refused when a
 *     pair is left open, and one module's participants in registration order.
 *  3. A `policyOrder` entry naming modules of two tiers is refused, because the
 *     tier order is not the declaration's to set; so is a dependency path that
 *     runs against the tier order, which no real composition has.
 *
 * The default participant is not ordered here: it always runs first.
 */

const TIERS: readonly ModuleOrigin[] = ['core', 'package', 'deployment'];

export interface PolicyOrderingInput {
  /** Every composed module's origin; a module missing from it is `core`. */
  readonly origins: Readonly<Record<string, ModuleOrigin>>;
  /** Each module's transitive manifest dependencies. */
  readonly dependencies: Readonly<Record<string, readonly string[]>>;
  /** `policyOrder[pointId]`, first runs first. */
  readonly tieBreak?: readonly string[] | undefined;
}

export function orderPolicyParticipants<R extends ModuleGraphItem>(
  pointId: string,
  participants: readonly R[],
  input: PolicyOrderingInput,
): R[] {
  const originOf = (moduleId: string): ModuleOrigin => input.origins[moduleId] ?? 'core';
  const tierOf = (moduleId: string): number => TIERS.indexOf(originOf(moduleId));
  const declared = input.tieBreak ?? [];

  const named = [...new Set(declared)].filter((moduleId) => participants.some((p) => p.moduleId === moduleId));
  const tiersNamed = [...new Set(named.map(originOf))];
  if (tiersNamed.length > 1) {
    throw new PolicyOrderContradictionError(
      pointId,
      `\`policyOrder['${pointId}']\` ranks ${named.map((m) => `'${m}' (${originOf(m)})`).join(', ')}, which sit in ` +
        'different origin tiers; core runs before package and package before deployment, and the entry may only ' +
        'rank modules of one tier',
    );
  }

  const modules = [...new Set(participants.map((p) => p.moduleId))].sort();
  for (const moduleId of modules) {
    for (const dependency of input.dependencies[moduleId] ?? []) {
      if (modules.includes(dependency) && tierOf(dependency) > tierOf(moduleId)) {
        throw new PolicyOrderContradictionError(
          pointId,
          `'${moduleId}' (${originOf(moduleId)}) depends on '${dependency}' (${originOf(dependency)}), so it would ` +
            'have to run after it, and its origin tier runs first',
        );
      }
    }
  }

  return TIERS.flatMap((tier) =>
    orderByModuleGraph(
      participants.filter((p) => originOf(p.moduleId) === tier),
      {
        dependencies: input.dependencies,
        tieBreak: declared,
        unordered: (a, b) => new UnorderedPolicyParticipantsError(pointId, [a, b]),
        contradiction: (before, after) =>
          new PolicyOrderContradictionError(
            pointId,
            `\`policyOrder['${pointId}']\` ranks '${after}' before '${before}', and '${after}' depends on '${before}'`,
          ),
      },
    ),
  );
}
