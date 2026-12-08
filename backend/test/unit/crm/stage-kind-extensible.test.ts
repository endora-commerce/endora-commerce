import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { closedSets, readContractTree } from '../../../scripts/lib/contract-surface.js';

/**
 * `specs/203-quote-led-crm/` T004, research R-01 — the two new closed sets are born
 * `@extensible` in the grammar `check:release-intent` reads (D-302), so a later member is
 * licensed; the legacy sets keep three members and carry no marker.
 */
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const { sets, malformed } = closedSets(readContractTree(repoRoot));
const setOf = (alias: string) => [...sets.values()].find((set) => set.file === 'packages/contracts/src/crm.ts' && set.alias === alias);

describe('203 — the stage kind and cause markers parse (contract-surface.md § Closed sets)', () => {
  it('OpportunityStageKind: four members, unknown values read as closed', () => {
    expect(setOf('OpportunityStageKind')?.members).toEqual(['open', 'won', 'lost', 'closed']);
    expect(setOf('OpportunityStageKind')?.handling).toBe('treat it as closed, neither won nor lost');
  });

  it('OpportunityStageTransitionCause: four members, unknown values read as system', () => {
    expect(setOf('OpportunityStageTransitionCause')?.members).toEqual(['manual', 'order_status', 'system', 'quote_trigger']);
    expect(setOf('OpportunityStageTransitionCause')?.handling).toBe('treat it as system');
  });

  it('the legacy sets keep three members and no marker', () => {
    expect(setOf('OpportunityStatusKind')?.members).toEqual(['open', 'won', 'lost']);
    expect(setOf('OpportunityStatusKind')?.handling).toBeNull();
    expect(setOf('OpportunityClosedKind')?.members).toEqual(['won', 'lost']);
    expect(setOf('OpportunityTransitionCause')?.members).toEqual(['manual', 'order_status', 'system']);
    expect(setOf('OpportunityTransitionCause')?.handling).toBeNull();
  });

  it('no @extensible tag in crm.ts is malformed or off a closed set', () => {
    expect(malformed.filter((finding) => JSON.stringify(finding).includes('contracts/src/crm.ts'))).toEqual([]);
  });
});
