import { describe, expect, it } from 'vitest';
import { quoteRequestPartiesSchema } from '@endora-commerce/contracts';
import { contactParty, contactStatus, organizationParty } from './party-projection.js';

/**
 * `specs/199-quote-request-parties/` T032 (FR-010, FR-015, US1-28; contracts/admin-api.md §6) — a
 * contact stays shown whatever became of the account, with its `status`; a stored Organization
 * deleted later stays named, with `deleted: true`. Each shape parses as the published schema.
 */
const BRANCH = '00000000-0000-4000-8000-000000000001';
const ROOT = '00000000-0000-4000-8000-0000000000a0';
const ELSEWHERE = '00000000-0000-4000-8000-0000000000e9';
const ACCOUNT = '00000000-0000-4000-8000-0000000000c1';
const GONE = new Date('2026-11-30T00:00:00.000Z');

const account = (overrides: Record<string, unknown> = {}) => ({
  id: ACCOUNT,
  firstName: 'Ewa',
  lastName: 'Nowak',
  email: 'ewa@example.test',
  organizationId: BRANCH,
  deletedAt: null,
  anonymizedAt: null,
  blockedAt: null,
  subtreeRollupEnabled: false,
  ...overrides,
});

const organization = (overrides: Record<string, unknown> = {}) => ({
  id: ROOT,
  name: 'Head',
  legalName: 'Head Sp. z o.o.',
  taxId: 'PL1234567890',
  isPersonal: false,
  deletedAt: null,
  ...overrides,
});

const contactSchema = quoteRequestPartiesSchema.shape.contact;
const branchSchema = quoteRequestPartiesSchema.shape.branch;

describe('contactStatus (FR-010)', () => {
  it.each([
    ['a live branch member', {}, 'active'],
    ['a head-office account holding roll-up', { organizationId: ROOT, subtreeRollupEnabled: true }, 'active'],
    ['a head-office account without roll-up', { organizationId: ROOT }, 'active'],
    ['a deleted account', { deletedAt: GONE }, 'inactive'],
    ['an anonymised account', { anonymizedAt: GONE }, 'inactive'],
    ['a blocked account', { blockedAt: GONE }, 'blocked'],
    ['an account that left for another Organization', { organizationId: ELSEWHERE }, 'left'],
  ] as const)('%s is %s', (_why, overrides, status) => {
    expect(contactStatus(account(overrides), BRANCH, ROOT)).toBe(status);
  });
});

describe('contactParty — serialised as the published contact', () => {
  it('a branch member: role branch, active, the full name', () => {
    const contact = contactParty(account(), BRANCH, ROOT);
    expect(contactSchema.parse(contact)).toEqual({
      customerAccountId: ACCOUNT,
      name: 'Ewa Nowak',
      email: 'ewa@example.test',
      organizationId: BRANCH,
      role: 'branch',
      status: 'active',
    });
  });

  it('a head-office account: role head_office', () => {
    expect(contactParty(account({ organizationId: ROOT, subtreeRollupEnabled: true }), BRANCH, ROOT)).toMatchObject({
      role: 'head_office',
      status: 'active',
    });
  });

  it('a deleted, nameless account is still shown, marked inactive, with a null name', () => {
    const contact = contactParty(account({ firstName: '', lastName: '', deletedAt: GONE }), BRANCH, ROOT);
    expect(contactSchema.parse(contact)).toMatchObject({ name: null, status: 'inactive', email: 'ewa@example.test' });
  });

  it('an account that left: status left, and no role — it is an account of neither (fix round item 11)', () => {
    expect(contactParty(account({ organizationId: ELSEWHERE }), BRANCH, ROOT)).toMatchObject({ role: null, status: 'left' });
  });
});

describe('organizationParty (FR-015, US1-28) — serialised as the published branch', () => {
  it('a live Organization: its legal name, its tax ID, deleted false', () => {
    const party = organizationParty(organization());
    expect(branchSchema.parse({ ...party, address: null })).toEqual({
      organizationId: ROOT,
      name: 'Head Sp. z o.o.',
      taxId: 'PL1234567890',
      address: null,
      deleted: false,
    });
  });

  it('an Organization deleted after it was stored stays named, deleted true', () => {
    expect(organizationParty(organization({ deletedAt: GONE }))).toMatchObject({ name: 'Head Sp. z o.o.', deleted: true });
  });

  it('a personal Organization has no tax ID; no legal name falls back to the name', () => {
    expect(organizationParty(organization({ isPersonal: true, legalName: null }))).toMatchObject({ name: 'Head', taxId: null });
  });
});
