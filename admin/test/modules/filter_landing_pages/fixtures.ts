import type { AdminFilterLandingPage, AdminFilterLandingPageListItem } from '@endora-commerce/contracts';

/**
 * Shared data of the filter landing page screen tests (`specs/218-filter-landing-pages/` T030, T031):
 * two sales channels, a category tree of two, one filterable attribute and the pages built on them.
 */

export const RETAIL = '00000000-0000-4000-8000-0000000000c1';
export const WHOLESALE = '00000000-0000-4000-8000-0000000000c2';
export const DRILLS = '00000000-0000-4000-8000-0000000000d1';
export const SAWS = '00000000-0000-4000-8000-0000000000d2';
export const PAGE_1 = '00000000-0000-4000-8000-0000000000a1';
export const PAGE_2 = '00000000-0000-4000-8000-0000000000a2';
export const PAGE_3 = '00000000-0000-4000-8000-0000000000a3';
export const HOLDER = '00000000-0000-4000-8000-0000000000a9';

export const CHANNELS = [
  { id: RETAIL, code: 'retail', name: { en: 'Retail shop', pl: 'Sklep detaliczny' }, active: true, defaultLanguage: 'pl-PL' },
  { id: WHOLESALE, code: 'wholesale', name: { en: 'Wholesale', pl: 'Hurt' }, active: true, defaultLanguage: 'en-US' },
];

export const CHANNEL_LANGUAGES: Record<string, string[]> = { retail: ['pl-PL', 'en-US'], wholesale: ['en-US'] };

export const CATEGORIES = [
  { id: DRILLS, name: { en: 'Drills', pl: 'Wiertarki' }, slug: 'drills', parentCategoryId: null },
  { id: SAWS, name: { en: 'Saws', pl: 'Piły' }, slug: 'saws', parentCategoryId: null },
];

export const ATTRIBUTES = [
  {
    attributeKey: 'brand',
    label: 'Brand',
    valueType: 'select' as const,
    options: [
      { value: 'bosch', label: 'Bosch' },
      { value: 'makita', label: 'Makita' },
    ],
  },
  { attributeKey: 'cordless', label: 'Cordless', valueType: 'boolean' as const, options: [{ value: 'true', label: 'true' }, { value: 'false', label: 'false' }] },
];

type Version = AdminFilterLandingPage['languages'][number];

export function version(overrides: Partial<Version> = {}): Version {
  return {
    languageCode: 'pl-PL',
    slug: 'bosch',
    title: 'Wiertarki Bosch',
    metaDescription: null,
    heading: 'Wiertarki Bosch',
    introContent: null,
    footerContent: null,
    path: '/c/wiertarki/bosch',
    servable: true,
    contentChangedAt: '2026-12-20T10:00:00.000Z',
    ...overrides,
  };
}

export function page(overrides: Partial<AdminFilterLandingPage> = {}): AdminFilterLandingPage {
  return {
    id: PAGE_1,
    salesChannelId: RETAIL,
    categoryId: DRILLS,
    code: 'drills-bosch',
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    signature: 'brand=bosch',
    isActive: true,
    position: 0,
    version: 3,
    state: 'ok',
    stateReasons: [],
    languages: [version(), version({ languageCode: 'en-US', slug: 'bosch', title: 'Bosch drills', heading: 'Bosch drills', path: '/en/c/drills/bosch' })],
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-21T10:00:00.000Z',
    ...overrides,
  };
}

/** A list row: the page without its documents. */
export function listItem(overrides: Partial<AdminFilterLandingPage> = {}): AdminFilterLandingPageListItem {
  const full = page(overrides);
  return { ...full, languages: full.languages.map(({ introContent: _intro, footerContent: _footer, ...rest }) => rest) };
}
