import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { deploymentsOnDisk, overlayModulesRootFor } from '../overlay/deployment-roots.js';
import type { MigratedDeployment } from '../kernel/schema-extensions/registry.js';

/** One module whose applied ledger rows this run is about to mark `orphaned`. */
export interface VanishingModule {
  readonly moduleId: string;
  /** How many columns and indexes of it the ledger holds as applied. */
  readonly elements: number;
}

/**
 * What `migrate` says before it orphans the extension columns of **another
 * deployment's** overlay module (issue #1947, D-291 R-A5).
 *
 * The usual way there is a switch of `DEPLOYMENT` on a shared local database: the
 * module is not gone, it is only not composed by this run. The ledger records a
 * module and not its deployment, so the owner is read off the tree, as every
 * deployment under `apps/` that holds a module of that id. A module of no
 * deployment is a package that was removed, which the run reports as it did; one
 * of the deployment being migrated stopped declaring its columns, and that is the
 * author's own change.
 *
 * A notice and never a refusal: the design allows the step, and it is reversible.
 * `modules` is what it named, so the run does not go on to suggest dropping their columns.
 */
export function foreignDeploymentNotices(
  vanishing: readonly VanishingModule[],
  migrated: MigratedDeployment | undefined,
): { readonly notices: readonly string[]; readonly modules: ReadonlySet<string> } {
  if (migrated === undefined || vanishing.length === 0) return { notices: [], modules: new Set() };
  const { deploymentRoot, deployment } = migrated;
  const holds = (name: string, moduleId: string): boolean =>
    existsSync(join(overlayModulesRootFor(deploymentRoot, name), moduleId));

  const byOwner = new Map<string, VanishingModule[]>();
  for (const module of vanishing) {
    if (deployment !== null && holds(deployment, module.moduleId)) continue;
    for (const name of deploymentsOnDisk(deploymentRoot)) {
      if (name === deployment || !holds(name, module.moduleId)) continue;
      byOwner.set(name, [...(byOwner.get(name) ?? []), module]);
    }
  }
  const running = deployment === null ? 'with no DEPLOYMENT set' : `with DEPLOYMENT=${deployment}`;
  const notices = [...byOwner].map(
    ([owner, modules]) =>
      `[schema-extensions] this database holds extension columns of the deployment '${owner}', and this migrate ` +
      `runs ${running}. It marks them orphaned: ` +
      `${modules.map((module) => `${module.moduleId} (${module.elements === 1 ? '1 column' : `${String(module.elements)} columns and indexes`})`).join(', ')}. ` +
      `No column and no value is dropped, and a migrate with DEPLOYMENT=${owner} takes them back. If this is ` +
      `the database of '${owner}', set DEPLOYMENT=${owner} and run migrate again.`,
  );
  return { notices, modules: new Set([...byOwner.values()].flat().map((module) => module.moduleId)) };
}
