import type { ModuleOrigin } from '@endora-commerce/contracts';
import { InvalidPolicyParticipantGrantError, PackagePolicyParticipantNotGrantedError } from './errors.js';

/**
 * The trust step of the policy seal (`specs/188-policy-points/` FR-013,
 * FR-023 – FR-025, D-295 item 5, research R-12).
 *
 * **The only reader of `policyParticipantGrants`.** A grant is a permission to
 * take part in one point: it does not change the module's origin, and nothing
 * else — decoration, command middleware, another point — reads it.
 *
 * Origin is read from the map `composeModules` resolves
 * (`specs/189-command-middleware/contracts/module-origin.md` §2), never from
 * `overlay` or `installedPackage`; a module missing from it is `core`.
 */

export interface PolicyGrantInput {
  /** Points some composed module declares. */
  readonly composedPoints: ReadonlySet<string>;
  /** The participations that survived the drop of points nobody composes. */
  readonly participations: readonly { readonly moduleId: string; readonly pointId: string }[];
  readonly grants: Readonly<Record<string, readonly { readonly moduleId: string; readonly packageName: string }[]>>;
  readonly origins: Readonly<Record<string, ModuleOrigin>>;
  readonly installedPackageNames: Readonly<Record<string, string>>;
}

/** `pointId` → the package module ids granted for it. Throws on the first refusal, in a deterministic order. */
export function resolvePolicyGrants(input: PolicyGrantInput): ReadonlyMap<string, ReadonlySet<string>> {
  const originOf = (moduleId: string): ModuleOrigin => input.origins[moduleId] ?? 'core';
  const granted = new Map<string, Set<string>>();

  for (const [pointId, entries] of Object.entries(input.grants).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (const grant of entries) {
      // A dropped participation is silent; a stale grant is not (§3 step 3).
      if (!input.composedPoints.has(pointId)) {
        throw new InvalidPolicyParticipantGrantError('unknown-point', pointId, grant.moduleId);
      }
      if (!Object.prototype.hasOwnProperty.call(input.origins, grant.moduleId)) {
        throw new InvalidPolicyParticipantGrantError('unknown-module', pointId, grant.moduleId);
      }
      if (originOf(grant.moduleId) !== 'package') {
        throw new InvalidPolicyParticipantGrantError('not-a-package', pointId, grant.moduleId, `its origin is '${originOf(grant.moduleId)}'`);
      }
      const installed = input.installedPackageNames[grant.moduleId];
      if (installed !== grant.packageName) {
        throw new InvalidPolicyParticipantGrantError(
          'package-name-mismatch',
          pointId,
          grant.moduleId,
          `the grant names '${grant.packageName}', and the installed package is '${installed ?? '(unknown)'}'`,
        );
      }
      if (!input.participations.some((p) => p.moduleId === grant.moduleId && p.pointId === pointId)) {
        throw new InvalidPolicyParticipantGrantError('unused', pointId, grant.moduleId);
      }
      const set = granted.get(pointId) ?? new Set<string>();
      set.add(grant.moduleId);
      granted.set(pointId, set);
    }
  }

  const sorted = [...input.participations].sort(
    (a, b) => (a.pointId < b.pointId ? -1 : a.pointId > b.pointId ? 1 : a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : 0),
  );
  for (const { moduleId, pointId } of sorted) {
    if (originOf(moduleId) === 'package' && !(granted.get(pointId)?.has(moduleId) ?? false)) {
      throw new PackagePolicyParticipantNotGrantedError(moduleId, pointId);
    }
  }
  return granted;
}
