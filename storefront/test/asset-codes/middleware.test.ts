import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_QR_CODE_ALPHABET,
  ASSET_QR_CODE_HEADER,
  ASSET_QR_CODE_LENGTH,
  ASSET_QR_CODE_PATH_PREFIX,
} from '@endora-commerce/contracts';
import type { ReachabilityVerdict } from '../../lib/api/backend-reachability';
import type { ChannelIdentityRead } from '../../lib/channel/channel-identity';
import { channel, mapOf, request, rule, wire } from '../redirects/middleware-wire';
import { NextRequest } from 'next/server';

/** `/q/<code>` (`specs/225-asset-qr-codes/`): what the middleware answers a scanned QR code with. */

const CODE = '2345abcdefgh';
const FILE = 'https://api.example.test/assets/file/0b8f3c1e-2d4a-4b6c-8e9f-1a2b3c4d5e6f?v=a1b2c3d4e5f6';

const state: { identity: ChannelIdentityRead; reachability: ReachabilityVerdict; map: ReturnType<typeof mapOf> | null } = {
  identity: channel(),
  reachability: 'reachable',
  map: null,
};
vi.mock('../../lib/seo/crawler-policy', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/seo/crawler-policy')>()),
  readRobotsPolicy: vi.fn(async () => ({ kind: 'none' })),
}));
vi.mock('../../lib/channel/channel-identity', () => ({ readChannelIdentity: vi.fn(async () => state.identity) }));
vi.mock('../../lib/blog/blog-routing', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/blog/blog-routing')>()),
  readBlogRouting: vi.fn(async () => null),
}));
vi.mock('../../lib/api/backend-reachability', () => ({ backendReachability: vi.fn(async () => state.reachability) }));
vi.mock('../../lib/redirects/redirect-map', () => ({
  readRedirectMap: vi.fn(async () => state.map),
  readRecentRedirectMap: vi.fn(async () => state.map),
}));

const { middleware } = await import('../../middleware');
const { ASSET_CODE_HEADER, ASSET_CODE_SEGMENT, assetCodeOf } = await import('../../lib/asset-codes/resolve');
const backend = vi.fn<typeof fetch>();
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  state.identity = channel();
  state.reachability = 'reachable';
  state.map = null;
  backend.mockReset();
  backend.mockImplementation(async () => json(200, { data: { url: FILE } }));
  vi.stubGlobal('fetch', backend);
});
afterEach(() => vi.unstubAllGlobals());

const open = async (path: string, headers: Record<string, string> = {}) => wire(await middleware(request(path, headers)));

describe('a scanned QR code', () => {
  it('leads to the file as it is now, uncached, unindexed and with the headers of the file route', async () => {
    const got = await open(`/q/${CODE}`, { 'x-forwarded-for': '203.0.113.7' });
    expect(got.status).toBe(302);
    expect(got.location).toBe(FILE);
    expect(got.headers).toMatchObject({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'x-robots-tag': 'noindex, nofollow',
      [ASSET_CODE_HEADER]: CODE,
    });
    expect(backend).toHaveBeenCalledTimes(1);
    const [url, init] = backend.mock.calls[0]!;
    expect(new URL(String(url)).pathname + new URL(String(url)).search).toBe(`/api/v1/storefront/asset-codes/${CODE}`);
    expect(new Headers(init?.headers).get('x-forwarded-for')).toBe('203.0.113.7');
  });

  it('is not counted when only the headers are asked for', async () => {
    const got = wire(await middleware(new NextRequest(`http://shop.test/q/${CODE}`, { method: 'HEAD' })));
    expect(got.status).toBe(302);
    expect(String(backend.mock.calls[0]![0])).toMatch(/\?count=0$/);
  });

  it('is read in upper case and with a trailing slash too', async () => {
    expect((await open(`/q/${CODE.toUpperCase()}`)).location).toBe(FILE);
    expect((await open(`/q/${CODE}/`)).location).toBe(FILE);
  });

  it('works on a shop open to signed-in customers only, and before any redirect rule', async () => {
    state.identity = channel({ anonymousAccess: false });
    state.map = mapOf([rule(`/q/${CODE}`)]);
    expect((await open(`/q/${CODE}`)).location).toBe(FILE);
  });

  it('shows the "not available" page when the backend knows no open file behind it', async () => {
    backend.mockResolvedValue(json(404, { error: { code: 'ASSET_NOT_FOUND', message: 'Asset not found.' } }));
    for (const path of [`/q/${CODE}`, '/q/unknown', '/q', `/q/${CODE}/more`]) {
      const got = await open(path);
      expect(got.status, path).toBe(404);
      expect(got.rewrite, path).toBe('/q');
      expect(got.forwarded?.['x-endora-asset-code-unavailable'], path).toBe('1');
      expect(got.headers, path).toMatchObject({
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
        [ASSET_CODE_HEADER]: 'none',
      });
    }
    // An address that cannot be a code is not asked about.
    expect(backend).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => Promise<Response>]>([
    ['the backend is down', async () => Promise.reject(new Error('refused'))],
    ['it fails', async () => json(500, { error: { code: 'INTERNAL' } })],
    ['it refuses for the moment', async () => json(429, { error: { code: 'RATE_LIMITED' } })],
    ['it has no such route yet', async () => json(404, { error: { code: 'NOT_FOUND' } })],
    ['something else answers', async () => new Response('<html></html>', { status: 200 })],
    ['it names no web address', async () => json(200, { data: { url: 'javascript:alert(1)' } })],
  ])('asks to try again, never "not available", when %s', async (_name, answer) => {
    backend.mockImplementation(answer);
    const got = await open(`/q/${CODE}`);
    expect(got.status).toBe(503);
    expect(got.headers['cache-control']).toBe('no-store');
    expect(got.headers[ASSET_CODE_HEADER]).toBe('none');
  });

  it('leaves other addresses alone, and removes the internal header a visitor sent', async () => {
    const got = await open('/pl/quick-order', { 'x-endora-asset-code-unavailable': '1' });
    expect(got.forwarded?.['x-endora-asset-code-unavailable']).toBeUndefined();
    expect(backend).not.toHaveBeenCalled();
  });
});

describe('what the storefront spells out itself', () => {
  it('is what the contracts say', () => {
    expect(`${ASSET_CODE_SEGMENT}/`).toBe(ASSET_QR_CODE_PATH_PREFIX);
    expect(ASSET_CODE_HEADER).toBe(ASSET_QR_CODE_HEADER);
    for (const character of 'abcdefghijklmnopqrstuvwxyz0123456789-_') {
      const code = character.repeat(ASSET_QR_CODE_LENGTH);
      expect(assetCodeOf(`/q/${code}`), character).toBe(ASSET_QR_CODE_ALPHABET.includes(character) ? code : null);
    }
    expect(assetCodeOf(`/q/${'a'.repeat(ASSET_QR_CODE_LENGTH + 1)}`)).toBeNull();
  });
});
