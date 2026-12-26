import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { taxIdProblem } from '@endora-commerce/contracts';
import { acceptancePolishTaxId } from '../../../scripts/acceptance/instance-tax-id.js';

/**
 * Review of #3335 — the instance acceptance registers Organizations with Polish tax ids, and since
 * issue #3292 the backend refuses one whose last digit does not match. Every probe takes its id
 * from this one helper.
 */
describe('acceptancePolishTaxId', () => {
  it('gives a PL tax id whose last digit matches, for any seed', () => {
    for (const seed of ['', 'a', '1234567891', 'kept-123456789', 'a17-one-deadbeef', 'veto-987654321']) {
      const taxId = acceptancePolishTaxId(seed);
      expect(taxId).toMatch(/^PL\d{10}$/);
      expect(taxIdProblem({ taxId, country: 'PL' })).toBeNull();
    }
  });

  it('is the same id for the same seed and a different one for another', () => {
    expect(acceptancePolishTaxId('one-run')).toBe(acceptancePolishTaxId('one-run'));
    const ids = new Set(Array.from({ length: 500 }, (_, i) => acceptancePolishTaxId(`run-${i}`)));
    expect(ids.size).toBe(500);
  });
});

describe('the instance probes', () => {
  it.each(['instance-probe.ts', 'instance-actor-scope.ts'])('%s registers with the helper’s ids, never a hand-built one', (file) => {
    const source = readFileSync(new URL(`../../../scripts/acceptance/${file}`, import.meta.url), 'utf8');
    expect(source).toContain('acceptancePolishTaxId(');
    expect(source).not.toMatch(/`PL\$\{/);
    expect(source).not.toMatch(/taxId: `A17/);
  });
});
