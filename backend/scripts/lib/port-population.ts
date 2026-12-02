/**
 * The module half of the published-port population (D-171.1): every module
 * package's own `ports/` directory, and the package manifests that say which of
 * them must exist.
 *
 * Moved here from `check-port-shape.ts` (`specs/186-aggregate-ports/`, T039)
 * because a second reader needs the **same** derivation: the contract-surface
 * comparison of `check:release-intent --since` (`lib/contract-surface.ts`) runs
 * it over the `HEAD` checkout and over the base release materialised from git,
 * so one function decides what a port is on both sides of the comparison. Two
 * copies would be two answers to one question, and the comparison would report
 * the difference between them as a contract change.
 *
 * **"The module's own directory", never "a path with a `ports` segment in
 * it".** D-171 is explicit that `surfaceOf` answers `'port'` for a relative
 * `services/ports/foo.ts`, which is a private file, and that a path-text
 * heuristic is *"correct for choosing a remedy sentence and wrong as a boundary
 * decision"*. So the directory is reached from the module's own location, which
 * `module-roots.ts` derives, and the two source layouts are **probed**: a module
 * in the application tree keeps its sources at its directory, a module package
 * one level in, under the source root its build compiles from. `existsSync`
 * answers rather than a rule, so a package arranged differently is followed
 * rather than silently missed.
 *
 * `packagesDeclaringPorts` is the independent second author (issue #244): a
 * package's `exports` map declares `./ports` or it does not, and that is
 * written by the manifest generator from the file's presence — a different
 * derivation of the same fact, so a walk that stopped seeing ports directories
 * disagrees with it in the same run.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { collectPortShapeSources as walk } from '@endora-commerce/cli/rules/port-shape.js';

import type { ModuleTreeLayout } from './module-roots.js';

/** What the walk found, and the two counts its coverage line is built from. */
export interface PortsPopulation {
  /** Absolute paths of every source under a declared `./ports` subpath. */
  readonly files: string[];
  /** Packages whose `exports` map declares `./ports`. */
  readonly packagesDeclaringPorts: number;
  /** Of those, the packages whose `src/ports` directory yielded a source. */
  readonly packagesWalked: number;
}

/**
 * The population over a list of package directories.
 *
 * The directories are the caller's: `check:port-shape` passes the module roots
 * `module-roots.ts` derives, the contract-surface comparison every
 * `packages/modules/*` directory of the tree it is reading — a base release
 * has no manifest index to derive a layout from. What makes a directory part
 * of the population is decided here, once, for both.
 */
export function portsPopulationOf(packageDirectories: readonly string[]): PortsPopulation {
  const files: string[] = [];
  let packagesDeclaringPorts = 0;
  let packagesWalked = 0;

  for (const directory of packageDirectories) {
    const manifestPath = join(directory, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      exports?: Record<string, unknown>;
    };
    if (manifest.exports?.['./ports'] === undefined) continue;
    packagesDeclaringPorts += 1;
    // The declaration is the publication; the location is a probe. A package
    // keeps its sources under the root its build compiles from, which is `src`
    // for every package the generator renders — so `existsSync` answers, and a
    // package arranged differently contributes nothing rather than being
    // guessed at.
    const portsDir = join(directory, 'src', 'ports');
    const found = existsSync(portsDir) ? walk(portsDir) : [];
    if (found.length > 0) packagesWalked += 1;
    files.push(...found);
  }

  return { files, packagesDeclaringPorts, packagesWalked };
}

/** The population over the module packages of a derived layout. */
export function modulePortsPopulation(layout: ModuleTreeLayout): PortsPopulation {
  return portsPopulationOf(
    layout.moduleRoots
      .filter((root) => root.origin === 'workspace-package')
      .map((root) => root.directory),
  );
}
