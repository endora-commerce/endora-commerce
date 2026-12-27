import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Issue #3234 — the storefront's tests keep their own copy of the linear-time helper, because a
 * scaffolded shop has nothing beside `storefront/`. The code of the two is one code.
 */
const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), 'utf8');

/** Everything after the header comment, which says something else in each file. */
function codeOf(path: string): string {
  const text = read(path);
  const start = text.indexOf('/** How much longer');
  expect(start, path).toBeGreaterThan(0);
  return text.slice(start);
}

describe('the linear-time helper', () => {
  it('is the same code in the storefront’s tests as in contracts', () => {
    expect(codeOf('storefront/test/seo/linear-time.ts')).toBe(codeOf('packages/contracts/src/linear-time.cases.ts'));
  });
});
