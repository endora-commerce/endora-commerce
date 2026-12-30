import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryNode, CmsPageIndexEntry } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * The footer's links come from what the channel serves: its first top-level categories, and those of
 * the seven looked-for CMS pages that are published in the page's language, at the backend's address.
 */

const reads = vi.hoisted(() => ({ getCategoryTree: vi.fn(), getCmsFooterIndex: vi.fn(), registration: vi.fn() }));
vi.mock('../../lib/api/catalog', () => ({ getCategoryTree: reads.getCategoryTree }));
vi.mock('../../lib/api/cms', () => ({ getCmsFooterIndex: reads.getCmsFooterIndex }));

vi.mock('../../lib/api/customer-registration', () => ({ getCustomerRegistrationOptions: reads.registration }));

const { getFooterLinks } = await import('../../lib/footer-links');

const category = (urlKey: string): CategoryNode => ({
  id: urlKey, slug: urlKey, urlKey, name: urlKey.toUpperCase(), productCount: 1, sortOrder: 0, children: [],
});
const page = (slug: string, alternates: Record<string, string>): CmsPageIndexEntry => ({
  slug,
  alternates: Object.entries(alternates).map(([language, url]) => ({ language, url })),
  updatedAt: '2026-12-24T00:00:00.000Z',
});
const PAGES = [
  page('regulamin', { 'pl-PL': '/pl/regulamin', 'en-US': '/en/terms' }),
  page('dostawa', { 'pl-PL': '/pl/pomoc/dostawa' }),
  page('promocja', { 'pl-PL': '/pl/promocja', 'en-US': '/en/promo' }),
];
const links = (locale: string, open = true, cms = true) =>
  getFooterLinks({ salesChannelCode: 'web', locale }, locale, open, { isPresent: () => cms });

beforeEach(() => {
  reads.getCategoryTree.mockReset().mockResolvedValue(['a', 'b', 'c', 'd', 'e'].map(category));
  reads.getCmsFooterIndex.mockReset().mockResolvedValue({ pages: PAGES });
  reads.registration.mockReset().mockResolvedValue({ allowRegistrationWithoutOrganization: false });
});

describe('getFooterLinks', () => {
  it.each([
    [{ allowRegistrationWithoutOrganization: true }, true],
    [{ allowRegistrationWithoutOrganization: false }, false],
    [{ allowRegistrationWithoutOrganization: false, personalAccountExists: false }, false],
    [{ allowRegistrationWithoutOrganization: false, personalAccountExists: true }, true],
    [null, true],
  ])('says whether the shop sells to consumers, for the way to withdraw from a contract: %j', async (answer, expected) => {
    reads.registration.mockResolvedValue(answer);
    expect((await links('pl-PL')).consumers).toBe(expected);
  });

  it('names the first four top-level categories at their address on the channel', async () => {
    expect((await links('pl-PL')).categories).toEqual([
      { path: '/c/a', name: 'A' }, { path: '/c/b', name: 'B' }, { path: '/c/c', name: 'C' }, { path: '/c/d', name: 'D' },
    ]);
  });

  it('names the children of a single top-level category, and that category when it has none', async () => {
    const root = category('catalog');
    reads.getCategoryTree.mockResolvedValue([{ ...root, children: [category('a'), category('b')] }]);
    expect((await links('pl-PL')).categories.map((c) => c.path)).toEqual(['/c/a', '/c/b']);
    reads.getCategoryTree.mockResolvedValue([root]);
    expect((await links('pl-PL')).categories.map((c) => c.path)).toEqual(['/c/catalog']);
  });

  it('names each looked-for page at its address in the page\'s language, and no other page', async () => {
    expect((await links('pl-PL')).pages).toEqual({ regulamin: '/pl/regulamin', dostawa: '/pl/pomoc/dostawa' });
  });

  it('gives an English page its English address, and no link to a page without an English version', async () => {
    expect((await links('en-US')).pages).toEqual({ regulamin: '/en/terms' });
  });

  it('finds a page by the slug one of its languages has', async () => {
    reads.getCmsFooterIndex.mockResolvedValue({ pages: [page('terms', { 'pl-PL': '/pl/regulamin', 'en-US': '/en/terms' })] });
    expect((await links('en-US')).pages).toEqual({ regulamin: '/en/terms' });
  });

  it.each([
    ['a failed read', new Error('backend down')],
    ['the module switched off', new StorefrontApiError(503, 'MODULE_DISABLED', 'off')],
  ])('leaves a group out on %s, and keeps the other', async (_name, err) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    reads.getCmsFooterIndex.mockRejectedValue(err);
    expect(await links('pl-PL')).toMatchObject({ pages: {}, categories: { length: 4 } });
    reads.getCmsFooterIndex.mockResolvedValue({ pages: PAGES });
    reads.getCategoryTree.mockRejectedValue(err);
    expect(await links('pl-PL')).toMatchObject({ pages: { regulamin: '/pl/regulamin' }, categories: [] });
    warn.mockRestore();
  });

  it('does not ask a closed channel for a tree it would refuse on every view', async () => {
    expect((await links('pl-PL', false)).categories).toEqual([]);
    expect(reads.getCategoryTree).not.toHaveBeenCalled();
  });

  it('keeps the pages on a closed channel, and reads none while the CMS is off', async () => {
    expect((await links('pl-PL', false)).pages).toMatchObject({ regulamin: '/pl/regulamin' });
    expect(reads.getCmsFooterIndex).toHaveBeenCalledWith(expect.arrayContaining(['regulamin', 'cookies']), expect.anything(), false);
    reads.getCmsFooterIndex.mockClear();
    expect((await links('pl-PL', true, false)).pages).toEqual({});
    expect(reads.getCmsFooterIndex).not.toHaveBeenCalled();
  });
});
