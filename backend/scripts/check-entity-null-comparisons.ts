/**
 * CI check — a nullable column of a loaded entity is not compared with `null`
 * alone (issue #3257). **Repository-scope host** over the analysis in
 * `@endora-commerce/cli/rules/entity-null-comparisons.js`, whose header states
 * the rule; `endora check` hosts the same analysis over one module package.
 *
 * It builds one TypeScript program over the files that compare with `null`, so
 * the workspace packages have to be built (`pnpm run build:packages`): a type
 * behind an unbuilt package is unknown, and the check exits 2 rather than call
 * a property clean that it could not look up.
 *
 * Usage: `tsx scripts/check-entity-null-comparisons.ts`
 * Exit 0 = clean; exit 1 = a comparison that never sees a NULL column;
 * exit 2 = nothing was read, or a compared property could not be typed.
 */
/* eslint-disable no-console -- CLI check: stdout/stderr is the interface. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  PREFIX,
  checkEntityNullComparisons,
  collectEntityNullSources,
  describeEntityNullComparison,
  readCompilerOptions,
} from '@endora-commerce/cli/rules/entity-null-comparisons.js';

import { refuseVacuousModulePopulation } from './lib/module-population.js';
import { requireModuleLayout } from './lib/module-roots.js';
import { reportReadSize } from './lib/read-size.js';

export * from '@endora-commerce/cli/rules/entity-null-comparisons.js';

async function main(): Promise<void> {
  const layout = await requireModuleLayout(PREFIX);
  const files = layout.sourceRoots.flatMap((root) => collectEntityNullSources(root));
  const coverage = await refuseVacuousModulePopulation({
    prefix: PREFIX,
    manifestIndexPath: layout.manifestIndexPath,
    files,
    moduleIdOf: layout.moduleIdOfPath,
  });

  const { sites, violations, unresolvedImports } = checkEntityNullComparisons({
    sources: new Map(files.map((file) => [file, readFileSync(file, 'utf8')])),
    options: readCompilerOptions(resolve(process.cwd(), '..', 'tsconfig.base.json')),
  });
  if (unresolvedImports.length > 0) {
    console.error(
      `${PREFIX} a compared property has no type, and these imports resolve to nothing: ` +
        `${unresolvedImports.join(', ')}. Run \`pnpm run build:packages\` first.`,
    );
    process.exit(2);
  }

  reportReadSize({ prefix: PREFIX, files: files.length, sites, coverage: [coverage] });
  console.log(`${PREFIX} violations=${violations.length}`);
  for (const found of violations) {
    console.error(`  - ${layout.displayOf(found.file)}:${found.line}  ${describeEntityNullComparison(found)}`);
  }
  process.exit(violations.length > 0 ? 1 : 0);
}

// CLI only — importing this module (the companion test does) must not scan.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
