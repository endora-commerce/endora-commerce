import { describe, expect, it, vi } from 'vitest';
import type {
  CatalogCategoryReadPort,
  CatalogCategoryRecord,
  CmsPageReadPort,
  CmsPageRecord,
} from '@endora-commerce/contracts';
import type { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import { MetaTagResolverService } from './meta-tag-resolver.service.js';

/**
 * PR #2710 review — `storefrontOverrides` describes only a page the request's shopper can open on
 * the request's sales channel (Constitution XII), at a language that channel serves:
 *
 * - a CMS page answers only when it is published, active and served on the request's channel (`CmsPageReadPort.findStorefrontLinks`, the read the megamenu links use);
 * - a category answers only when it and every ancestor are live and active — the walk
 *   `CatalogQueryService.getCategoryPageContent` makes, here over `CatalogCategoryReadPort.ancestorsOf`;
 * - a named language resolves against the channel's languages (exactly, then by base language),
 *   and one the channel does not serve is a 404, never a value taken as given;
 * - an owner module that is not present answers the same 404, decided before its port is asked.
 */

const CHANNEL = { id: '00000000-0000-4000-8000-0000000000c1', languages: ['en-US', 'pl-PL'], defaultLanguage: 'en-US' };
const ID = '00000000-0000-4000-8000-0000000000aa';
const PARENT = '00000000-0000-4000-8000-0000000000ab';

function category(fields: Partial<CatalogCategoryRecord> = {}): CatalogCategoryRecord {
  return {
    id: ID,
    parentCategoryId: null,
    isActive: true,
    deletedAt: null,
    name: { 'en-US': 'Valves' },
    ...fields,
  } as unknown as CatalogCategoryRecord;
}

function page(fields: Partial<CmsPageRecord> = {}): CmsPageRecord {
  return {
    id: ID,
    status: 'published',
    active: true,
    name: 'About',
    languages: ['en-US', 'pl-PL'],
    ...fields,
  } as unknown as CmsPageRecord;
}

function build(options: {
  chain?: CatalogCategoryRecord[];
  page?: CmsPageRecord | null;
  linked?: boolean;
  present?: (id: string) => boolean;
  rows?: Partial<SeoMetaOverride>[];
}) {
  const rows = (options.rows ?? [{ locale: 'pl-PL', title: 'PL title' }]).map((r) => ({
    salesChannelId: null,
    locale: null,
    title: null,
    description: null,
    ogTitle: null,
    ogDescription: null,
    ogImageUrl: null,
    ...r,
  }));
  const categories = { ancestorsOf: vi.fn(async () => options.chain ?? [category()]) };
  const cmsPages = {
    findById: vi.fn(async () => (options.page === undefined ? page() : options.page)),
    findStorefrontLinks: vi.fn(async (ids: readonly string[]) =>
      options.linked === false ? [] : ids.map((id) => ({ id, name: 'About', url: '/about' })),
    ),
  };
  const service = new MetaTagResolverService(
    () => ({ find: async () => rows }) as never,
    {} as never,
    {} as never,
    categories as unknown as CatalogCategoryReadPort,
    cmsPages as unknown as CmsPageReadPort,
    {} as never,
    {} as never,
    options.present ?? (() => true),
  );
  return { service, categories, cmsPages };
}

const read = (
  service: MetaTagResolverService,
  entityType: 'category' | 'cms_page',
  language: { language?: string; acceptLanguage?: string } = { language: 'pl-PL' },
) => service.storefrontOverrides({ entityType, entityId: ID, channel: CHANNEL, ...language });

const notFound = expect.objectContaining({ statusCode: 404 });

describe('storefrontOverrides — a CMS page on the request channel (#2710 item 1)', () => {
  it('answers a published, active page the channel serves in the language', async () => {
    const { service, cmsPages } = build({});
    await expect(read(service, 'cms_page')).resolves.toMatchObject({ language: 'pl-PL', title: 'PL title' });
    expect(cmsPages.findStorefrontLinks).toHaveBeenCalledWith([ID], { salesChannelId: CHANNEL.id, language: 'pl-PL' });
  });

  it('is 404 for a page the request channel does not serve', async () => {
    await expect(read(build({ linked: false }).service, 'cms_page')).rejects.toEqual(notFound);
  });

  it('is 404 for a page that is published but inactive, or not published', async () => {
    await expect(read(build({ page: page({ active: false }) }).service, 'cms_page')).rejects.toEqual(notFound);
    await expect(read(build({ page: page({ status: 'draft' }) }).service, 'cms_page')).rejects.toEqual(notFound);
    await expect(read(build({ page: page({ status: 'archived' }) }).service, 'cms_page')).rejects.toEqual(notFound);
    await expect(read(build({ page: null }).service, 'cms_page')).rejects.toEqual(notFound);
  });

  it('is 404 without asking cms while cms is not present', async () => {
    const { service, cmsPages } = build({ present: (id) => id !== 'cms' });
    await expect(read(service, 'cms_page')).rejects.toEqual(notFound);
    expect(cmsPages.findById).not.toHaveBeenCalled();
    expect(cmsPages.findStorefrontLinks).not.toHaveBeenCalled();
  });
});

describe('storefrontOverrides — a category and its ancestors (#2710 item 2)', () => {
  it('answers a category whose chain to the root is live and active', async () => {
    const chain = [category({ parentCategoryId: PARENT }), category({ id: PARENT })];
    await expect(read(build({ chain }).service, 'category')).resolves.toMatchObject({ title: 'PL title' });
  });

  it('is 404 under an inactive or deleted ancestor', async () => {
    const inactive = [category({ parentCategoryId: PARENT }), category({ id: PARENT, isActive: false })];
    const deleted = [category({ parentCategoryId: PARENT }), category({ id: PARENT, deletedAt: new Date() })];
    await expect(read(build({ chain: inactive }).service, 'category')).rejects.toEqual(notFound);
    await expect(read(build({ chain: deleted }).service, 'category')).rejects.toEqual(notFound);
  });

  it('is 404 for an inactive, deleted or unknown category, and for a chain that never reaches a root', async () => {
    await expect(read(build({ chain: [category({ isActive: false })] }).service, 'category')).rejects.toEqual(notFound);
    await expect(read(build({ chain: [category({ deletedAt: new Date() })] }).service, 'category')).rejects.toEqual(notFound);
    await expect(read(build({ chain: [] }).service, 'category')).rejects.toEqual(notFound);
    // The parent row is missing (or the walk was cut short): no root, no page.
    await expect(read(build({ chain: [category({ parentCategoryId: PARENT })] }).service, 'category')).rejects.toEqual(notFound);
  });

  it('is 404 without asking catalog while catalog is not present', async () => {
    const { service, categories } = build({ present: (id) => id !== 'catalog' });
    await expect(read(service, 'category')).rejects.toEqual(notFound);
    expect(categories.ancestorsOf).not.toHaveBeenCalled();
  });
});

describe('storefrontOverrides — the language (#2710 item 3)', () => {
  it("resolves a named language to the channel's spelling, exactly or by base language", async () => {
    const { service } = build({});
    await expect(read(service, 'category', { language: 'pl-pl' })).resolves.toMatchObject({ language: 'pl-PL' });
    await expect(read(service, 'category', { language: 'pl' })).resolves.toMatchObject({ language: 'pl-PL' });
  });

  it('is 404 for a named language the channel does not serve', async () => {
    const { service } = build({ rows: [{ locale: 'de-DE', title: 'DE' }] });
    await expect(read(service, 'category', { language: 'de-DE' })).rejects.toEqual(notFound);
    await expect(read(service, 'category', { language: 'xx-YY' })).rejects.toEqual(notFound);
  });

  it('without a named language, takes Accept-Language matched to the channel, else its default', async () => {
    const { service } = build({});
    await expect(read(service, 'category', { acceptLanguage: 'pl-PL,en;q=0.5' })).resolves.toMatchObject({
      language: 'pl-PL',
      title: 'PL title',
    });
    await expect(read(service, 'category', { acceptLanguage: 'de-DE' })).resolves.toMatchObject({
      language: 'en-US',
      title: null,
    });
  });
});
