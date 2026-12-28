import { describe, expect, it } from 'vitest';
import type { AddressRecord, CustomerAccountRecord, LinkedPayer, OrganizationRecord } from '@endora-commerce/contracts';
import { PartyCandidatesService, rootIdOf, type PartyCandidatesDeps } from './party-candidates-service.js';

/**
 * `specs/199-quote-request-parties/` T020 (research R-02, R-05, contracts/admin-api.md §2,
 * PQ-3 = A) — the parties a quote may have, composed from port doubles: the root (from the
 * branch's path), the linked payers, each candidate's address (FR-006) and the contacts of the
 * branch and the root with their eligibility. Out-of-scope Organizations are read under system
 * scope, and only the contract's fields are answered.
 */
const ROOT = '00000000-0000-4000-8000-0000000000a0';
const REGION = '00000000-0000-4000-8000-0000000000a1';
const BRANCH = '00000000-0000-4000-8000-0000000000a2';
const PAYER = '00000000-0000-4000-8000-0000000000b1';
const CHANNEL = '00000000-0000-4000-8000-0000000000d1';
const NOW = new Date('2026-12-02T12:00:00.000Z');

function org(id: string, over: Partial<OrganizationRecord> = {}): OrganizationRecord {
  return {
    id,
    name: `Org ${id.slice(-2)}`,
    legalName: null,
    taxId: `PL00000000${id.slice(-2)}`,
    isPersonal: false,
    parentId: null,
    path: `/${id}/`,
    deletedAt: null,
    ...over,
  } as OrganizationRecord;
}

const ORGS: Record<string, OrganizationRecord> = {
  [ROOT]: org(ROOT, { name: 'Head office' }),
  [REGION]: org(REGION, { parentId: ROOT, path: `/${ROOT}/${REGION}/` }),
  [BRANCH]: org(BRANCH, { name: 'Branch', parentId: REGION, path: `/${ROOT}/${REGION}/${BRANCH}/`, taxId: null }),
  [PAYER]: org(PAYER, { name: 'Payer', legalName: 'Payer SA' }),
};

function address(id: string, organizationId: string, over: Partial<AddressRecord> = {}): AddressRecord {
  return {
    id,
    organizationId,
    kind: 'billing',
    recipientName: `Billing ${id}`,
    street: 'Street 1',
    city: 'City',
    postalCode: '00-001',
    country: 'PL',
    phone: null,
    isDefault: false,
    deletedAt: null,
    ...over,
  } as AddressRecord;
}

function account(id: string, organizationId: string, over: Partial<CustomerAccountRecord> = {}): CustomerAccountRecord {
  return {
    id,
    organizationId,
    email: `${id.slice(-2)}@example.test`,
    firstName: 'Ann',
    lastName: id.slice(-2),
    deletedAt: null,
    anonymizedAt: null,
    blockedAt: null,
    subtreeRollupEnabled: false,
    ...over,
  } as CustomerAccountRecord;
}

function harness(options: { linked?: LinkedPayer[]; accounts?: CustomerAccountRecord[] } = {}) {
  const scopes: string[] = [];
  const asked: Array<{ buyer: string; salesChannelId: string | null }> = [];
  let inScope = false;
  const guard = <T>(value: T): T => {
    if (!inScope) throw new Error('read outside the system scope');
    return value;
  };
  const accounts = options.accounts ?? [
    account('00000000-0000-4000-8000-0000000000c1', BRANCH),
    account('00000000-0000-4000-8000-0000000000c2', ROOT, { subtreeRollupEnabled: true }),
    account('00000000-0000-4000-8000-0000000000c3', ROOT),
    account('00000000-0000-4000-8000-0000000000c4', BRANCH, { blockedAt: NOW }),
    account('00000000-0000-4000-8000-0000000000c5', BRANCH, { deletedAt: NOW }),
    account('00000000-0000-4000-8000-0000000000c6', REGION, { subtreeRollupEnabled: true }),
  ];
  const deps: PartyCandidatesDeps = {
    organizations: {
      findById: async (id) => guard(ORGS[id] ?? null) as never,
      findByIds: async (ids) => guard(ids.map((id) => ORGS[id]).filter((o) => o !== undefined)) as never,
    },
    linkedPayers: async (buyer, opts) => {
      asked.push({ buyer, salesChannelId: opts.salesChannelId });
      return options.linked ?? [];
    },
    addresses: {
      findByIds: async (organizationId, ids) =>
        guard([address('one', PAYER), address('two', PAYER)].filter((a) => a.organizationId === organizationId && ids.includes(a.id))),
      findDefault: async (organizationId) => guard(organizationId === BRANCH ? null : address(`default-${organizationId.slice(-2)}`, organizationId, { isDefault: true })),
    },
    customerAccounts: {
      listByOrganization: async (organizationId) => guard(accounts.filter((a) => a.organizationId === organizationId)),
      findById: async (id) => guard(accounts.find((a) => a.id === id) ?? null),
    },
    systemScope: async (reason, fn) => {
      scopes.push(reason);
      inScope = true;
      try {
        return await fn();
      } finally {
        inScope = false;
      }
    },
    now: () => NOW,
  };
  return { service: new PartyCandidatesService(deps), scopes, asked };
}

describe('rootIdOf', () => {
  it('is the first segment of the path, or the Organization itself', () => {
    expect(rootIdOf(ORGS[BRANCH]!)).toBe(ROOT);
    expect(rootIdOf(ORGS[ROOT]!)).toBe(ROOT);
    expect(rootIdOf({ id: BRANCH, path: '' })).toBe(BRANCH);
  });
});

describe('PartyCandidatesService.resolve (research R-02)', () => {
  it('composes the root from the path and the linked payers on the channel', async () => {
    const linked: LinkedPayer[] = [{ linkId: 'l1', payerOrganizationId: PAYER, billingAddressIds: ['one'], addressScope: 'one' }];
    const { service, asked } = harness({ linked });
    const resolved = await service.resolve(BRANCH, CHANNEL);
    expect(resolved?.rootId).toBe(ROOT);
    expect(resolved?.candidates.map((c) => [c.organizationId, c.kind])).toEqual([
      [PAYER, 'linked'],
      [BRANCH, 'self'],
    ]);
    expect(resolved?.preset).toBe(PAYER);
    expect(asked).toEqual([{ buyer: BRANCH, salesChannelId: CHANNEL }]);
  });

  // Issue #3309 — a head office pays for its branch only through a payer link.
  it('related_payers absent (no linked payers) → the branch itself (FR-014)', async () => {
    const resolved = await harness().service.resolve(BRANCH, null);
    expect(resolved?.candidates.map((c) => c.kind)).toEqual(['self']);
    expect(resolved?.preset).toBe(BRANCH);
  });

  it('an unknown or deleted branch resolves to null', async () => {
    expect(await harness().service.resolve('00000000-0000-4000-8000-0000000000ff', null)).toBeNull();
  });
});

describe('PartyCandidatesService.describe (contracts/admin-api.md §2)', () => {
  it('answers the branch, the root, the candidates with their addresses, and the preset', async () => {
    const linked: LinkedPayer[] = [{ linkId: 'l1', payerOrganizationId: PAYER, billingAddressIds: ['two'], addressScope: 'one' }];
    const { service, scopes } = harness({ linked });
    const answer = await service.describe({ organizationId: BRANCH, salesChannelId: CHANNEL });
    expect(answer?.branch).toEqual({ organizationId: BRANCH, name: 'Branch', taxId: null, isRoot: false });
    expect(answer?.root).toEqual({ organizationId: ROOT, name: 'Head office', taxId: 'PL00000000a0' });
    expect(answer?.candidates).toEqual([
      {
        organizationId: PAYER,
        name: 'Payer SA',
        taxId: 'PL00000000b1',
        kind: 'linked',
        address: { recipientName: 'Billing two', street: 'Street 1', city: 'City', postalCode: '00-001', country: 'PL', phone: null },
      },
      { organizationId: BRANCH, name: 'Branch', taxId: null, kind: 'self', address: null },
    ]);
    expect(answer?.preset).toBe(PAYER);
    expect(answer).not.toHaveProperty('storedPayerIsCandidate');
    expect(scopes.length).toBeGreaterThan(0);
  });

  it('a linked payer whose link allows every address prints its default billing address', async () => {
    const linked: LinkedPayer[] = [{ linkId: 'l1', payerOrganizationId: PAYER, billingAddressIds: ['one', 'two'], addressScope: 'all' }];
    const answer = await harness({ linked }).service.describe({ organizationId: BRANCH });
    expect(answer?.candidates[0]?.address?.recipientName).toBe('Billing default-b1');
  });

  it('lists every live branch member with its eligibility, and only the eligible root accounts, never an intermediate', async () => {
    const answer = await harness().service.describe({ organizationId: BRANCH });
    expect(answer?.contacts).toEqual([
      { customerAccountId: '00000000-0000-4000-8000-0000000000c1', name: 'Ann c1', email: 'c1@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'eligible' },
      { customerAccountId: '00000000-0000-4000-8000-0000000000c4', name: 'Ann c4', email: 'c4@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'blocked' },
      { customerAccountId: '00000000-0000-4000-8000-0000000000c2', name: 'Ann c2', email: 'c2@example.test', organizationId: ROOT, role: 'head_office', eligibility: 'eligible' },
    ]);
    expect(answer).not.toHaveProperty('currentContact');
  });

  /**
   * Fix round item 7 (coordinator decision): the root's accounts are listed only when eligible,
   * yet the quote's current contact is always shown with its status (FR-010) — in the list when it
   * is still an account of the branch or the root, and as `currentContact` in any case.
   */
  it.each([
    ['a head-office account without roll-up', 'c3', { role: 'head_office', eligibility: 'no_rollup' }, { role: 'head_office', status: 'active' }],
    ['a deleted branch member', 'c5', { role: 'branch', eligibility: 'inactive' }, { role: 'branch', status: 'inactive' }],
  ] as const)('the current contact, %s, is listed with its standing', async (_why, n, listed, current) => {
    const id = `00000000-0000-4000-8000-0000000000${n}`;
    const answer = await harness().service.describe({ organizationId: BRANCH, currentContactId: id });
    expect(answer?.contacts.filter((c) => c.customerAccountId === id)).toEqual([expect.objectContaining(listed)]);
    expect(answer?.currentContact).toMatchObject({ customerAccountId: id, ...current });
  });

  it('a current contact who left both is not in the list, and is named with status left and no role', async () => {
    const id = '00000000-0000-4000-8000-0000000000c6';
    const answer = await harness().service.describe({ organizationId: BRANCH, currentContactId: id });
    expect(answer?.contacts.some((c) => c.customerAccountId === id)).toBe(false);
    expect(answer?.currentContact).toEqual({
      customerAccountId: id,
      name: 'Ann c6',
      email: 'c6@example.test',
      organizationId: REGION,
      role: null,
      status: 'left',
    });
  });

  it('an eligible current contact is listed once', async () => {
    const id = '00000000-0000-4000-8000-0000000000c2';
    const answer = await harness().service.describe({ organizationId: BRANCH, currentContactId: id });
    expect(answer?.contacts.filter((c) => c.customerAccountId === id)).toHaveLength(1);
  });

  it('an anonymised member is listed inactive', async () => {
    const answer = await harness({
      accounts: [account('00000000-0000-4000-8000-0000000000c7', BRANCH, { anonymizedAt: NOW, firstName: '', lastName: '' })],
    }).service.describe({ organizationId: BRANCH });
    expect(answer?.contacts).toEqual([
      { customerAccountId: '00000000-0000-4000-8000-0000000000c7', name: null, email: 'c7@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'inactive' },
    ]);
  });

  it('a root buyer has no root and its members are branch contacts', async () => {
    const answer = await harness().service.describe({ organizationId: ROOT });
    expect(answer?.branch.isRoot).toBe(true);
    expect(answer?.root).toBeNull();
    expect(answer?.candidates.map((c) => c.kind)).toEqual(['self']);
    expect(answer?.contacts.map((c) => [c.role, c.eligibility])).toEqual([
      ['branch', 'eligible'],
      ['branch', 'eligible'],
    ]);
  });

  it('reports whether the stored payer is still a candidate', async () => {
    const { service } = harness();
    expect((await service.describe({ organizationId: BRANCH, storedPayerId: BRANCH }))?.storedPayerIsCandidate).toBe(true);
    // A head office named before issue #3309, without a link.
    expect((await service.describe({ organizationId: BRANCH, storedPayerId: ROOT }))?.storedPayerIsCandidate).toBe(false);
    expect((await service.describe({ organizationId: BRANCH, storedPayerId: PAYER }))?.storedPayerIsCandidate).toBe(false);
    expect((await service.describe({ organizationId: BRANCH, storedPayerId: null }))?.storedPayerIsCandidate).toBe(false);
  });

  it('an unknown branch answers null', async () => {
    expect(await harness().service.describe({ organizationId: '00000000-0000-4000-8000-0000000000ff' })).toBeNull();
  });
});

/**
 * T034 (data-model §4, contracts/admin-api.md §6, FR-002, FR-006, FR-010, FR-015, I-5) — the
 * detail's `parties`, read under the system scope: the branch, the payer with its kind (`stored`
 * when it is no longer a candidate) and its FR-006 address, the contact with its status. A
 * customer reads the payer only once it is fixed, and never `payerChangeable`.
 */
describe('PartyCandidatesService.partiesOf', () => {
  const C1 = '00000000-0000-4000-8000-0000000000c1';
  const quote = (over: Record<string, unknown> = {}) => ({
    organizationId: BRANCH,
    customerAccountId: C1,
    payerOrganizationId: ROOT as string | null,
    payerFixedAt: null as Date | null,
    status: 'Created from admin' as const,
    salesChannelId: CHANNEL as string | null,
    ...over,
  });
  const headOfficeAddress = { recipientName: 'Billing default-a0', street: 'Street 1', city: 'City', postalCode: '00-001', country: 'PL', phone: null };

  it('admin: branch, payer with kind and address, contact with status, and payerChangeable', async () => {
    const { service, scopes } = harness();
    expect(await service.partiesOf(quote(), 'admin')).toEqual({
      branch: { organizationId: BRANCH, name: 'Branch', taxId: null, address: null, deleted: false },
      payer: { organizationId: ROOT, name: 'Head office', taxId: 'PL00000000a0', address: headOfficeAddress, kind: 'stored', deleted: false },
      contact: { customerAccountId: C1, name: 'Ann c1', email: 'c1@example.test', organizationId: BRANCH, role: 'branch', status: 'active' },
      payerFixedAt: null,
      payerChangeable: 'open',
    });
    expect(scopes).toHaveLength(1);
  });

  it('a linked payer prints the one address its link allows (FR-006)', async () => {
    const linked: LinkedPayer[] = [{ linkId: 'l1', payerOrganizationId: PAYER, billingAddressIds: ['two'], addressScope: 'one' }];
    const parties = await harness({ linked }).service.partiesOf(quote({ payerOrganizationId: PAYER }), 'admin');
    expect(parties.payer).toMatchObject({ organizationId: PAYER, name: 'Payer SA', kind: 'linked', address: { recipientName: 'Billing two' } });
  });

  it('a stored payer that is no longer a candidate is kind stored, with its default billing address', async () => {
    const fixedAt = new Date('2026-11-30T10:00:00.000Z');
    const parties = await harness().service.partiesOf(quote({ payerOrganizationId: PAYER, payerFixedAt: fixedAt, status: 'Pending' }), 'admin');
    expect(parties.payer).toMatchObject({ organizationId: PAYER, kind: 'stored', address: { recipientName: 'Billing default-b1' } });
    expect(parties.payerFixedAt).toBe(fixedAt.toISOString());
    expect(parties.payerChangeable).toBe('none');
  });

  it('payerCountries: the country of the address partiesOf prints, each branch, channel and payer read once (#3309)', async () => {
    const linked: LinkedPayer[] = [{ linkId: 'l1', payerOrganizationId: PAYER, billingAddressIds: ['two'], addressScope: 'one' }];
    const { service, asked } = harness({ linked });
    const paid = (id: string, payerOrganizationId = PAYER) => ({ id, organizationId: BRANCH, payerOrganizationId, salesChannelId: CHANNEL });
    const countries = await service.payerCountries([paid('q1'), paid('q2'), paid('gone', '00000000-0000-4000-8000-0000000000ff')]);
    const printed = (await service.partiesOf(quote({ payerOrganizationId: PAYER }), 'admin')).payer!.address!.country;
    expect([...countries]).toEqual([['q1', printed], ['q2', printed]]);
    expect(asked).toHaveLength(2);
  });

  it('an empty payer is null for the admin, who may fill it', async () => {
    const parties = await harness().service.partiesOf(quote({ payerOrganizationId: null }), 'admin');
    expect(parties.payer).toBeNull();
    expect(parties.payerChangeable).toBe('fill');
  });

  it('customer: no payer until it is fixed (I-5), and never payerChangeable', async () => {
    const { service } = harness();
    const open = await service.partiesOf(quote({ status: 'Pending' }), 'customer');
    expect(open).not.toHaveProperty('payer');
    expect(open).not.toHaveProperty('payerChangeable');
    const fixed = await service.partiesOf(quote({ status: 'Pending', payerFixedAt: new Date('2026-11-30T10:00:00.000Z') }), 'customer');
    expect(fixed.payer).toMatchObject({ organizationId: ROOT, kind: 'stored' });
    expect(fixed).not.toHaveProperty('payerChangeable');
  });

  it('a head-office contact, and one who left, keep their name with role and status', async () => {
    const { service } = harness();
    expect((await service.partiesOf(quote({ customerAccountId: '00000000-0000-4000-8000-0000000000c2' }), 'admin')).contact).toMatchObject({
      role: 'head_office',
      status: 'active',
    });
    expect((await service.partiesOf(quote({ customerAccountId: '00000000-0000-4000-8000-0000000000c6' }), 'admin')).contact).toMatchObject({
      organizationId: REGION,
      role: null,
      status: 'left',
    });
  });

  it('a deleted branch stays named, deleted true (FR-015)', async () => {
    const { service } = harness();
    ORGS[BRANCH] = { ...ORGS[BRANCH]!, deletedAt: NOW };
    try {
      expect((await service.partiesOf(quote(), 'admin')).branch).toMatchObject({ organizationId: BRANCH, name: 'Branch', deleted: true });
    } finally {
      ORGS[BRANCH] = { ...ORGS[BRANCH]!, deletedAt: null };
    }
  });
});

/**
 * T033 (FR-005, PQ-3 = A) — the admin list names a quote's payer even when another representative
 * governs it: names only, read under the system scope; an unknown id is absent.
 */
describe('PartyCandidatesService.organizationNames', () => {
  it('answers the display names of known Organizations under the system scope', async () => {
    const { service, scopes } = harness();
    const names = await service.organizationNames([PAYER, ROOT, PAYER, '00000000-0000-4000-8000-0000000000ff']);
    expect(names).toEqual(new Map([[PAYER, 'Payer SA'], [ROOT, 'Head office']]));
    expect(scopes).toHaveLength(1);
  });

  it('reads nothing for no ids', async () => {
    const { service, scopes } = harness();
    expect(await service.organizationNames([])).toEqual(new Map());
    expect(scopes).toHaveLength(0);
  });
});

/**
 * Fix round, blocker 1 (block 2 security and QA review) — a scoped representative reaches the
 * branch but not its head office, so a contact lookup under their scope reads a head-office
 * account as missing. `contactFacts` reads the account and the branch's root under the system
 * scope and answers the eligibility and the account's relation to the branch only — never the
 * account's own Organization, so a non-member stays `not_member` / `none` (no oracle).
 */
describe('PartyCandidatesService.contactFacts', () => {
  const C = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;

  it.each([
    ['a branch member', C('c1'), { eligibility: 'eligible', relation: 'branch' }],
    ['a head-office account holding roll-up', C('c2'), { eligibility: 'eligible', relation: 'head_office' }],
    ['a head-office account without roll-up', C('c3'), { eligibility: 'no_rollup', relation: 'head_office' }],
    ['a blocked branch member', C('c4'), { eligibility: 'blocked', relation: 'branch' }],
    ['an account of an Organization between them', C('c6'), { eligibility: 'not_member', relation: 'none' }],
    ['an unknown account', C('ff'), { eligibility: 'not_member', relation: 'none' }],
  ] as const)('%s', async (_why, id, expected) => {
    const { service, scopes } = harness();
    await expect(service.contactFacts(id, BRANCH)).resolves.toEqual(expected);
    expect(scopes).toHaveLength(1);
  });

  it('an unknown branch: not_member, relation none', async () => {
    const { service } = harness();
    await expect(service.contactFacts(C('c1'), C('99'))).resolves.toEqual({ eligibility: 'not_member', relation: 'none' });
  });
});
