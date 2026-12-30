/**
 * CI check — a query builder over a tenant-scoped entity applies the entity
 * filters, or says why it does not. **Repository-scope host** over the analysis
 * in `@endora-commerce/cli/rules/query-builder-scope.js`, whose header states the
 * rule; `endora check` hosts the same analysis over one module package.
 *
 * Usage: `tsx scripts/check-query-builder-scope.ts`
 * Exit 0 = clean; exit 1 = a builder with neither the filters nor a reason, or a
 * reason nothing needs; exit 2 = nothing was read.
 */
/* eslint-disable no-console -- CLI check: stdout/stderr is the interface. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { ENTITY_DECORATOR_HINT, analyzeSource, walk } from '@endora-commerce/cli/rules/entity-tenant-classification.js';
import {
  PREFIX,
  checkQueryBuilderScope,
  classificationsOf,
  describeQueryBuilderFinding,
} from '@endora-commerce/cli/rules/query-builder-scope.js';

import { refuseVacuousModulePopulation } from './lib/module-population.js';
import { requireModuleLayout } from './lib/module-roots.js';
import { reportReadSize } from './lib/read-size.js';

export * from '@endora-commerce/cli/rules/query-builder-scope.js';

async function main(): Promise<void> {
  const layout = await requireModuleLayout(PREFIX);
  const files = layout.sourceRoots.flatMap((root) => walk(root));
  const coverage = await refuseVacuousModulePopulation({
    prefix: PREFIX,
    manifestIndexPath: layout.manifestIndexPath,
    files,
    moduleIdOf: layout.moduleIdOfPath,
  });
  const sources = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]));
  const classifications = classificationsOf(
    [...sources].flatMap(([file, text]) => (ENTITY_DECORATOR_HINT.test(text) ? analyzeSource(text, file) : [])),
  );
  if (classifications.size === 0) {
    console.error(`${PREFIX} no entity was found, so no query builder could be judged.`);
    process.exit(2);
  }

  const { sites, findings } = checkQueryBuilderScope({ sources, classifications });
  reportReadSize({ prefix: PREFIX, files: files.length, sites, coverage: [coverage] });
  console.log(`${PREFIX} violations=${findings.length}`);
  for (const found of findings) {
    console.error(`  - ${layout.displayOf(found.file)}:${found.line}  ${describeQueryBuilderFinding(found)}`);
  }
  process.exit(findings.length > 0 ? 1 : 0);
}

// CLI only — importing this module (the companion test does) must not scan.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
