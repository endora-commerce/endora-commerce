import { describe, expect, it } from 'vitest';
import { errorDetailsHint } from '../../lib/api/mutations';

/**
 * An error envelope's detail may carry its `path` alone (spec 202: `issue` is optional; the
 * visibility line refusal names `items.<i>` and nothing else). The hint the storefront appends to
 * a refusal's message names such a path without an `undefined` beside it.
 */
describe('errorDetailsHint', () => {
  it('names path and issue, and a path-only entry by its path alone', () => {
    expect(errorDetailsHint([{ path: 'email', issue: 'Invalid email' }, { path: 'items.0' }, { path: '' }])).toBe(
      'email: Invalid email; items.0; (root)',
    );
  });

  it('keeps the first three entries only', () => {
    expect(errorDetailsHint([{ path: 'a' }, { path: 'b' }, { path: 'c' }, { path: 'd' }])).toBe('a; b; c');
  });
});
