import { describe, expect, it } from 'vitest';

import { STOREFRONT_ENVIRONMENT_INPUTS } from '../../environment-inputs.mjs';

/**
 * The key the storefront seals its second-factor enrolment cookies with is its
 * own variable: a secret, read by the storefront alone, required in production,
 * and generable — two correct values are interchangeable, so `endora new
 * storefront` writes one into `.env` instead of asking for it.
 */
describe('STOREFRONT_COOKIE_SECRET', () => {
  it('is declared as a generable secret the storefront alone reads, required in production', () => {
    const input = STOREFRONT_ENVIRONMENT_INPUTS.find((entry) => entry.name === 'STOREFRONT_COOKIE_SECRET');
    expect(input).toBeDefined();
    expect(input!.secret).toBe(true);
    expect(input!.generable).toBe(true);
    expect(input!.consumers).toEqual(['storefront']);
    expect(input!.requirement).toEqual({ kind: 'requiredWhen', input: 'NODE_ENV', equals: 'production' });
    expect(input!.describes.en).toMatch(/second-factor/);
    expect(input!.describes.pl.length).toBeGreaterThan(0);
  });
});
