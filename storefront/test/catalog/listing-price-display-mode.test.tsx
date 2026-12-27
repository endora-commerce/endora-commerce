import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DisplayMode, ProductSummary, SearchSuggestItem } from '@endora-commerce/contracts';
import { priceFieldBasis } from '../../lib/catalog-price-query';
import { FilterPanel } from '../../components/FilterPanel';
import { GroupedSummary } from '../../components/GroupedSummary';
import { ProductCard } from '../../components/ProductCard';
import { ProductLinksSections } from '../../components/ProductLinksSections';
import { ProductRow } from '../../components/ProductRow';
import { renderSuggestionPrice } from '../../components/SearchAutocomplete';
import { VariantPicker } from '../../components/VariantPicker';
import { PriceTag } from '../../components/PriceTag';
import { moduleActionPresence } from '../../lib/module-action-presence';
import { withDisplayPrice } from '../../lib/page-builder/display-price';

/**
 * A listing follows the display mode the product page follows. On a store that shows gross prices the
 * cards showed the net amount in large print, so the same product cost less in the listing than on its
 * own page. The two other modes keep what they showed.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

const PRESENCE = moduleActionPresence({ isPresent: (id) => id !== 'comparisons' });
const PLN = (amount: string) => ({ amount, currency: 'PLN' });

/** Net 100.00 (gross 123.00 at 23 %), charged 80.00 (98.40) on sale; the list price 120.00 (147.60). */
function product(
  mode: DisplayMode,
  o: { sale?: boolean; list?: boolean; varies?: boolean; vatRate?: number | null } = {},
): ProductSummary {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    sku: 'SKU-1',
    type: 'simple',
    name: 'Drill',
    slug: 'drill',
    summary: null,
    categorySlugs: [],
    primaryAssetUrl: null,
    price: { amount: o.sale ? 80 : 100, currency: 'PLN' },
    ...(o.sale ? { compareAtPrice: { amount: 100, currency: 'PLN' } } : {}),
    ...(o.varies ? { priceVariesByVariant: true } : {}),
    stockIndicator: null,
    stockLevel: null,
    minOrderQuantity: null,
    vatRate: o.vatRate === undefined ? 0.23 : o.vatRate,
    resolvedPrice: {
      basePrice: PLN('100.0000'),
      salePrice: o.sale ? PLN('80.0000') : null,
      displayMode: mode,
      ...(o.list ? { listPrice: PLN('120.0000') } : {}),
    },
  } as ProductSummary;
}

const text = (html: string): string =>
  html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\u00a0|\u202f/g, ' ').replace(/\s+/g, ' ').trim();
const amounts = (out: string): string[] => out.match(/\d+[.,]\d{2}/g) ?? [];

const cards: Record<string, (p: ProductSummary, locale: string) => string> = {
  'the card': (p, locale) =>
    text(renderToString(<ProductCard presence={PRESENCE} product={p} locale={locale} salesChannelCode={undefined} />)),
  'the list row': (p, locale) => text(renderToString(<ProductRow presence={PRESENCE} product={p} locale={locale} />)),
};
const page = (p: ProductSummary, locale: string): string =>
  text(
    renderToString(
      <PriceTag quoteRequests price={p.price} resolved={p.resolvedPrice ?? null} vatRate={p.vatRate ?? null} locale={locale} variant="pdp" />,
    ),
  );

describe.each(Object.entries(cards))('%s on a store that shows gross prices', (_name, render) => {
  it('shows the gross and no net, in both languages', () => {
    expect(amounts(render(product('gross_only'), 'pl-PL'))).toEqual(['123,00']);
    expect(render(product('gross_only'), 'pl-PL')).toContain('brutto');
    expect(amounts(render(product('gross_only'), 'en-US'))).toEqual(['123.00']);
    expect(render(product('gross_only'), 'en-US')).toContain('gross');
  });

  it('strikes through a price of the same kind as the main one', () => {
    expect(amounts(render(product('gross_only', { sale: true }), 'pl-PL'))).toEqual(['123,00', '98,40']);
  });

  it('shows the list price as gross too', () => {
    expect(amounts(render(product('gross_only', { list: true }), 'pl-PL'))).toEqual(['147,60', '123,00']);
    expect(amounts(render(product('gross_only', { list: true, sale: true }), 'pl-PL'))).toEqual(['147,60', '98,40']);
  });

  it.each([{}, { sale: true }, { list: true }, { sale: true, list: true }, { vatRate: null }, { vatRate: 0.08 }])(
    'shows the amounts the product page shows (%o)',
    (o) => {
      const p = product('gross_only', o);
      expect(amounts(render(p, 'pl-PL'))).toEqual(amounts(page(p, 'pl-PL')));
    },
  );

  it('without a VAT rate shows the net, labelled net, as the product page does', () => {
    const out = render(product('gross_only', { vatRate: null }), 'pl-PL');
    expect(amounts(out)).toEqual(['100,00']);
    expect(out).toContain('netto');
    expect(out).not.toContain('brutto');
  });
});

describe('the card of a product whose variants differ', () => {
  it('keeps its "from" label on a store that shows gross prices', () => {
    expect(cards['the card']!(product('gross_only', { varies: true }), 'en-US')).toContain('from, depending on the variant');
  });
});

describe.each(['net_only', 'both'] as const)('the listing in the mode %s', (mode) => {
  it('keeps the net in large print and the gross line under it', () => {
    for (const render of Object.values(cards)) {
      expect(amounts(render(product(mode), 'pl-PL'))).toEqual(['100,00', '123,00']);
    }
    expect(amounts(cards['the card']!(product(mode, { sale: true }), 'pl-PL'))).toEqual(['100,00', '80,00', '98,40']);
  });
});

describe('a product block of a page', () => {
  it('shows the gross on a store that shows gross prices', () => {
    expect(withDisplayPrice(product('gross_only'), 'pl-PL').displayPrice).toEqual({
      amount: 123,
      currency: 'PLN',
      label: 'brutto',
    });
    expect(withDisplayPrice(product('gross_only', { sale: true }), 'en-US').displayPrice).toEqual({
      amount: 98.4,
      currency: 'PLN',
      label: 'gross',
    });
  });

  it('without a VAT rate says that the price is net', () => {
    expect(withDisplayPrice(product('gross_only', { vatRate: null }), 'pl-PL').displayPrice).toEqual({
      amount: 100,
      currency: 'PLN',
      label: 'netto',
    });
  });

  it('says that the price is net on a store that shows both (#3164)', () => {
    expect(withDisplayPrice(product('both'), 'pl-PL').displayPrice).toEqual({ amount: 100, currency: 'PLN', label: 'netto' });
  });

  it('is left as it was in the other modes, and without a price', () => {
    for (const mode of ['net_only', 'none'] as const) {
      expect(withDisplayPrice(product(mode), 'pl-PL')).not.toHaveProperty('displayPrice');
    }
    expect(withDisplayPrice({ ...product('gross_only'), price: null }, 'pl-PL')).not.toHaveProperty('displayPrice');
  });
});

describe('a search suggestion', () => {
  const labels = { requestQuote: 'Request a quote', listPrice: 'List price', yourPrice: 'Your price', net: 'net', gross: 'gross' };
  const suggestion = (mode: DisplayMode, o: { sale?: boolean; list?: boolean } = {}): SearchSuggestItem => {
    const { resolvedPrice, vatRate: _rate, ...rest } = product(mode, o);
    return {
      ...rest,
      basePrice: resolvedPrice!.basePrice,
      salePrice: resolvedPrice!.salePrice,
      priceDisplayMode: mode,
      ...(resolvedPrice!.listPrice ? { listPrice: resolvedPrice!.listPrice } : {}),
    } as SearchSuggestItem;
  };
  const show = (s: SearchSuggestItem): string => text(renderToString(<>{renderSuggestionPrice(s, 'en-US', labels)}</>));

  it.each([{}, { sale: true }, { list: true }, { sale: true, list: true }])(
    'shows the gross at its own VAT rate on a store that shows gross prices, every amount of it (#3195, %o)',
    (o) => {
      const net = suggestion('gross_only', o);
      const shown = show({ ...net, vatRate: 0.08 });
      expect(shown).toMatch(/\bgross\b/);
      expect(shown).not.toMatch(/\bnet\b/);
      const amounts = (html: string): number[] => [...html.matchAll(/\d+\.\d{2,4}/g)].map(([amount]) => Number(amount));
      expect(amounts(shown)).toEqual(amounts(show(net)).map((amount) => Math.round(amount * 108) / 100));
    },
  );

  it.each([{}, { sale: true }, { list: true }, { sale: true, list: true }])(
    'says that its price is net on a store that shows gross prices, where it has no VAT rate (%o)',
    (o) => {
      expect(show(suggestion('gross_only', o))).toMatch(/\bnet\b/);
    },
  );

  it('says so on a store that shows both prices too (#3164)', () => {
    expect(show(suggestion('both'))).toMatch(/\bnet\b/);
  });

  it('is left as it was on a store that shows net prices', () => {
    expect(show(suggestion('net_only'))).not.toMatch(/\bnet\b/);
  });
});

describe('the price filter', () => {
  type Basis = 'net' | 'gross' | undefined;
  const panel = (mode: DisplayMode, priceRangeBasis: Basis, locale: string): string =>
    text(
      renderToString(
        <FilterPanel
          filters={[]}
          selected={{}}
          baseQuery={{}}
          basePath="/catalog"
          locale={locale}
          priceRange
          priceBasis={priceFieldBasis({ priceOrdering: true, priceDisplayMode: mode, ...(priceRangeBasis ? { priceRangeBasis } : {}) })}
        />,
      ),
    );

  it('says gross where the server compares the gross prices the cards show (#3340)', () => {
    expect(panel('gross_only', 'gross', 'en-US')).toContain('Gross price');
    expect(panel('gross_only', 'gross', 'pl-PL')).toContain('Cena brutto');
  });

  it('names the group of its two fields by that heading, for a screen reader', () => {
    const html = renderToString(
      <FilterPanel filters={[]} selected={{}} baseQuery={{}} basePath="/catalog" locale="en-US" priceRange priceBasis="gross" />,
    );
    const group = /<fieldset[^>]*>(.*?)<\/fieldset>/s.exec(html)?.[1] ?? '';
    expect(/<legend[^>]*>(.*?)<\/legend>/s.exec(group)?.[1]).toContain('Gross price');
    expect(group).toContain('name="minPrice"');
    expect(group).toContain('name="maxPrice"');
  });

  it.each([
    ['gross_only', 'net'],
    ['both', 'net'],
    ['gross_only', undefined],
    ['both', undefined],
  ] as const)('says net beside a gross price it does not compare (%s, the server says %s)', (mode, basis) => {
    expect(panel(mode, basis, 'en-US')).toContain('Net price');
    expect(panel(mode, basis, 'pl-PL')).toContain('Cena netto');
  });

  it.each(['net', undefined] as const)('keeps its label on a store that shows net prices (the server says %s)', (basis) => {
    expect(panel('net_only', basis, 'en-US')).not.toMatch(/net price|gross/i);
    expect(panel('net_only', basis, 'pl-PL')).not.toMatch(/netto|brutto/);
  });
});

describe('the other prices of a product page that shows gross prices', () => {
  it('the selected variant shows the amount the page shows', () => {
    const out = text(
      renderToString(
        <VariantPicker
          productSlug="drill"
          locale="pl-PL"
          displayMode="gross_only"
          vatRate={0.23}
          variants={[{ id: 'v', sku: 'V-1', variantAttributeValues: {}, price: PLN('100.0000') }]}
          labels={{ heading: 'h', sku: 'sku', stockLevel: 's', outOfStock: 'o', selectThisVariant: 'x' }}
        />,
      ),
    );
    expect(out).toContain('123,00');
    expect(out).toContain('brutto');
    expect(out).not.toContain('100,00');
  });

  it('a linked product and a set line say that their price is net', () => {
    const target = { id: 'p', sku: 'S', slug: 's', name: 'N', primaryAssetUrl: null, price: { amount: 100, currency: 'PLN' } };
    const links = [{ id: 'l', kind: 'related' as const, position: 0, product: target }];
    const strip = (netLabel?: string): string =>
      text(
        renderToString(
          <ProductLinksSections related={links} upSell={[]} labels={{ related: 'r', upSell: 'u', seeAll: 'a' }} locale="pl-PL" {...(netLabel ? { netLabel } : {})} />,
        ),
      );
    const set = (netLabel?: string): string =>
      text(
        renderToString(
          <GroupedSummary items={[{ id: 'i', position: 0, quantity: 2, product: target }]} addToCartLabel="add" addToCartAction={() => undefined} locale="pl-PL" {...(netLabel ? { netLabel } : {})} />,
        ),
      );
    expect(strip('netto')).toContain('100,00 zł netto');
    expect(set('netto')).toContain('200,00 zł netto');
    expect(strip()).not.toContain('netto');
    expect(set()).not.toContain('netto');
  });

  // Issue #3164 — each carries its own rate, so a store that shows gross prices can show gross here too.
  it('a linked product and a set line show the gross at their own rate, and the net without one', () => {
    const at = (vatRate?: number | null) => ({
      id: 'p',
      sku: 'S',
      slug: 's',
      name: 'N',
      primaryAssetUrl: null,
      price: { amount: 16.5, currency: 'PLN' },
      ...(vatRate === undefined ? {} : { vatRate }),
    });
    const labels = { netLabel: 'netto', grossLabel: 'brutto' };
    const strip = (vatRate?: number | null): string =>
      text(
        renderToString(
          <ProductLinksSections
            related={[{ id: 'l', kind: 'related', position: 0, product: at(vatRate) }]}
            upSell={[]}
            labels={{ related: 'r', upSell: 'u', seeAll: 'a' }}
            locale="pl-PL"
            {...labels}
          />,
        ),
      );
    const set = (vatRate?: number | null): string =>
      text(
        renderToString(
          <GroupedSummary items={[{ id: 'i', position: 0, quantity: 2, product: at(vatRate) }]} addToCartLabel="add" addToCartAction={() => undefined} locale="pl-PL" {...labels} />,
        ),
      );
    expect(strip(0.23)).toContain('20,30 zł brutto');
    expect(strip(0.08)).toContain('17,82 zł brutto');
    expect(set(0.23)).toContain('40,59 zł brutto');
    for (const none of [undefined, null]) {
      expect(strip(none)).toContain('16,50 zł netto');
      expect(set(none)).toContain('33,00 zł netto');
    }
  });
});
