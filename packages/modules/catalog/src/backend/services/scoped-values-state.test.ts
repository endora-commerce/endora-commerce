import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Product } from '../entities/product.entity.js';
import { loadScopedState } from './scoped-values-state.js';
import { GalleryItem } from '../entities/gallery-item.entity.js';
import { GalleryItemLabel } from '../entities/gallery-item-label.entity.js';
import { GalleryItemScopeOverride } from '../entities/gallery-item-scope-override.entity.js';
import { GalleryRoleScopeOverride } from '../entities/gallery-role-scope-override.entity.js';
import { ProductAttachment } from '../entities/product-attachment.entity.js';
import { ProductAttachmentScopeOverride } from '../entities/product-attachment-scope-override.entity.js';
import { ProductPackagingUnit } from '../entities/product-packaging-unit.entity.js';
import { ProductPackagingUnitScopeOverride } from '../entities/product-packaging-unit-scope-override.entity.js';
import { loadScopeRows } from './product-scopes.service.js';
import { ScopeCompletenessGate } from './scope-completeness.js';

/**
 * Issue #1634 — the reads a scoped write makes on the Command's transactional
 * EntityManager are issued one at a time.
 *
 * Everything on that manager goes to the one pg client the transaction holds.
 * Started together with `Promise.all`, the reads reached that client while it
 * was still busy: pg 8.20 warns about it, pg@9 refuses it. The fake manager
 * below answers every call on a later macrotask and records how many were
 * outstanding at once — which is what `Promise.all` makes more than one, and
 * what an awaited sequence keeps at one, whatever the driver underneath does.
 */

const PRODUCT_ID = '00000000-0000-4000-8000-00000000a001';

interface Probe {
  em: EntityManager;
  maxInFlight: () => number;
  calls: () => number;
}

function serialProbe(product: Partial<Product>): Probe {
  let inFlight = 0;
  let max = 0;
  let calls = 0;
  const answer = <T>(value: T): Promise<T> => {
    calls += 1;
    inFlight += 1;
    max = Math.max(max, inFlight);
    return new Promise((resolve) =>
      setTimeout(() => {
        inFlight -= 1;
        resolve(value);
      }, 0),
    );
  };
  const em = {
    findOne: () => answer(Object.assign(new Product(), product)),
    find: () => answer([]),
    execute: () => answer([]),
    getConnection: () => ({ execute: () => answer([]) }),
    getTransactionContext: () => undefined,
  } as unknown as EntityManager;
  return { em, maxInFlight: () => max, calls: () => calls };
}

describe('the transactional reads of a scoped write run one at a time (#1634)', () => {
  it('loadScopedState', async () => {
    const probe = serialProbe({ id: PRODUCT_ID, attributeSetId: '00000000-0000-4000-8000-00000000a0a1' });
    // The two collaborators answer through the same probe, so they count as reads in the sequence too.
    const viaProbe = probe.em as unknown as { find: () => Promise<never[]> };
    const state = await loadScopedState(probe.em, PRODUCT_ID, {
      membership: { listChannelsForEntity: () => viaProbe.find() },
      listAttributes: () => viaProbe.find(),
    });
    expect(state.product.id).toBe(PRODUCT_ID);
    expect(probe.calls()).toBeGreaterThan(15);
    expect(probe.maxInFlight()).toBe(1);
  });

  it('loadScopedState without subjects reads no gallery, attachment or packaging table', async () => {
    const read: unknown[] = [];
    const { em } = serialProbe({ id: PRODUCT_ID, attributeSetId: '00000000-0000-4000-8000-00000000a0a1' });
    const spied = Object.assign(em, { find: async (entity: unknown) => (read.push(entity), []) });
    const deps = { membership: { listChannelsForEntity: async () => [] }, listAttributes: async () => [] };
    const state = await loadScopedState(spied as never, PRODUCT_ID, deps, { subjects: false });
    const without = [...read];
    read.length = 0;
    const { product: _product, ...rest } = await loadScopedState(spied as never, PRODUCT_ID, deps);
    expect(state).toMatchObject(rest);
    expect(read.filter((entity) => !without.includes(entity))).toEqual([
      GalleryItem, GalleryItemLabel, GalleryItemScopeOverride, GalleryRoleScopeOverride,
      ProductAttachment, ProductAttachmentScopeOverride, ProductPackagingUnit, ProductPackagingUnitScopeOverride,
    ]);
  });

  it('loadScopeRows', async () => {
    const probe = serialProbe({});
    await loadScopeRows(probe.em, [PRODUCT_ID]);
    expect(probe.calls()).toBe(2);
    expect(probe.maxInFlight()).toBe(1);
  });

  it('the completeness gate’s facts', async () => {
    const probe = serialProbe({});
    const viaProbe = probe.em as unknown as { find: () => Promise<never[]> };
    const gate = new ScopeCompletenessGate(
      { listChannelsForEntity: async () => [] },
      { listAll: () => viaProbe.find() },
      { get: async () => null as never },
    );
    await gate.facts(
      probe.em,
      Object.assign(new Product(), { id: PRODUCT_ID, attributeSetId: '00000000-0000-4000-8000-00000000a0a1' }),
    );
    expect(probe.calls()).toBe(4);
    expect(probe.maxInFlight()).toBe(1);
  });
});
