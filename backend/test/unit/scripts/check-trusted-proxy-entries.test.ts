import { fileURLToPath } from 'node:url';

import { parseTrustedProxy, type TrustedProxy } from '@endora-commerce/platform/composition';
import { describe, expect, it } from 'vitest';

import {
  analyzeEntries,
  analyzeEntrySource,
} from '../../../scripts/check-trusted-proxy-entries.js';

/**
 * `check:trusted-proxy-entries` over this repository's backend member.
 *
 * The platform reads `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES` where the
 * server is built, so an entry point passes nothing for them. The shapes the
 * analysis refuses are enumerated beside it, in
 * `packages/cli/src/rules/trusted-proxy-entries.test.ts`; this file holds the
 * host: it reads the real tree, and the real tree is clean.
 */

const BACKEND_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

describe('check:trusted-proxy-entries', () => {
  it('goes red on an entry that passes its own value', () => {
    const source =
      "import { buildServer } from '@endora-commerce/platform/composition';\n" +
      "await buildServer({ sessionCookieSecret: 'x', openApi: { title: '', version: '', serverUrl: '' }, trustedProxy: 1 });\n";
    expect(analyzeEntrySource(source, '/repo/backend/src/index.ts').findings).toHaveLength(1);
  });

  it('reports the shape an entry that parsed the variables itself had, while the parse still exists for it', () => {
    // `parseTrustedProxy` stays on `./composition` so an entry written against an
    // earlier release — this repository's own `backend/src/index.ts` was one —
    // still compiles after the upgrade. What it computes is exactly what
    // `buildServer` now reads, which is why passing it on is redundant and is
    // reported rather than refused at compile time.
    const parsed: TrustedProxy | undefined = parseTrustedProxy({ hops: '1' });
    expect(parsed).toBe(1);
    const source =
      "import { buildServer, parseTrustedProxy } from '@endora-commerce/platform/composition';\n" +
      "const trustedProxy = parseTrustedProxy({ hops: process.env['TRUSTED_PROXY_HOPS'] });\n" +
      "await buildServer({ sessionCookieSecret: 'x', openApi: { title: '', version: '', serverUrl: '' }, ...(trustedProxy === undefined ? {} : { trustedProxy }) });\n";
    expect(analyzeEntrySource(source, '/repo/backend/src/index.ts').findings).toHaveLength(1);
  });

  it('reads both entries the backend member\'s scripts run, and finds nothing in them', () => {
    const result = analyzeEntries(BACKEND_ROOT);
    expect(result.expected).toBe(2);
    expect(result.covered).toBe(2);
    expect(result.sites).toBeGreaterThanOrEqual(2);
    expect(result.files).toBeGreaterThan(2);
    expect(result.findings.map((finding) => `${finding.file}:${finding.line}`)).toEqual([]);
  });
});
