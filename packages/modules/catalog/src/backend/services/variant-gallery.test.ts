import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ProductVariant } from '../entities/product-variant.entity.js';
import { replaceGalleryItemVariants } from './variant-gallery.js';

/** Issue #377 — what an administrator who may see some variants only does to the others. */
function store(links: string[]) {
  const variants = ['a', 'b', 'c'];
  const em = {
    find: async (entity: unknown, where: { id?: { $in: string[] } }) =>
      entity === ProductVariant ? variants.filter((id) => where.id!.$in.includes(id)).map((id) => ({ id })) : links.map((variantId) => ({ variantId })),
    nativeDelete: async () => void links.splice(0),
    insertMany: async (_: unknown, rows: Array<{ variantId: string }>) => void links.push(...rows.map(({ variantId }) => variantId)),
  } as unknown as EntityManager;
  return { em, links };
}

describe('replaceGalleryItemVariants', () => {
  it('leaves a variant the caller may not see as it is', async () => {
    const { em, links } = store(['a', 'c']);
    expect(await replaceGalleryItemVariants(em, 'p', 'i', ['b'], new Set(['a', 'b']))).toEqual({ before: ['a', 'c'], after: ['b', 'c'] });
    expect(links).toEqual(['b', 'c']);
  });

  it('refuses a variant the caller may not see like one of another product', async () => {
    const { em, links } = store([]);
    const refusal = { code: 'VALIDATION_FAILED', message: 'Not a variant of this product.' };
    await expect(replaceGalleryItemVariants(em, 'p', 'i', ['c'], new Set(['a', 'b']))).rejects.toMatchObject(refusal);
    await expect(replaceGalleryItemVariants(em, 'p', 'i', ['x'], new Set(['a', 'b']))).rejects.toMatchObject(refusal);
    expect(links).toEqual([]);
  });

  it('writes nothing when nothing changes', async () => {
    expect(await replaceGalleryItemVariants(store(['a', 'b']).em, 'p', 'i', ['b', 'a', 'a'], new Set(['a', 'b']))).toBeNull();
  });
});
