import {
  PolicyRegistry,
  moduleDependencyClosureFrom,
  policyContributionsFrom,
  policyPointsFrom,
  type composeModules,
} from '@endora-commerce/platform/composition';
import { DISCOVERED_MANIFESTS } from '../../src/manifest-index.generated.js';

/**
 * The policy registry and its sealing data for a test root that composes modules of the generated
 * list — what `composeApp` builds for the two real roots (`specs/188-policy-points/` WP-A). A module
 * of that list binds policy points (`organizations` binds `organizations.moderation`, WP-B, and
 * `organizations.registrationConflict`, `specs/191-membership-join-requests/` R-9), and
 * `ctx.policyPoint` refuses a root that mounts no registry, as `generatedListForms` is for
 * `ctx.fieldSets`.
 *
 * `composed` names the modules the root composes, and the declarations are theirs alone: a point
 * whose owner the root leaves out is not declared, and a contribution to it is dropped at the seal,
 * as in production. Absent, every module of the generated list.
 *
 * Pass both fields by name (`policyRegistry: policies.registry, policies: policies.data`), as for
 * the forms.
 */
export function generatedListPolicies(composed?: readonly string[]): {
  readonly registry: PolicyRegistry;
  readonly data: NonNullable<Parameters<typeof composeModules>[1]['policies']>;
} {
  const ids = composed === undefined ? null : new Set(composed);
  const manifests = DISCOVERED_MANIFESTS.map((entry) => entry.manifest).filter((manifest) => ids === null || ids.has(manifest.id));
  return {
    registry: new PolicyRegistry({ log: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never }),
    data: {
      policyPoints: policyPointsFrom(manifests),
      policyContributions: policyContributionsFrom(manifests),
      moduleDependencies: moduleDependencyClosureFrom(manifests),
    },
  };
}
