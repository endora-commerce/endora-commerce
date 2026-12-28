import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CmsFooterPages, CmsPageIndexResponse } from '@endora-commerce/contracts';

/**
 * The pages an operator chose for the footer (issue #3044), from the backend's answer to the rendered
 * links. With nothing chosen the footer is the one a shop had before the choice existed.
 */

const reads = vi.hoisted(() => ({ getCmsFooterIndex: vi.fn() }));
vi.mock('../../lib/api/catalog', () => ({ getCategoryTree: async () => [] }));
vi.mock('../../lib/api/cms', () => reads);
vi.mock('../../lib/api/customer-registration', () => ({
  getCustomerRegistrationOptions: async () => ({ allowRegistrationWithoutOrganization: true }),
}));

const { getFooterLinks } = await import('../../lib/footer-links');
const { Footer } = await import('../../components/Footer');

const indexed = (slug: string, english?: string) => ({
  slug,
  alternates: [
    { language: 'pl-PL', url: `/pl/${slug}` },
    ...(english ? [{ language: 'en-US', url: `/en/${english}` }] : []),
  ],
  updatedAt: '2026-12-28T00:00:00.000Z',
});
const PAGES = [
  indexed('dostawa', 'delivery'),
  indexed('pomoc', 'help'),
  indexed('regulamin', 'terms'),
  indexed('polityka-prywatnosci', 'privacy'),
  indexed('cookies', 'cookies'),
];
const chosen = (slug: string, name: string, english?: [string, string]) => ({
  links: [
    { language: 'pl-PL', name, url: `/pl/${slug}` },
    ...(english ? [{ language: 'en-US', name: english[1], url: `/en/${english[0]}` }] : []),
  ],
});
const STORE = chosen('sklepy', 'Nasze sklepy', ['stores', 'Our stores']);
const IMPRINT = chosen('dane-firmy', 'Dane firmy');
const TERMS = chosen('regulamin', 'Regulamin sklepu', ['terms', 'Shop terms']);

const MODULES = (cms: boolean) => ({ isPresent: (id: string) => id !== 'cms' || cms }) as never;

async function footer(footerPages: CmsFooterPages | undefined, { locale = 'pl-PL', cms = true } = {}): Promise<string> {
  const index: CmsPageIndexResponse = { pages: PAGES, ...(footerPages ? { footer: footerPages } : {}) };
  reads.getCmsFooterIndex.mockResolvedValue(index);
  const links = await getFooterLinks({ salesChannelCode: 'web', locale }, locale, true, MODULES(cms));
  return renderToString(<Footer links={links} locale={locale} modules={MODULES(cms)} />);
}

/** The links after the contact link: the support pages, then the legal row. */
function pagesIn(html: string): string[] {
  const all = [...html.matchAll(/href="(\/[^"]*)"[^>]*>([^<]*)<\/a>/g)].map((m) => `${m[1]} ${m[2]}`);
  const contact = all.findIndex((link) => /^(\/\w\w)?\/kontakt /.test(link));
  expect(contact).toBeGreaterThan(-1);
  return all.slice(contact + 1).filter((link) => !link.includes('/withdraw '));
}

const LEGAL = ['/pl/regulamin Regulamin', '/pl/polityka-prywatnosci Polityka prywatności', '/pl/cookies Cookies'];

beforeEach(() => reads.getCmsFooterIndex.mockReset());

describe('the footer pages an operator chose', () => {
  it('is the same footer with nothing chosen as with a backend that knows no choice', async () => {
    const before = await footer(undefined);
    expect(pagesIn(before)).toEqual(['/pl/dostawa Dostawa i płatności', '/pl/pomoc Centrum pomocy', ...LEGAL]);
    expect(await footer({ support: null, legal: [] })).toBe(before);
    expect(await footer({ support: null, legal: [] }, { locale: 'en-US' })).toBe(await footer(undefined, { locale: 'en-US' }));
  });

  it('links the chosen support pages in place of the default ones, in order and by name', async () => {
    const html = await footer({ support: [STORE, IMPRINT], legal: [] });
    expect(pagesIn(html)).toEqual(['/pl/sklepy Nasze sklepy', '/pl/dane-firmy Dane firmy', ...LEGAL]);
  });

  it('links no support page when none was chosen on purpose, and keeps the contact link', async () => {
    expect(pagesIn(await footer({ support: [], legal: [] }))).toEqual(LEGAL);
  });

  it('adds legal pages before the ones that always stay, and names a chosen one of them once', async () => {
    const html = await footer({ support: [], legal: [IMPRINT, TERMS] });
    expect(pagesIn(html)).toEqual(['/pl/dane-firmy Dane firmy', '/pl/regulamin Regulamin sklepu', ...LEGAL.slice(1)]);
  });

  it('leaves a default support link out when the page is chosen for the legal row', async () => {
    const html = await footer({ support: null, legal: [chosen('pomoc', 'Pomoc dla kupujących')] });
    expect(pagesIn(html)).toEqual(['/pl/dostawa Dostawa i płatności', '/pl/pomoc Pomoc dla kupujących', ...LEGAL]);
  });

  it('keeps the contact and the withdrawal link whatever is chosen', async () => {
    const html = await footer({ support: [], legal: [] });
    expect(html).toMatch(/href="[^"]*\/kontakt"/);
    expect(html).toMatch(/href="[^"]*\/withdraw"/);
  });

  it('uses the name and address of the visitor\'s language, and leaves out a page without it', async () => {
    const html = await footer({ support: [IMPRINT, STORE], legal: [] }, { locale: 'en-US' });
    expect(pagesIn(html).slice(0, 1)).toEqual(['/en/stores Our stores']);
    expect(html).not.toContain('Dane firmy');
  });

  it('asks for nothing and links no page while the CMS is off', async () => {
    expect(pagesIn(await footer({ support: [STORE], legal: [IMPRINT] }, { cms: false }))).toEqual([]);
    expect(reads.getCmsFooterIndex).not.toHaveBeenCalled();
  });
});
