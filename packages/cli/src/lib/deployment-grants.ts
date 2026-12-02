/**
 * A deployment's `formOverrideGrants` (`specs/193-admin-form-extensions/`
 * `contracts/field-overrides.md` §4), as the admin-forms analysis reads them:
 * grants are per deployment, so `check:admin-forms` and `endora generate` judge
 * each deployment's package behaviours, and its grants' use, against the grants
 * of that deployment's own `divergence.ts` (R-13, issue #2098).
 *
 * Kept apart from `./admin-forms.ts` so the analysis does not import the
 * divergence readers, which import it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AdminFormsPopulation, FormsGrant } from './admin-forms.js';
import { readDivergenceDeclaration } from './divergence-artefacts.js';

/** A deployment's declaration file, beside its `modules/` (`deployment-declaration.md` §2). */
export const DIVERGENCE_DECLARATION_FILE = 'divergence.ts';

export interface DeploymentGrants {
  /** Whether the declaration file exists, so a host counts it among the files it read. */
  readonly read: boolean;
  /** Field-set id → grants. */
  readonly grants: Readonly<Record<string, readonly FormsGrant[]>>;
  /** A grant the reader could not read as literals — named, never read as "no grant". */
  readonly unreadable: readonly string[];
}

/**
 * The grants a declaration file writes, through the divergence report's own
 * reader. An absent file grants nothing; `display` is how a message names it.
 */
export function readDeploymentGrants(file: string, display: (path: string) => string = (path) => path): DeploymentGrants {
  if (!existsSync(file)) return { read: false, grants: {}, unreadable: [] };
  const where = display(file);
  const reading = readDivergenceDeclaration(readFileSync(file, 'utf8'), file);
  const grants: Record<string, FormsGrant[]> = {};
  for (const [setId, entries] of Object.entries(reading.declaration.formOverrideGrants ?? {})) {
    grants[setId] = entries.map((entry) => ({ moduleId: entry.moduleId, packageName: entry.packageName, where }));
  }
  const unreadable = reading.unresolved
    .filter((field) => field.startsWith('formOverrideGrants'))
    .map((field) => `${where}: ${field} — a grant this check cannot read without running it`);
  return { read: true, grants, unreadable };
}

/** One deployment's population with the grants of `<appsRoot>/<deployment>/divergence.ts` added. */
export function withDeploymentGrants(
  population: AdminFormsPopulation,
  appsRoot: string,
  deployment: string,
  display: (path: string) => string,
): AdminFormsPopulation {
  const declared = readDeploymentGrants(join(appsRoot, deployment, DIVERGENCE_DECLARATION_FILE), display);
  return {
    ...population,
    formOverrideGrants: declared.grants,
    unreadable: [...population.unreadable, ...declared.unreadable],
    files: population.files + (declared.read ? 1 : 0),
  };
}
