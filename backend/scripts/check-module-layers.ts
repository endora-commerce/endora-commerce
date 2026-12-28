/**
 * CI check — a module package's admin layer and its backend layer do not import
 * each other, and the neutral layer both may read stays neutral (issue #2745).
 * **Repository-scope host** over the relocated analysis.
 *
 * The rule lives in `@endora-commerce/cli/rules/module-layers.js`, and the
 * convention it holds is `specs/conventions/module-composition.md` § *Backend,
 * admin and the neutral layers*. This file supplies the population and
 * `endora check` supplies the one module a package declares.
 *
 * ## The population
 *
 * Every module the generated manifest index registers, read at its own
 * directory, tests included — a test is part of a `tsconfig` program like any
 * other file. A module whose directory is not a package (the platform-resident
 * lifecycle module) has no layers to cross; its files are walked for the shared
 * module-population floor and judged by nothing, so a moved module tree is
 * refused rather than reported clean (issue #215).
 *
 * The `read:` line's second author is each package's own `exports` map:
 * `judged-layers:<read>/<published>` counts the admin, backend and neutral
 * layers the packages publish against those the walk read a file of. It is
 * omitted, never `0/0`, over packages that publish none of them.
 *
 * Usage: `tsx scripts/check-module-layers.ts [--list]`
 * Exit 0 = no layer crosses; exit 1 = at least one does; exit 2 = the run could
 * not see what it judges — a module walk that came back short, no module
 * package described, no import site judged at all, or a published judged layer
 * the walk read nothing of.
 */
/* eslint-disable no-console -- CLI check: stdout/stderr is the interface. */
import { pathToFileURL } from 'node:url';

import {
  checkModuleLayers,
  describeModuleLayersPackage,
  displayPath,
  judgedLayersDeclared,
  PREFIX,
  REMEDIES,
  walkSources,
  type ModuleLayersPackage,
} from '@endora-commerce/cli/rules/module-layers.js';

import { refuseVacuousModulePopulation } from './lib/module-population.js';
import { requireModuleLayout } from './lib/module-roots.js';
import { reportReadSize } from './lib/read-size.js';

export * from '@endora-commerce/cli/rules/module-layers.js';

async function main(): Promise<void> {
  const listMode = process.argv.includes('--list');
  const layout = await requireModuleLayout(PREFIX);

  const packages: ModuleLayersPackage[] = [];
  const walked: string[] = [];
  for (const [, directory] of [...layout.moduleDirectories].sort(([a], [b]) => a.localeCompare(b))) {
    const described = describeModuleLayersPackage(directory);
    if (described === null) {
      // Not a package: no layers, but its files count towards the floor.
      walked.push(...walkSources(directory));
      continue;
    }
    packages.push(described);
    walked.push(...described.files);
  }

  const coverage = await refuseVacuousModulePopulation({
    prefix: PREFIX,
    manifestIndexPath: layout.manifestIndexPath,
    files: walked,
    moduleIdOf: layout.moduleIdOfPath,
  });

  if (packages.length === 0) {
    console.error(
      `${PREFIX} no registered module is a module package, so there is no admin or backend ` +
        'layer to judge — refusing to report a vacuous pass',
    );
    process.exit(2);
  }

  const result = checkModuleLayers(packages);
  const declared = packages.flatMap((pkg) => judgedLayersDeclared(pkg));

  if (listMode) {
    for (const pkg of packages) {
      const layers = judgedLayersDeclared(pkg).map((entry) => entry.slice(pkg.packageName.length + 1));
      console.log(`${pkg.moduleId.padEnd(28)} ${layers.length === 0 ? '(no judged layer)' : layers.join(', ')}`);
    }
    console.log('');
  }

  if (result.sitesJudged === 0) {
    console.error(
      `${PREFIX} ${String(packages.length)} module packages were read and not one import in an ` +
        'admin, backend or neutral layer was judged — refusing to report a vacuous pass',
    );
    process.exit(2);
  }

  // `read-size.ts` refuses a short `judged-layers` walk (exit 2) before a
  // verdict can be printed over layers this run never opened. The token is
  // omitted rather than printed `0/0` over packages that publish no judged
  // layer (`read-size.ts` refuses an expectation of zero as `no-expectation`);
  // the module floor and the judged-site refusal above still hold such a run.
  reportReadSize({
    prefix: PREFIX,
    files: walked.length,
    sites: result.sitesJudged,
    coverage: [
      coverage,
      ...(declared.length === 0
        ? []
        : [{ source: 'judged-layers', expected: declared.length, covered: result.layersRead.size }]),
    ],
  });
  console.log(
    `${PREFIX} packages=${String(packages.length)} judged layers=${String(result.layersRead.size)} ` +
      `import sites=${String(result.sitesJudged)} computed=${String(result.computedUnjudged)} ` +
      `findings=${String(result.findings.length)}`,
  );

  if (result.findings.length === 0) process.exit(0);

  const byPackage = new Map(packages.map((pkg) => [pkg.packageName, pkg] as const));
  const kinds = [...new Set(result.findings.map((finding) => finding.kind))].sort();
  for (const kind of kinds) {
    console.error(`\n[${kind}]\n${REMEDIES[kind]}\n`);
    for (const finding of result.findings.filter((candidate) => candidate.kind === kind)) {
      const pkg = byPackage.get(finding.packageName);
      const where = pkg === undefined ? finding.path : displayPath(pkg, finding.path);
      console.error(`  - ${finding.packageName}: ${where}:${String(finding.line)}\n      ${finding.detail}`);
    }
  }
  process.exit(1);
}

// CLI only — importing this module (the companion test does) must not scan.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
