import { describe, expect, it } from 'vitest';
import type { LinkedPayer } from '@endora-commerce/contracts';
import { payerCandidates } from './payer-candidates.js';

/**
 * `specs/199-quote-request-parties/` T013 (research R-02, contracts/payer-candidates.md §2) —
 * who may pay for a quote: the linked payers, the root of the branch's tree, the branch itself;
 * never an Organization between the branch and the root (PQ-1 = A).
 */
const ROOT = '00000000-0000-4000-8000-0000000000a0';
const REGION = '00000000-0000-4000-8000-0000000000a1';
const BRANCH = '00000000-0000-4000-8000-0000000000a2';
const PAYER_1 = '00000000-0000-4000-8000-0000000000b1';
const PAYER_2 = '00000000-0000-4000-8000-0000000000b2';

function link(payerOrganizationId: string, overrides: Partial<LinkedPayer> = {}): LinkedPayer {
  return {
    linkId: `link-${payerOrganizationId.slice(-2)}`,
    payerOrganizationId,
    billingAddressIds: [],
    addressScope: 'all',
    ...overrides,
  };
}

describe('payerCandidates (research R-02)', () => {
  it('a branch with no tree and no link pays for itself (US1-2)', () => {
    expect(payerCandidates({ branchId: BRANCH, rootId: BRANCH, linked: [] })).toEqual({
      candidates: [{ organizationId: BRANCH, kind: 'self' }],
      preset: BRANCH,
    });
  });

  it('a branch under a root: the root is preset, the branch is the alternative (US1-1)', () => {
    expect(payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [] })).toEqual({
      candidates: [
        { organizationId: ROOT, kind: 'root' },
        { organizationId: BRANCH, kind: 'self' },
      ],
      preset: ROOT,
    });
  });

  it('one linked payer is listed first and preset (US1-3)', () => {
    const result = payerCandidates({
      branchId: BRANCH,
      rootId: ROOT,
      linked: [link(PAYER_1, { addressScope: 'one', billingAddressIds: ['addr-1'] })],
    });
    expect(result.candidates).toEqual([
      { organizationId: PAYER_1, kind: 'linked', billingAddressIds: ['addr-1'], addressScope: 'one' },
      { organizationId: ROOT, kind: 'root' },
      { organizationId: BRANCH, kind: 'self' },
    ]);
    expect(result.preset).toBe(PAYER_1);
  });

  it('two linked payers: both listed in link order, nothing preset (US1-3a)', () => {
    const result = payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [link(PAYER_2), link(PAYER_1)] });
    expect(result.candidates.map((c) => [c.organizationId, c.kind])).toEqual([
      [PAYER_2, 'linked'],
      [PAYER_1, 'linked'],
      [ROOT, 'root'],
      [BRANCH, 'self'],
    ]);
    expect(result.preset).toBeNull();
  });

  it('a root that is also the linked payer is listed once, as linked', () => {
    const result = payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [link(ROOT)] });
    expect(result.candidates.map((c) => [c.organizationId, c.kind])).toEqual([
      [ROOT, 'linked'],
      [BRANCH, 'self'],
    ]);
    expect(result.preset).toBe(ROOT);
  });

  it('the root as buyer pays for itself: it is self, not root', () => {
    expect(payerCandidates({ branchId: ROOT, rootId: ROOT, linked: [] })).toEqual({
      candidates: [{ organizationId: ROOT, kind: 'self' }],
      preset: ROOT,
    });
  });

  it('head office → region → branch: the region is never a candidate (US1-31, PQ-1)', () => {
    const result = payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [] });
    expect(result.candidates.map((c) => c.organizationId)).not.toContain(REGION);
    expect(result.candidates.map((c) => c.organizationId)).toEqual([ROOT, BRANCH]);
  });

  it('related_payers absent (linked: []) leaves root and self (FR-014)', () => {
    const result = payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [] });
    expect(result.candidates.map((c) => c.kind)).toEqual(['root', 'self']);
    expect(result.preset).toBe(ROOT);
  });

  it('a link whose payer is the branch itself: the branch is listed once, as linked, and preset (QA M4)', () => {
    expect(payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [link(BRANCH)] })).toEqual({
      candidates: [
        { organizationId: BRANCH, kind: 'linked', billingAddressIds: [], addressScope: 'all' },
        { organizationId: ROOT, kind: 'root' },
      ],
      preset: BRANCH,
    });
  });

  it('a single link whose payer is the root: the root is listed once, as linked, and preset (QA M4)', () => {
    expect(payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [link(ROOT)] })).toEqual({
      candidates: [
        { organizationId: ROOT, kind: 'linked', billingAddressIds: [], addressScope: 'all' },
        { organizationId: BRANCH, kind: 'self' },
      ],
      preset: ROOT,
    });
  });

  it('two links to the same payer count as one: that payer is listed once and preset (PR B, review nit)', () => {
    expect(payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [link(PAYER_1), link(PAYER_1)] })).toEqual({
      candidates: [
        { organizationId: PAYER_1, kind: 'linked', billingAddressIds: [], addressScope: 'all' },
        { organizationId: ROOT, kind: 'root' },
        { organizationId: BRANCH, kind: 'self' },
      ],
      preset: PAYER_1,
    });
  });

  it('two distinct payers behind three links still preset nothing', () => {
    expect(payerCandidates({ branchId: BRANCH, rootId: ROOT, linked: [link(PAYER_1), link(PAYER_2), link(PAYER_1)] }).preset).toBeNull();
  });
});
