import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelUrlLanguage } from '@endora-commerce/contracts';
import { Breadcrumbs } from '../../components/Breadcrumbs';
import { LocalePathProvider } from '../../lib/i18n/localized-link';

/**
 * Issue #2879 — the `BreadcrumbList` JSON-LD names each crumb by the same
 * absolute URL as the visible crumb link, language prefix included. On a page
 * served under `/en`, an `item` without the prefix points a crawler at the
 * default language's address.
 */

const ORIGIN = 'https://shop.example.com';
let previousSiteUrl: string | undefined;

beforeEach(() => {
  previousSiteUrl = process.env['NEXT_PUBLIC_SITE_URL'];
  process.env['NEXT_PUBLIC_SITE_URL'] = ORIGIN;
});
afterEach(() => {
  if (previousSiteUrl === undefined) delete process.env['NEXT_PUBLIC_SITE_URL'];
  else process.env['NEXT_PUBLIC_SITE_URL'] = previousSiteUrl;
});

const CRUMBS = [
  { href: '/', label: 'Home' },
  { href: '/c/drill-drivers', label: 'Drill drivers' },
  { href: '/p/cordless-drill', label: 'Cordless drill' },
];

function render(languages: ChannelUrlLanguage[], current: string): string {
  return renderToString(
    <LocalePathProvider value={{ languages, aliases: [], current }}>
      <Breadcrumbs locale={current} origin={ORIGIN} crumbs={CRUMBS} />
    </LocalePathProvider>,
  );
}

function jsonLdItems(html: string): Array<string | undefined> {
  const match = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html);
  expect(match).not.toBeNull();
  const data = JSON.parse(match![1]!) as { itemListElement: Array<{ item?: string }> };
  return data.itemListElement.map((element) => element.item);
}

function visibleHrefs(html: string): string[] {
  return [...html.matchAll(/<a[^>]*href="([^"]+)"/g)].map((m) => m[1]!);
}

describe('Breadcrumbs JSON-LD under a language prefix (issue #2879)', () => {
  const plEnPrefixed: ChannelUrlLanguage[] = [
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
    { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
  ];
  const plDefaultUnprefixed: ChannelUrlLanguage[] = [
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: false, isDefault: true },
    { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
  ];

  it('prefixes every item with the page language, as the visible links are', () => {
    const html = render(plEnPrefixed, 'en-US');
    expect(jsonLdItems(html)).toEqual([
      `${ORIGIN}/en`,
      `${ORIGIN}/en/c/drill-drivers`,
      `${ORIGIN}/en/p/cordless-drill`,
    ]);
    // The two linked crumbs: each JSON-LD item is the visible link made absolute.
    expect(visibleHrefs(html).map((href) => new URL(href, ORIGIN).toString())).toEqual(jsonLdItems(html).slice(0, 2));
  });

  it('leaves the items unprefixed for a language served without a prefix', () => {
    expect(jsonLdItems(render(plDefaultUnprefixed, 'pl-PL'))).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/c/drill-drivers`,
      `${ORIGIN}/p/cordless-drill`,
    ]);
  });

  it('keeps no item for a crumb with nowhere to go', () => {
    const html = renderToString(
      <LocalePathProvider value={{ languages: plEnPrefixed, aliases: [], current: 'en-US' }}>
        <Breadcrumbs locale="en-US" origin={ORIGIN} crumbs={[{ href: '/', label: 'Home' }, { href: null, label: 'Hidden' }, { href: '/leaf', label: 'Leaf' }]} />
      </LocalePathProvider>,
    );
    expect(jsonLdItems(html)).toEqual([`${ORIGIN}/en`, undefined, `${ORIGIN}/en/leaf`]);
  });

  it('leaves a crumb that already carries a prefix as it is, as blog crumbs do', () => {
    const html = renderToString(
      <LocalePathProvider value={{ languages: plEnPrefixed, aliases: [], current: 'en-US' }}>
        <Breadcrumbs locale="en-US" origin={ORIGIN} crumbs={[{ href: '/en/blog', label: 'Blog' }, { href: '/en/blog/tools', label: 'Tools' }]} />
      </LocalePathProvider>,
    );
    expect(jsonLdItems(html)).toEqual([`${ORIGIN}/en/blog`, `${ORIGIN}/en/blog/tools`]);
  });
});
