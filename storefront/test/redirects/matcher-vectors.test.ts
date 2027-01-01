import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { matchRedirect, trailingSlashRedirect } from '@endora-commerce/contracts/url-redirect-matcher';
import { TRAILING_SLASH_VECTORS, matcherVectors } from '@endora-commerce/contracts/url-redirect-matcher.vectors';

/**
 * `specs/213-url-redirects/` T047 — the storefront runs the matcher's shared vectors
 * (`packages/contracts/src/url-redirect-matcher.vectors.ts`) through the subpath the middleware
 * imports, so the storefront, the backend and the contracts package cannot drift apart. It also
 * holds what the middleware bundle may pull in through that subpath and the map reader: nothing
 * that carries Zod (research R-2, R-18).
 */

describe('the shared matcher vectors, from the storefront', () => {
  it.each(matcherVectors().map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    const decision = matchRedirect(vector.map, vector.request) ?? (vector.lazy ? matchRedirect(vector.lazy, vector.request) : null);
    expect(decision).toEqual(vector.expected);
  });

  it.each(TRAILING_SLASH_VECTORS.map((v) => [`${v.pathname}${v.search}`, v] as const))('trailing slash %s', (_name, vector) => {
    expect(trailingSlashRedirect(vector.pathname, vector.search)).toEqual(vector.expected);
  });
});

describe('what the middleware bundle reaches through the redirect step', () => {
  const resolved = fileURLToPath(import.meta.resolve('@endora-commerce/contracts/url-redirect-matcher'));

  it('resolves the subpath to a built file that imports nothing', () => {
    const code = readFileSync(resolved, 'utf8');
    expect(code).toContain('function matchRedirect');
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/\brequire\(/);
    expect(code).not.toMatch(/['"]zod['"]/);
  });

  it.each(['lib/redirects/map-answer.ts', 'lib/redirects/redirect-map.ts', 'lib/redirects/telemetry.ts'])(
    '%s imports no validation library and no contracts barrel',
    (file) => {
      const code = readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8');
      expect(code).not.toMatch(/from ['"]zod['"]/);
      expect(code).not.toMatch(/from ['"]@endora-commerce\/contracts['"]/);
    },
  );
});
