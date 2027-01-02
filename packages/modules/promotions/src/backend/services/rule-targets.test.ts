import { describe, expect, it, vi } from 'vitest';
import { withSystemScope, type OrgConstraint } from '@endora-commerce/platform/tenancy';
import { createRuleTargets, organizationsInReach, type RuleTargetSources } from './rule-targets.js';

/** Issue #3112 — what each picker asks its owner for, and what it does while an owner is away. */
describe('createRuleTargets', () => {
  const searchByName = vi.fn(async () => [{ id: 'o1', name: 'Acme', taxId: undefined }]);
  const [LIVE, DELETED] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  const findByIds = vi.fn(async (ids: readonly string[]) =>
    ids.map((id) => ({ id, name: `Org ${id.slice(-1)}`, taxId: null, deletedAt: id === DELETED ? new Date() : null })),
  );
  const listAll = vi.fn(async () => [
    { id: 'k1', slug: 'chairs', name: { pl: 'Krzesła' }, parentCategoryId: null },
    { id: 'k2', slug: 'nameless', name: {}, parentCategoryId: 'k1' },
  ]);
  const findProducts = vi.fn(async (ids: readonly string[]) =>
    ids.map((id) => ({ id, sku: 'CH-1', name: 'Oak chair', deletedAt: id === DELETED ? new Date() : null, extra: 1 })),
  );
  const sources = (over: Partial<Record<keyof RuleTargetSources, unknown>> = {}) =>
    ({
      salesChannels: { listAll: async () => [{ id: 'c1', code: 'default', name: { en: 'Shop' }, extra: 1 }] },
      customerGroups: { listAll: async () => [{ id: 'g1', code: 'vip', name: 'VIP', extra: 1 }] },
      organizations: { searchByName, findByIds },
      categories: { listAll },
      products: { findByIds: findProducts },
      paymentMethods: () => ({ listActive: async () => [{ id: 'p1', code: 'cod', name: { en: 'Cash' } }] }),
      deliveryMethods: () => ({ listActive: async () => [{ id: 'd1', code: 'dpd', name: { en: 'Courier' } }] }),
      ...over,
    }) as unknown as RuleTargetSources;

  it('answers the fields the pickers show, and no others', async () => {
    const targets = createRuleTargets(sources());
    expect(await targets.salesChannels()).toEqual([{ id: 'c1', code: 'default', name: 'Shop' }]);
    expect(await targets.customerGroups()).toEqual([{ id: 'g1', code: 'vip', name: 'VIP' }]);
    expect(await withSystemScope('the pickers of a rule', () => targets.organizations())).toEqual([{ id: 'o1', name: 'Acme', taxId: null }]);
    expect(await targets.categories()).toEqual([
      { id: 'k1', slug: 'chairs', name: 'Krzesła', parentCategoryId: null },
      { id: 'k2', slug: 'nameless', name: '', parentCategoryId: 'k1' },
    ]);
    expect(await targets.paymentMethods()).toEqual([{ id: 'p1', code: 'cod', name: 'Cash' }]);
    expect(await targets.deliveryMethods()).toEqual([{ id: 'd1', code: 'dpd', name: 'Courier' }]);
  });

  it('asks for live categories, and for a bounded number of live Organizations', async () => {
    const targets = createRuleTargets(sources());
    await targets.categories();
    await withSystemScope('the pickers of a rule', () => targets.organizations());
    expect(listAll).toHaveBeenLastCalledWith({ liveOnly: true });
    expect(searchByName).toHaveBeenLastCalledWith('', 200, { liveOnly: true });
  });

  it('searches the Organizations by name', async () => {
    const targets = createRuleTargets(sources());
    await withSystemScope('the pickers of a rule', () => targets.organizations({ search: ' acme ' }));
    expect(searchByName).toHaveBeenLastCalledWith('acme', 200, { liveOnly: true });
  });

  it('names the live Organizations among the ids it is given, and passes on nothing but a UUID', async () => {
    const targets = createRuleTargets(sources());
    const named = await withSystemScope('the pickers of a rule', () =>
      targets.organizations({ ids: [LIVE!, DELETED!, 'typed by hand'] }),
    );
    expect(named).toEqual([{ id: LIVE, name: 'Org 1', taxId: null }]);
    expect(findByIds).toHaveBeenLastCalledWith([LIVE, DELETED]);
  });

  it('names the live products among the ids it is given, and none without ids', async () => {
    const targets = createRuleTargets(sources());
    expect(await targets.products!({ ids: [LIVE!, DELETED!, 'typed by hand'] })).toEqual([
      { id: LIVE, sku: 'CH-1', name: 'Oak chair' },
    ]);
    expect(findProducts).toHaveBeenLastCalledWith([LIVE, DELETED]);
    expect(await targets.products!()).toEqual([]);
  });

  it('answers an empty picker while the module that owns the methods is off', async () => {
    const targets = createRuleTargets(sources({ paymentMethods: () => null, deliveryMethods: () => null }));
    expect(await targets.paymentMethods()).toEqual([]);
    expect(await targets.deliveryMethods()).toEqual([]);
  });
});

describe('organizationsInReach', () => {
  const org = (letter: string): string => `00000000-0000-4000-8000-00000000000${letter}`;
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', '0'].map((letter) => ({ id: org(letter) }));
  const asked: number[] = [];
  const search = async (limit: number) => {
    asked.push(limit);
    return rows.slice(0, limit);
  };
  const everyoneBut = (...ids: string[]): OrgConstraint => ({
    kind: 'excluded',
    excludedOrganizationsQuery: { sql: 'select 1', params: [] },
    loadReach: async () => ({ excludedOrganizationIds: ids.map(org), assignedOrganizationIds: [] }),
  });
  const list = async (limit: number, constraint: OrgConstraint) => {
    asked.length = 0;
    return (await organizationsInReach(search, limit, constraint)).map((row) => row.id.slice(-1));
  };

  it('asks once, for the limit, when the caller reaches every Organization', async () => {
    expect(await list(2, { kind: 'all' })).toEqual(['a', 'b']);
    expect(asked).toEqual([2]);
  });

  it('widens the page until it holds the limit, in the same order', async () => {
    expect(await list(2, everyoneBut('a', 'b', 'c', 'd'))).toEqual(['e', 'f']);
    expect(asked).toEqual([4, 8]);
  });

  it('answers fewer when the matches run out', async () => {
    expect(await list(3, everyoneBut('a', 'b', 'c', 'd', 'e', 'f'))).toEqual(['0']);
  });

  it('asks nothing for a caller who reaches no Organization', async () => {
    expect(await list(2, { kind: 'allowed', organizationIds: [] })).toEqual([]);
    expect(asked).toEqual([]);
  });
});
