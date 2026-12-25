import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The product page's head: read anonymously, and as the buyer only on a channel closed to anonymous visitors. */

const ctx: { locale: string; viewerSession?: string } = { locale: 'pl-PL' };
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { ...ctx },
    anonymousAccess: !closed,
    locale: 'pl-PL',
    modules: { isPresent: () => false, presentIds: [], absentIds: [] },
    urlState: { languages: [], aliases: [], current: 'pl-PL' },
  }),
}));

const { StorefrontApiError } = await import('../../lib/api/client');
let closed = false;
const readers: (string | undefined)[] = [];
vi.mock('../../lib/api/catalog', async (original) => ({
  ...(await original<object>()),
  resolveProductKey: async (_key: string, reader: { viewerSession?: string }) => {
    readers.push(reader.viewerSession);
    if (closed && !reader.viewerSession) throw new StorefrontApiError(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED', 'x');
    return { kind: 'product', productId: 'p1' };
  },
  getProductBySlug: async () => ({
    variants: [],
    paths: { canonical: '/pl/p/wiertarka', alternates: [] },
    seo: { metaTitle: 'Wiertarka', metaDescription: null, openGraph: { title: 'Wiertarka', description: null, imageUrl: null } },
  }),
}));

const { generateMetadata } = await import('../../app/(catalog)/p/[slug]/page');
const title = async () => (await generateMetadata({ params: Promise.resolve({ slug: 'wiertarka' }) } as never)).title;

beforeEach(() => {
  readers.length = 0;
  delete ctx.viewerSession;
});

describe('the product head', () => {
  it('stays the anonymous answer on an open channel, for a signed-in buyer too', async () => {
    closed = false;
    ctx.viewerSession = 'a';
    expect(await title()).toBe('Wiertarka');
    expect(readers).toEqual([undefined]);
  });

  it('names the product to a signed-in buyer of a closed channel, and tells an anonymous visitor nothing', async () => {
    closed = true;
    ctx.viewerSession = 'a';
    expect(await title()).toBe('Wiertarka');
    expect(readers).toEqual(['a']);
    delete ctx.viewerSession;
    expect(await title()).toBe('Nie znaleziono produktu');
  });
});
