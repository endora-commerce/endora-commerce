import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomerAccountRecord, PromotionStatsGroupBy, PromotionUsageStats } from '@endora-commerce/contracts';
import { nameStatsBreakdown, type StatsNameSources } from './stats-names.js';

const id = (end: string): string => `00000000-0000-4000-8000-0000000000${end}`;
const ALL = { kind: 'all' } as const;
const LIMITED = { kind: 'allowed', organizationIds: [id('a1')] } as const;

const stats = (groupBy: PromotionStatsGroupBy, ...keys: Array<string | null>): PromotionUsageStats => ({
  totalUses: keys.length,
  totalDiscount: 5,
  currency: 'PLN',
  groupBy,
  breakdown: keys.map((key, index) => ({ key, uses: 1, discount: index })),
});
const account = (end: string, over: Partial<CustomerAccountRecord> = {}): CustomerAccountRecord =>
  ({ id: id(end), firstName: 'Anna', lastName: 'Nowak', email: 'anna@shop.test', deletedAt: null, anonymizedAt: null, ...over }) as CustomerAccountRecord;

function sources(over: Partial<StatsNameSources> = {}): StatsNameSources {
  return {
    targets: {
      organizations: async () => [{ id: id('a1'), name: 'Acme', taxId: null }],
      customerGroups: async () => [{ id: id('b1'), code: 'vip', name: 'VIP' }],
      salesChannels: async () => [{ id: id('c1'), code: 'web', name: '' }],
    },
    customers: {
      findByIds: async () => [
        account('d1'),
        account('d2', { firstName: '', lastName: '' }),
        account('d3', { deletedAt: new Date() }),
        account('d4', { anonymizedAt: new Date() }),
      ],
    },
    organizations: { findByIds: async () => [] },
    mayReadCustomers: async () => true,
    ...over,
  };
}
/** What each entry says beside its key and its figures. */
const said = (named: PromotionUsageStats): unknown[] => named.breakdown.map(({ label, unnamed }) => label ?? unnamed ?? null);

afterEach(() => vi.restoreAllMocks());

describe('nameStatsBreakdown', () => {
  it('names organizations, groups and channels, and keeps the entry without a key', async () => {
    const organizations = stats('organization', id('a1'), id('a2'), null);
    const named = await nameStatsBreakdown(organizations, sources(), 'admin', ALL);
    expect(said(named)).toEqual(['Acme', 'deleted', null]);
    expect(named.breakdown.map(({ key, uses, discount }) => ({ key, uses, discount }))).toEqual(organizations.breakdown);
    expect(said(await nameStatsBreakdown(stats('customerGroup', id('b1'), id('b2')), sources(), 'admin', ALL))).toEqual(['VIP', 'deleted']);
    expect(said(await nameStatsBreakdown(stats('salesChannel', id('c1'), id('c2')), sources(), 'admin', ALL))).toEqual(['web', 'deleted']);
  });

  it('names a customer, by the e-mail address without a name, and not one that is deleted or anonymised', async () => {
    const customers = stats('customer', id('d1'), id('d2'), id('d3'), id('d4'), id('d5'));
    expect(said(await nameStatsBreakdown(customers, sources(), 'admin', ALL))).toEqual([
      'Anna Nowak',
      'anna@shop.test',
      'deleted',
      'deleted',
      'deleted',
    ]);
  });

  it('does not say that a record outside the reader’s organizations is deleted', async () => {
    expect(said(await nameStatsBreakdown(stats('customer', id('d5')), sources(), 'admin', LIMITED))).toEqual(['no_access']);
    expect(said(await nameStatsBreakdown(stats('organization', id('a2')), sources(), 'admin', LIMITED))).toEqual(['no_access']);
  });

  it('without the permission to read customers asks for none of them', async () => {
    const findByIds = vi.fn();
    const without = sources({ customers: { findByIds }, mayReadCustomers: async () => false });
    const customers = stats('customer', id('d1'), id('d3'));
    expect(said(await nameStatsBreakdown(customers, without, 'admin', ALL))).toEqual(['no_access', 'no_access']);
    expect(said(await nameStatsBreakdown(customers, sources({ customers: { findByIds } }), null, ALL))).toEqual(['no_access', 'no_access']);
    expect(findByIds).not.toHaveBeenCalled();
  });

  it('names a personal organization, which has its customer’s name, only to a reader of customers', async () => {
    const organizations = {
      findByIds: async () => [{ id: id('a1'), isPersonal: false }, { id: id('a3'), isPersonal: true }, { id: id('a4'), isPersonal: true }],
    } as unknown as StatsNameSources['organizations'];
    const targets = { organizations: async () => [{ id: id('a1'), name: 'Acme', taxId: null }, { id: id('a3'), name: 'Anna Nowak', taxId: null }] };
    // `a4` is a deleted one: that it is gone is not said either.
    const asked = stats('organization', id('a1'), id('a3'), id('a4'));
    expect(said(await nameStatsBreakdown(asked, sources({ organizations, targets }), 'admin', ALL))).toEqual(['Acme', 'Anna Nowak', 'deleted']);
    const without = sources({ organizations, targets, mayReadCustomers: async () => false });
    expect(said(await nameStatsBreakdown(asked, without, 'admin', ALL))).toEqual(['Acme', 'no_access', 'no_access']);
  });

  it('a lookup that is not there or fails leaves the answer as it was', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failing = { findByIds: () => Promise.reject(new Error('off')) };
    const customers = stats('customer', id('d1'));
    expect(await nameStatsBreakdown(customers, sources({ customers: failing }), 'admin', ALL)).toEqual(customers);
    const groups = stats('customerGroup', id('b1'));
    expect(await nameStatsBreakdown(groups, sources({ targets: {} }), 'admin', ALL)).toEqual(groups);
  });
});
