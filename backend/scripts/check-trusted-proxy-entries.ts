/**
 * CI check — this repository's entry points leave the trusted-proxy setting to
 * the platform. **Repository-scope host** over the relocated analysis.
 *
 * `buildServer` reads `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES` itself;
 * an entry that passes `trustedProxy`, or hands Fastify a `trustProxy`,
 * replaces the operator's setting. The rule lives in
 * `@endora-commerce/cli/rules/trusted-proxy-entries.js`, which `endora upgrade`
 * also runs over an instance's entries. The forwarding specifier is **bare**,
 * never a path into `dist`.
 *
 * Population: every source under `backend/src/`; the backend member's own
 * `start` and `worker` scripts are the independent count of entries it must
 * have reached. A walk that reached fewer, or scripts that name none, is a
 * vacuous pass and the read-size reporter refuses it with exit 2.
 *
 * Usage: `tsx scripts/check-trusted-proxy-entries.ts`
 * Exit 0 = clean; exit 1 = an entry sets the value; exit 2 = the walk did not
 * reach the entries the scripts name.
 */
/* eslint-disable no-console -- CLI check: stdout/stderr is the interface. */
import { relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { analyzeEntries, remedyFor } from '@endora-commerce/cli/rules/trusted-proxy-entries.js';

import { reportReadSize } from './lib/read-size.js';

export * from '@endora-commerce/cli/rules/trusted-proxy-entries.js';

const PREFIX = '[trusted-proxy-entries]';
const BACKEND_ROOT = fileURLToPath(new URL('../', import.meta.url));

function main(): void {
  const result = analyzeEntries(BACKEND_ROOT);
  if (result.uncovered.length > 0) {
    console.error(
      `${PREFIX} the backend member's scripts name ${result.uncovered.map((e) => `src/${e}`).join(', ')}, ` +
        'and the walk found no `buildServer` call there.',
    );
  }
  reportReadSize({
    prefix: PREFIX,
    files: result.files,
    sites: result.sites,
    coverage: [{ source: 'package-scripts', expected: result.expected, covered: result.covered }],
  });
  console.log(`${PREFIX} entries=${result.covered} findings=${result.findings.length}`);

  if (result.findings.length > 0) {
    console.error('\nEntry points that set the trusted-proxy value themselves:');
    for (const finding of result.findings) {
      console.error(
        `  - ${relative(BACKEND_ROOT, finding.file)}:${finding.line} \`${finding.property}\` — ${remedyFor(finding)}`,
      );
    }
  }
  process.exit(result.findings.length === 0 ? 0 : 1);
}

// Run as CLI only — importing this module (e.g. from a unit test) must not
// trigger the scan + process.exit.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
