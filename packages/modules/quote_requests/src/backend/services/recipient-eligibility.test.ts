import { describe, expect, it } from 'vitest';
import type { CustomerAccountRecord } from '@endora-commerce/contracts';
import { recipientEligibility } from './recipient-eligibility.js';

/**
 * `specs/199-quote-request-parties/` T014 (research R-05, FR-004, FR-004b, PQ-1 = A) — who may
 * receive a quote: a live member of the branch, or a live member of the root of the branch's tree
 * who holds roll-up. Nobody from an Organization between them.
 */
const ROOT = '00000000-0000-4000-8000-0000000000a0';
const REGION = '00000000-0000-4000-8000-0000000000a1';
const BRANCH = '00000000-0000-4000-8000-0000000000a2';
const OTHER_BRANCH = '00000000-0000-4000-8000-0000000000a3';

const account = (overrides: Partial<CustomerAccountRecord> = {}) =>
  ({
    id: 'c',
    organizationId: BRANCH,
    deletedAt: null,
    anonymizedAt: null,
    blockedAt: null,
    subtreeRollupEnabled: false,
    ...overrides,
  }) as CustomerAccountRecord;

describe('recipientEligibility (research R-05)', () => {
  it('a live member of the branch is eligible', () => {
    expect(recipientEligibility(account(), BRANCH, ROOT)).toBe('eligible');
  });

  it('a live member of the root holding roll-up is eligible (FR-004b)', () => {
    expect(recipientEligibility(account({ organizationId: ROOT, subtreeRollupEnabled: true }), BRANCH, ROOT)).toBe(
      'eligible',
    );
  });

  it('a member of the root without roll-up → no_rollup', () => {
    expect(recipientEligibility(account({ organizationId: ROOT }), BRANCH, ROOT)).toBe('no_rollup');
  });

  it('an account gone, or one that left the root → not_member (R3-R2)', () => {
    expect(recipientEligibility(null, BRANCH, ROOT)).toBe('not_member');
    expect(
      recipientEligibility(account({ organizationId: OTHER_BRANCH, subtreeRollupEnabled: true }), BRANCH, ROOT),
    ).toBe('not_member');
  });

  it('deleted or anonymised → inactive; blocked → blocked', () => {
    expect(recipientEligibility(account({ deletedAt: new Date() }), BRANCH, ROOT)).toBe('inactive');
    expect(recipientEligibility(account({ anonymizedAt: new Date() }), BRANCH, ROOT)).toBe('inactive');
    expect(recipientEligibility(account({ blockedAt: new Date() }), BRANCH, ROOT)).toBe('blocked');
    expect(
      recipientEligibility(account({ organizationId: ROOT, subtreeRollupEnabled: true, blockedAt: new Date() }), BRANCH, ROOT),
    ).toBe('blocked');
  });

  it('a member of another branch → not_member', () => {
    expect(recipientEligibility(account({ organizationId: OTHER_BRANCH }), BRANCH, ROOT)).toBe('not_member');
  });

  it('a roll-up account of an intermediate Organization → not_member (PQ-1)', () => {
    expect(recipientEligibility(account({ organizationId: REGION, subtreeRollupEnabled: true }), BRANCH, ROOT)).toBe(
      'not_member',
    );
  });

  it('on a root quote the root member is a branch member, roll-up or not', () => {
    expect(recipientEligibility(account({ organizationId: ROOT }), ROOT, ROOT)).toBe('eligible');
  });

  it('a deleted member of the root without roll-up → inactive, not no_rollup (QA M6)', () => {
    expect(recipientEligibility(account({ organizationId: ROOT, deletedAt: new Date() }), BRANCH, ROOT)).toBe('inactive');
    expect(recipientEligibility(account({ organizationId: ROOT, anonymizedAt: new Date() }), BRANCH, ROOT)).toBe('inactive');
  });
});
