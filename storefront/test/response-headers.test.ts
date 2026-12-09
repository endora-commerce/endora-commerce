import { describe, expect, it } from 'vitest';

/**
 * The headers every storefront response carries, from `next.config.js`.
 *
 * They are static configuration on purpose: a per-request nonce would make
 * every page render on demand, and catalogue pages stay statically renderable
 * and cacheable (Principle VII). So the enforced content policy holds only
 * what needs no nonce, and the full policy is sent report-only, for an
 * operator to read before enforcing it.
 */

type Rule = { source: string; headers: Array<{ key: string; value: string }> };

const { default: config } = (await import('../next.config.js')) as { default: { headers: () => Promise<Rule[]> } };
const rules = await config.headers();
const catchAll = Object.fromEntries((rules.find((r) => r.source === '/:path*')?.headers ?? []).map((h) => [h.key, h.value]));

function policy(value: string | undefined): ReadonlyMap<string, readonly string[]> {
  return new Map(
    (value ?? '')
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((parts) => parts[0] !== '')
      .map(([directive, ...sources]) => [directive!, sources] as const),
  );
}

describe('every storefront response', () => {
  it('refuses to be shown inside another site\'s frame', () => {
    expect(policy(catchAll['Content-Security-Policy']).get('frame-ancestors')).toEqual(["'none'"]);
    expect(catchAll['X-Frame-Options']).toBe('DENY');
  });

  it('enforces the directives that need no per-request nonce, and no script or style rule', () => {
    const enforced = policy(catchAll['Content-Security-Policy']);
    expect(enforced.get('base-uri')).toEqual(["'self'"]);
    expect(enforced.get('object-src')).toEqual(["'none'"]);
    expect(enforced.has('script-src')).toBe(false);
    expect(enforced.has('default-src')).toBe(false);
  });

  it('sends nosniff and a referrer policy', () => {
    expect(catchAll['X-Content-Type-Options']).toBe('nosniff');
    expect(catchAll['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
  });

  it('reports, without enforcing, a full policy that names the API origin it was built against', () => {
    const reported = policy(catchAll['Content-Security-Policy-Report-Only']);
    expect(reported.get('default-src')).toEqual(["'self'"]);
    expect(reported.get('script-src')).toEqual(expect.arrayContaining(["'self'"]));
    expect(reported.get('connect-src')).toEqual(expect.arrayContaining(["'self'", 'http://api.test']));
    expect(reported.get('img-src')).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:', 'https:', 'http://api.test']));
    expect(reported.get('frame-ancestors')).toEqual(["'none'"]);
    expect(reported.get('object-src')).toEqual(["'none'"]);
  });

  it('admits the analytics hosts the storefront itself loads, so they are not reported', () => {
    const reported = policy(catchAll['Content-Security-Policy-Report-Only']);
    expect(reported.get('script-src')).toContain('https://www.googletagmanager.com');
    expect(reported.get('style-src')).toContain('https://fonts.googleapis.com');
    expect(reported.get('font-src')).toContain('https://fonts.gstatic.com');
  });

  it('uses no nonce, so pages stay statically renderable', () => {
    for (const rule of rules) {
      for (const { value } of rule.headers) expect(value).not.toMatch(/'nonce-/);
    }
  });
});
