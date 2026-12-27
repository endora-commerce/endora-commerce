import { beforeEach, describe, expect, it, vi } from 'vitest';
import { categoryForKey } from '../../app/(catalog)/c/[slug]/resolution';
import { landingAddress } from '../../app/(catalog)/c/[slug]/[landing]/resolution';
import { productIdForKey } from '../../app/(catalog)/p/[slug]/resolution';
import { getBlogBySlug, getBlogIndex, getBlogTagByCode } from '../../lib/api/blog';
import { getCategoryTree, resolveCategoryKey } from '../../lib/api/catalog';
import { apiGet, apiGetForViewer, type RequestContext } from '../../lib/api/client';
import { getHomepageConfig } from '../../lib/api/homepage';
import { listDeliveryMethods, listPaymentMethods } from '../../lib/api/methods';

/**
 * The public reads on a sales channel closed to anonymous visitors
 * (`specs/154-sales-channel-access/`): a signed-in buyer is answered, and nothing read with a
 * session reaches a cache another visitor reads.
 *
 * The stub plays the backend and Next's Data Cache together: a request with a `revalidate` window
 * is stored under its URL whoever sends it, one with `no-store` never is, and a refusal is not
 * stored either.
 */

// React's `cache` remembers only within a server render: each `newRender()` starts another one.
const render = vi.hoisted(() => ({ values: new Map<unknown, unknown>() }));
vi.mock('react', async (original) => ({
  ...(await original<object>()),
  cache: (fn: () => unknown) => () => {
    if (!render.values.has(fn)) render.values.set(fn, fn());
    return render.values.get(fn);
  },
}));
const notFound = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../../lib/redirects/lazy-resolve', () => ({ notFoundOrRedirect: notFound }));
const newRender = () => render.values.clear();

let closed = false;
let closedToAll = false;
let dataCache = new Map<string, unknown>();
let sent: { url: string; cookie: string | undefined; init: RequestInit & { next?: unknown } }[] = [];

beforeEach(() => {
  closed = false;
  closedToAll = false;
  dataCache = new Map();
  sent = [];
  newRender();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit & { next?: unknown }) => {
    const shared = init.next !== undefined && init.cache !== 'no-store';
    if (shared && dataCache.has(url)) return Response.json(dataCache.get(url));
    const cookie = (init.headers as Record<string, string>)['Cookie'];
    sent.push({ url, cookie, init });
    if (closedToAll || (closed && cookie === undefined)) {
      return Response.json({ error: { code: 'SALES_CHANNEL_SIGN_IN_REQUIRED', message: 'x' } }, { status: 403 });
    }
    const body = { data: { readBy: cookie ?? 'anonymous' } };
    if (shared) dataCache.set(url, body);
    return Response.json(body);
  });
});

const ANONYMOUS: RequestContext = { salesChannelCode: 'b2b', locale: 'pl-PL' };
const buyer = (session: string): RequestContext => ({ ...ANONYMOUS, viewerSession: session });
const REFUSED = { status: 403, code: 'SALES_CHANNEL_SIGN_IN_REQUIRED' };
const EVERY_MODULE = { isPresent: () => true } as never;
const SHARED = { revalidate: 300, tags: ['t'] };

describe('a public read on a closed channel', () => {
  beforeEach(() => {
    closed = true;
  });

  it.each<[string, (ctx: RequestContext) => Promise<unknown>]>([
    ['home page setting', getHomepageConfig],
    ['category tree', getCategoryTree],
    ['category key', (ctx) => resolveCategoryKey('tools', ctx)],
    ['blog index', (ctx) => getBlogIndex(ctx, undefined)],
  ])('answers a signed-in buyer, and refuses an anonymous visitor: %s', async (_name, read) => {
    await expect(read(buyer('a'))).resolves.toBeDefined();
    expect(sent.map(({ cookie }) => cookie)).toEqual([undefined, 'b2b_session=a']);
    newRender();
    await expect(read(ANONYMOUS)).rejects.toMatchObject(REFUSED);
  });

  it.each([
    ['delivery methods', listDeliveryMethods],
    ['payment methods', listPaymentMethods],
  ])('reads %s as the signed-in buyer at once, and refuses an anonymous visitor', async (_name, read) => {
    await expect(read(buyer('a'))).resolves.toBeDefined();
    expect(sent.map(({ cookie }) => cookie)).toEqual(['b2b_session=a']);
    expect(sent[0]!.init).toMatchObject({ cache: 'no-store' });
    newRender();
    await expect(read(ANONYMOUS)).rejects.toMatchObject(REFUSED);
    expect(sent.map(({ cookie }) => cookie)).toEqual(['b2b_session=a', undefined]);
  });

  // The middleware sends an anonymous visitor to sign in, except from a file-like address (`/blog/x.jpg`).
  it.each<[string, (ctx: RequestContext) => Promise<unknown>]>([
    ['blog entry', (ctx) => getBlogBySlug('x.jpg', ctx, undefined)],
    ['blog tag', (ctx) => getBlogTagByCode('x.jpg', ctx, undefined)],
    ['category', (ctx) => categoryForKey('x.jpg', ctx)],
    ['product', (ctx) => productIdForKey('x.jpg', ctx)],
    ['landing page', async (ctx) => ((await landingAddress('tools', 'x.jpg', ctx, EVERY_MODULE)).kind === 'missing' ? null : 'found')],
  ])('reads as not found to an anonymous visitor: %s', async (_name, read) => {
    notFound.mockClear();
    expect((await read(ANONYMOUS)) ?? null).toBeNull();
    expect(sent).toHaveLength(1);
    // An expired session is no visitor's 404: the root layout sends it to sign in again.
    newRender();
    closedToAll = true;
    await expect(read(buyer('expired'))).rejects.toMatchObject(REFUSED);
  });

  it('keeps no answer read with a session: two buyers each get their own, an anonymous visitor none', async () => {
    const answers: unknown[] = [];
    for (const session of ['a', 'b']) {
      newRender();
      answers.push(await apiGet('/x', buyer(session), SHARED));
    }
    expect(answers).toEqual([{ data: { readBy: 'b2b_session=a' } }, { data: { readBy: 'b2b_session=b' } }]);
    newRender();
    await expect(apiGet('/x', ANONYMOUS, SHARED)).rejects.toMatchObject(REFUSED);

    expect(dataCache.size).toBe(0);
    for (const { cookie, init } of sent) {
      if (cookie !== undefined) expect(init).toMatchObject({ cache: 'no-store' });
      expect(cookie !== undefined && 'next' in init).toBe(false);
    }
  });

  it('asks anonymously once per page, not once per read', async () => {
    await apiGet('/x', buyer('a'), SHARED);
    await apiGet('/y', buyer('a'), SHARED);
    expect(sent.map(({ url, cookie }) => [new URL(url).pathname, cookie])).toEqual([
      ['/x', undefined],
      ['/x', 'b2b_session=a'],
      ['/y', 'b2b_session=a'],
    ]);
    // The next page asks again: the channel may have been opened since.
    closed = false;
    newRender();
    await apiGet('/x', buyer('a'), SHARED);
    expect(sent.at(-1)!.cookie).toBeUndefined();
  });

  it('gives a refused session’s own refusal, after one repeat', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push({ url: '', cookie: (init.headers as Record<string, string>)['Cookie'], init });
      const code = sent.length === 1 ? 'SALES_CHANNEL_SIGN_IN_REQUIRED' : 'SALES_CHANNEL_NOT_PERMITTED';
      return Response.json({ error: { code, message: 'x' } }, { status: 403 });
    });
    await expect(apiGet('/x', buyer('a'), SHARED)).rejects.toMatchObject({ code: 'SALES_CHANNEL_NOT_PERMITTED' });
    expect(sent).toHaveLength(2);
  });
});

describe('the same read on an open channel', () => {
  it('sends one anonymous request for a buyer, and the next visitors share its answer', async () => {
    const answer = await apiGet('/x', buyer('a'), SHARED);
    newRender();
    expect(await apiGet('/x', buyer('b'), SHARED)).toEqual(answer);
    expect(await apiGet('/x', ANONYMOUS, SHARED)).toEqual(answer);
    expect(answer).toEqual({ data: { readBy: 'anonymous' } });
    expect(sent).toHaveLength(1);
  });

  it('keeps a viewer read out of the shared answer, as before', async () => {
    await apiGetForViewer('/x', buyer('a'), SHARED);
    expect(sent.map(({ cookie }) => cookie)).toEqual(['b2b_session=a']);
    expect(dataCache.size).toBe(0);
  });
});
