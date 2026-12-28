import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ASSET_QR_CODE_HEADER, isAssetQrCodeShaped } from '@endora-commerce/contracts';
import { AssetQrCode } from '../entities/asset-qr-code.entity.js';
import { qrSvg } from './qr-image.js';
import { AssetQrCodeService, directCoverageOf, newQrCode } from './asset-qr-code.service.js';

const ASSET = '0b8f3c1e-2d4a-4b6c-8e9f-1a2b3c4d5e6f';
const CHANNEL = '5a1d0f3e-9c2b-4d7a-8b6e-0f1e2d3c4b5a';
const CODE = '2345abcdefgh';

/** The service over an asset that has a code, on one channel; `fetchFn` answers the check. */
function build(
  fetchFn: typeof fetch,
  { shop = 'https://shop.example.test', now }: { shop?: string; now?: () => Date } = {},
): AssetQrCodeService {
  const em = {
    fork: () => em,
    findOne: async (entity: unknown) =>
      entity === AssetQrCode ? { assetId: ASSET, code: CODE, createdAt: new Date() } : { id: ASSET },
  };
  return new AssetQrCodeService({
    emFactory: () => em as unknown as EntityManager,
    commandBus: { run: vi.fn() },
    channels: {
      listAll: async () => [{ id: CHANNEL, code: 'b2b', name: {}, active: true, systemDefault: true }] as never,
    },
    shopAddress: async () => shop,
    ...(now ? { now } : {}),
    timeZone: async () => 'UTC',
    currentUrl: async () => '',
    hasFrontAddress: async () => false,
    fetchFn,
    checkTimeoutMs: 20,
  });
}

describe('a printed code', () => {
  it('is twelve characters nobody confuses, and never twice the same', () => {
    const codes = new Set(Array.from({ length: 1_000 }, newQrCode));
    expect(codes.size).toBe(1_000);
    for (const code of codes) expect(isAssetQrCodeShaped(code) && !/[01ilou]/.test(code)).toBe(true);
  });
});

describe('the printed address', () => {
  it.each([
    ['https://shop.example.test', 'https://shop.example.test'],
    ['https://shop.example.test/pl', 'https://shop.example.test'],
    ['https://shop.example.test:8443/en/shop/?a=b', 'https://shop.example.test:8443'],
  ])('is the origin of %s and the code, whatever path the channel is configured with', async (shop, origin) => {
    const asked = vi.fn(async () => new Response(null, { status: 302, headers: { [ASSET_QR_CODE_HEADER]: CODE } }));
    const service = build(asked, { shop });
    expect((await service.state(ASSET)).addresses.map((address) => address.url)).toEqual([`${origin}/q/${CODE}`]);
    expect((await service.image(ASSET, { channelId: CHANNEL, format: 'svg' })).body).toBe(qrSvg(`${origin}/q/${CODE}`));
    await service.check(ASSET, CHANNEL);
    expect(asked).toHaveBeenCalledWith(`${origin}/q/${CODE}`, expect.anything());
  });

  it('is none when the configured address is no address', async () => {
    expect((await build(vi.fn(), { shop: 'shop' }).state(ASSET)).addresses[0]!.url).toBeNull();
  });
});

describe('the check before a download', () => {
  it('asks the shop once a minute, however often and however many ask', async () => {
    let at = 0;
    const asked = vi.fn(async () => new Response(null, { status: 404 }));
    const service = build(asked, { now: () => new Date(at) });
    await Promise.all([service.check(ASSET, CHANNEL), service.check(ASSET, CHANNEL)]);
    at = 59_999;
    expect(await service.check(ASSET, CHANNEL)).toBe('not_served');
    expect(asked).toHaveBeenCalledTimes(1);
    at = 60_000;
    await service.check(ASSET, CHANNEL);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  const answer = (status: number, mark: string | null) =>
    vi.fn(async () => new Response(null, { status, headers: mark === null ? {} : { [ASSET_QR_CODE_HEADER]: mark } }));

  it.each([
    ['our own redirect of this code', 302, CODE, 'opens'],
    ['our own "not available"', 404, 'none', 'not_available'],
    ['our own answer of another code', 302, 'zzzzzzzzzzzz', 'not_available'],
    ['our own "try again"', 503, 'none', 'unreachable'],
    ['any page answering 200', 200, null, 'not_served'],
    ['a redirect that is not ours', 302, null, 'not_served'],
  ])('reads %s', async (_name, status, mark, expected) => {
    const fetchFn = answer(status, mark);
    expect(await build(fetchFn as unknown as typeof fetch).check(ASSET, CHANNEL)).toBe(expected);
    // Only the channel's own address, nothing followed, and nothing counted.
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      `https://shop.example.test/q/${CODE}`,
      expect.objectContaining({ method: 'HEAD', redirect: 'manual' }),
    );
  });

  it('gives up on a shop that does not answer in time', async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('timeout')));
      })) as unknown as typeof fetch;
    expect(await build(hanging).check(ASSET, CHANNEL)).toBe('unreachable');
  });
});

describe('directCoverageOf', () => {
  it.each([
    ['local', null, false, 'all'],
    ['local', 'a.pdf', true, 'front_address'],
    ['s3', null, false, 'none'],
    ['gcs', 'a.pdf', false, 'permalink_only'],
    ['legacy', null, false, 'none'],
  ] as const)('%s, permalink %s, own address %s: %s', (storageBackend, permalink, front, expected) => {
    expect(directCoverageOf({ storageBackend, permalink }, front)).toBe(expected);
  });
});
