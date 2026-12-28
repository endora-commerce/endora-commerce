import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { findProductUrlKeys } from './product-url-key-rows.js';
import { effectiveKeyAt } from './url-key.service.js';

describe('findProductUrlKeys', () => {
  /** The ORM leaves a NULL column out of a loaded row: `languageCode` is `undefined`, whatever the entity declares. */
  const em = {
    find: async () => [
      { productId: 'p', salesChannelId: 'c', key: 'whole-channel' },
      { productId: 'p', salesChannelId: 'c', languageCode: 'en-US', key: 'english' },
    ],
  } as unknown as EntityManager;

  it('answers the key of a whole channel with `null` for its language', async () => {
    expect((await findProductUrlKeys(em, { productId: 'p' })).map((row) => row.languageCode)).toEqual([null, 'en-US']);
  });

  it('answers rows the effective key is read from', async () => {
    const rows = await findProductUrlKeys(em, { productId: 'p' });
    expect(effectiveKeyAt(rows, 'global', 'c', 'pl-PL')).toBe('whole-channel');
    expect(effectiveKeyAt(rows, 'global', 'c', 'en-US')).toBe('english');
    expect(effectiveKeyAt(rows, 'global', 'elsewhere', 'pl-PL')).toBe('global');
  });
});
