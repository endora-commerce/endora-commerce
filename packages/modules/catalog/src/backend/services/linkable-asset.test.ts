import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  assetNotFound,
  contentAssetNotLinkable,
  requireLinkableAsset,
} from './linkable-asset.js';

const MISSING = '00000000-0000-4000-8000-00000000dead';
const VISIBLE = '00000000-0000-4000-8000-00000000beef';

describe('catalog linkable assets — main-image / column refusal (issue #1360)', () => {
  const HIDDEN = '00000000-0000-4000-8000-00000000cafe';

  it.each([
    ['missing', null as { id: string } | null],
    ['hidden', { id: HIDDEN }],
  ])('refuses a %s file as ASSET_NOT_FOUND with details.assetId', async (_label, row) => {
    const id = row?.id ?? MISSING;
    await expect(
      requireLinkableAsset(
        {
          findById: async () => row as never,
          visibleToCaller: async () => new Set(),
        },
        id,
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.ASSET_NOT_FOUND,
      details: { assetId: id },
      message: `Asset ${id} not found.`,
    });
  });

  it('matches the Page Builder content refusal', () => {
    const column = assetNotFound(MISSING);
    const content = contentAssetNotLinkable(MISSING);
    expect(column).toBeInstanceOf(HttpError);
    expect(content.code).toBe(column.code);
    expect(content.details).toEqual(column.details);
  });

  it('returns a visible asset', async () => {
    const row = { id: VISIBLE } as never;
    await expect(
      requireLinkableAsset(
        {
          findById: async () => row,
          visibleToCaller: async () => new Set([VISIBLE]),
        },
        VISIBLE,
      ),
    ).resolves.toBe(row);
  });
});
