import { describe, expect, it, vi } from 'vitest';
import { createRuleTargets, type RuleTargetSources } from './rule-targets.js';

/** Issue #3112 — what each picker asks its owner for, and what it does while an owner is away. */
describe('createRuleTargets', () => {
  const searchByName = vi.fn(async () => [{ id: 'o1', name: 'Acme', taxId: undefined }]);
  const listAll = vi.fn(async () => [
    { id: 'k1', slug: 'chairs', name: { pl: 'Krzesła' }, parentCategoryId: null },
    { id: 'k2', slug: 'nameless', name: {}, parentCategoryId: 'k1' },
  ]);
  const sources = (over: Partial<Record<keyof RuleTargetSources, unknown>> = {}) =>
    ({
      salesChannels: { listAll: async () => [{ id: 'c1', code: 'default', name: { en: 'Shop' }, extra: 1 }] },
      customerGroups: { listAll: async () => [{ id: 'g1', code: 'vip', name: 'VIP', extra: 1 }] },
      organizations: { searchByName },
      categories: { listAll },
      paymentMethods: () => ({ listActive: async () => [{ id: 'p1', code: 'cod', name: { en: 'Cash' } }] }),
      deliveryMethods: () => ({ listActive: async () => [{ id: 'd1', code: 'dpd', name: { en: 'Courier' } }] }),
      ...over,
    }) as unknown as RuleTargetSources;

  it('answers the fields the pickers show, and no others', async () => {
    const targets = createRuleTargets(sources());
    expect(await targets.salesChannels()).toEqual([{ id: 'c1', code: 'default', name: 'Shop' }]);
    expect(await targets.customerGroups()).toEqual([{ id: 'g1', code: 'vip', name: 'VIP' }]);
    expect(await targets.organizations()).toEqual([{ id: 'o1', name: 'Acme', taxId: null }]);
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
    await targets.organizations();
    expect(listAll).toHaveBeenLastCalledWith({ liveOnly: true });
    expect(searchByName).toHaveBeenLastCalledWith('', 200, { liveOnly: true });
  });

  it('answers an empty picker while the module that owns the methods is off', async () => {
    const targets = createRuleTargets(sources({ paymentMethods: () => null, deliveryMethods: () => null }));
    expect(await targets.paymentMethods()).toEqual([]);
    expect(await targets.deliveryMethods()).toEqual([]);
  });
});
