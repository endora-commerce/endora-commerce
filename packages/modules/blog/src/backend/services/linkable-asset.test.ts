import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { assertLinkableAsset, publicAssetUrlResolver } from './linkable-asset.js';

const A1 = '00000000-0000-4000-8000-000000000001';
const MISSING = '00000000-0000-4000-8000-00000000dead';
const VISIBLE = '00000000-0000-4000-8000-00000000beef';
const HIDDEN = '00000000-0000-4000-8000-00000000cafe';

function reader(urls: Record<string, string>) {
  const calls: string[][] = [];
  return {
    calls,
    async resolvePublicUrls(assetIds: readonly string[]) {
      calls.push([...assetIds]);
      return new Map(assetIds.filter((id) => urls[id]).map((id) => [id, urls[id]!]));
    },
  };
}

describe('publicAssetUrlResolver', () => {
  it('answers a public asset with its URL through the batched read, never the detail', async () => {
    const assets = reader({ [A1]: 'https://cdn.example/a1.jpg?v=2' });
    const resolve = publicAssetUrlResolver(assets);

    expect(await resolve(A1)).toBe('https://cdn.example/a1.jpg?v=2');
    expect(assets.calls).toEqual([[A1]]);
  });

  it('answers null for an asset with no stable public URL', async () => {
    expect(await publicAssetUrlResolver(reader({}))(A1)).toBeNull();
  });

  it('lets the owner being off answer, rather than absorbing it as no image', async () => {
    const off = publicAssetUrlResolver({
      resolvePublicUrls: async () => {
        throw new ModuleDisabledError('assets_library');
      },
    });
    await expect(off(A1)).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});

describe('assertLinkableAsset — main-image refusal (issue #1360)', () => {
  it.each([
    ['missing', null as { id: string } | null],
    ['hidden', { id: HIDDEN }],
  ])('refuses a %s id as ASSET_NOT_FOUND with details.assetId', async (_label, row) => {
    const id = row?.id ?? MISSING;
    const err = await assertLinkableAsset(
      {
        findById: async () => row as never,
        visibleToCaller: async () => new Set(),
      },
      id,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.ASSET_NOT_FOUND,
      details: { assetId: id },
      message: `Asset ${id} not found.`,
    });
  });

  it('admits a visible asset', async () => {
    await expect(
      assertLinkableAsset(
        {
          findById: async () => ({ id: VISIBLE }) as never,
          visibleToCaller: async () => new Set([VISIBLE]),
        },
        VISIBLE,
      ),
    ).resolves.toBeUndefined();
  });
});
