import { describe, expect, it } from 'vitest';

import { sanitiseNext } from '../../lib/auth/next-path';
import { storefrontPathOrDefault } from '../../lib/auth/federated-sign-in-routes';

/**
 * Where a sign-in sends the visitor afterwards. The value arrives from the
 * address bar (`?next=`) or a hidden form field, already decoded once by the
 * framework, so every case below is written as the helper receives it. A value
 * that would leave the shop's own origin — directly, or once a browser strips
 * the characters it ignores in a URL — falls back.
 */
const KEPT: ReadonlyArray<readonly [string, string]> = [
  ['a plain account path', '/account'],
  ['a nested path', '/account/orders/123'],
  ['a language-prefixed path', '/pl/account'],
  ['a query string', '/search?q=red&page=2'],
  ['an encoded space inside the query', '/search?q=red%20shoes'],
  ['a fragment', '/account#orders'],
  ['a colon inside the path', '/products/a:b'],
  ['a path segment named like a scheme', '/javascript:alert(1)'],
];

const REFUSED: ReadonlyArray<readonly [string, string]> = [
  ['protocol-relative', '//evil.com'],
  ['protocol-relative with a path', '//evil.com/account'],
  ['a backslash after the slash', '/\\evil.com'],
  ['a backslash later in the path', '/account\\..\\evil'],
  ['a tab between the slashes', '/\t/evil.com'],
  ['a newline between the slashes', '/\n/evil.com'],
  ['a carriage return between the slashes', '/\r/evil.com'],
  ['a NUL character', '/\u0000/evil.com'],
  ['a DEL character', '/\u007f/evil.com'],
  ['an encoded tab between the slashes', '/%09/evil.com'],
  ['an encoded newline between the slashes', '/%0a/evil.com'],
  ['an encoded carriage return between the slashes', '/%0D/evil.com'],
  ['a double-encoded tab between the slashes', '/%2509/evil.com'],
  ['an encoded slash after the slash', '/%2F/evil.com'],
  ['an encoded slash in second place', '/%2fevil.com'],
  ['an encoded backslash after the slash', '/%5Cevil.com'],
  ['a double-encoded backslash', '/%255Cevil.com'],
  ['a space after the slash', '/ /evil.com'],
  ['a leading space', ' /account'],
  ['a trailing space', '/account '],
  ['an encoded space in the path', '/%20/evil.com'],
  ['a non-breaking space', '/ /evil.com'],
  ['an encoded non-breaking space', '/%C2%A0/evil.com'],
  ['a line separator', '/ /evil.com'],
  ['an absolute https URL', 'https://evil.com'],
  ['an absolute URL with a mixed-case scheme', 'HTTPS://evil.com/account'],
  ['a javascript: URL', 'javascript:alert(1)'],
  ['a javascript: URL with a leading space', ' javascript:alert(1)'],
  ['a javascript: URL with a tab inside the scheme', 'java\tscript:alert(1)'],
  ['a data: URL', 'data:text/html,hello'],
  ['a relative path without a leading slash', 'account'],
  ['a bare host', 'evil.com'],
  ['a malformed percent escape', '/%E0%A4%A'],
  ['an empty string', ''],
  ['a value too long to be a path', `/${'a'.repeat(2048)}`],
];

describe('sanitiseNext', () => {
  it.each(KEPT)('keeps %s', (_label, value) => {
    expect(sanitiseNext(value)).toBe(value);
  });

  it.each(REFUSED)('falls back for %s', (_label, value) => {
    expect(sanitiseNext(value)).toBe('/account');
  });

  it('falls back for a missing value', () => {
    expect(sanitiseNext(undefined)).toBe('/account');
    expect(sanitiseNext(null)).toBe('/account');
  });

  it('falls back to the fallback the caller names', () => {
    expect(sanitiseNext('/%09/evil.com', '/')).toBe('/');
  });
});

describe('storefrontPathOrDefault (the federated sign-in hand-off) follows the same rule', () => {
  it.each(KEPT)('keeps %s', (_label, value) => {
    expect(storefrontPathOrDefault(value)).toBe(value);
  });

  it.each(REFUSED)('falls back for %s', (_label, value) => {
    expect(storefrontPathOrDefault(value)).toBe('/account');
  });
});
