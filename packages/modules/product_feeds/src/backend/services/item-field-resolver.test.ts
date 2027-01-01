import { describe, expect, it } from 'vitest';
import { feedLinkLanguage, resolveFeedItem } from './item-field-resolver.js';
import type {
  FeedItemSource,
  FeedResolutionContext,
  ResolvableTemplateField,
} from './item-field-resolver.interface.js';

/**
 * Feature 067 / T023 — per-field resolution (FR-003, FR-037, FR-040–FR-045).
 *
 * `resolveFeedItem` is a pure function: template fields + one hydrated item +
 * the feed's resolution context in, the item's output fields and its issue list
 * out. Keeping it pure is what makes the whole fallback matrix testable with no
 * database, and it is the overlay seam a deployment replaces (Principle XV).
 */

const CONTEXT: FeedResolutionContext = {
  languageCode: 'pl-PL',
  languageFallbacks: ['pl', 'en-US'],
  currencyCode: 'PLN',
  pricePresentation: 'gross',
  taxCountry: 'PL',
  storefrontOrigin: 'https://shop.example.com',
  // Feature 167 — the channel's URL-language facts: links carry the language prefix.
  channelUrl: { languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: true },
  salesChannelId: '00000000-0000-4000-8000-000000000001',
  priceListId: null,
};

const ITEM: FeedItemSource = {
  productId: '11111111-1111-4111-8111-111111111111',
  variantId: null,
  sku: 'SKU-1',
  slug: 'blue-widget',
  productType: 'simple',
  // Feature 174: the effective texts at the feed's (C, L), one string each.
  name: 'Niebieski widget',
  description: 'Opis',
  attributes: { brand: 'Acme', colour: 'blue', weight: 2.5 },
  customFields: { warranty_months: 24 },
  price: { net: '100.0000', gross: '123.00', taxResolved: true, taxRatePercent: 23 },
  salePrice: null,
  inStock: true,
  stockQuantity: 7,
  imageUrls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'],
  privateImageCount: 0,
  categoryPath: ['Dom', 'Meble', 'Krzesła'],
  providerCategory: null,
  providerCategoryMissReason: null,
  groupingId: null,
};

function field(over: Partial<ResolvableTemplateField>): ResolvableTemplateField {
  return {
    outputName: 'out',
    sourceKind: 'sku',
    sourceKey: null,
    constantValue: null,
    fallbackValue: null,
    providerRequired: false,
    transform: null,
    transformArg: null,
    ...over,
  };
}

function valueOf(fields: ReadonlyArray<{ name: string; value: string }>, name: string) {
  return fields.find((f) => f.name === name)?.value;
}

describe('resolveFeedItem — every source kind (FR-003)', () => {
  const cases: Array<[ResolvableTemplateField, string | undefined]> = [
    [field({ outputName: 'a', sourceKind: 'product_id' }), ITEM.productId],
    [field({ outputName: 'a', sourceKind: 'sku' }), 'SKU-1'],
    [field({ outputName: 'a', sourceKind: 'name' }), 'Niebieski widget'],
    [field({ outputName: 'a', sourceKind: 'description' }), 'Opis'],
    [field({ outputName: 'a', sourceKind: 'slug' }), 'blue-widget'],
    [field({ outputName: 'a', sourceKind: 'product_type' }), 'simple'],
    [field({ outputName: 'a', sourceKind: 'brand' }), 'Acme'],
    [field({ outputName: 'a', sourceKind: 'attribute', sourceKey: 'colour' }), 'blue'],
    [
      field({ outputName: 'a', sourceKind: 'custom_field', sourceKey: 'warranty_months' }),
      '24',
    ],
    [field({ outputName: 'a', sourceKind: 'price' }), '123.00 PLN'],
    [field({ outputName: 'a', sourceKind: 'availability' }), 'in_stock'],
    [field({ outputName: 'a', sourceKind: 'stock_quantity' }), '7'],
    [
      field({ outputName: 'a', sourceKind: 'link' }),
      'https://shop.example.com/pl/p/blue-widget',
    ],
    [field({ outputName: 'a', sourceKind: 'image_link' }), 'https://cdn.example.com/a.jpg'],
    [
      field({ outputName: 'a', sourceKind: 'additional_image_link' }),
      'https://cdn.example.com/b.jpg',
    ],
    [field({ outputName: 'a', sourceKind: 'category_path' }), 'Dom > Meble > Krzesła'],
    [field({ outputName: 'a', sourceKind: 'grouping_id' }), ITEM.productId],
    [
      field({ outputName: 'a', sourceKind: 'constant', constantValue: 'new' }),
      'new',
    ],
  ];

  it.each(cases.map((c, i) => [i, c[0], c[1]] as const))(
    'case %i resolves %o',
    (_i, templateField, expected) => {
      const out = resolveFeedItem({ fields: [templateField], item: ITEM, context: CONTEXT });
      expect(out.skipped).toBe(false);
      expect(valueOf(out.fields, 'a')).toBe(expected);
    },
  );

  it('omits provider_category and KEEPS the item when nothing is mapped (FR-083)', () => {
    const out = resolveFeedItem({
      fields: [
        field({ outputName: 'g:id', sourceKind: 'sku' }),
        field({ outputName: 'g:google_product_category', sourceKind: 'provider_category' }),
      ],
      item: { ...ITEM, providerCategoryMissReason: 'unmapped_provider_category' },
      context: CONTEXT,
    });
    expect(out.skipped).toBe(false);
    expect(valueOf(out.fields, 'g:google_product_category')).toBeUndefined();
    expect(valueOf(out.fields, 'g:id')).toBe('SKU-1');
    expect(out.issues).toContainEqual(
      expect.objectContaining({ severity: 'warning', reason: 'unmapped_provider_category' }),
    );
  });

  it('records the stale reason distinctly from the unmapped one (FR-085)', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'cat', sourceKind: 'provider_category' })],
      item: { ...ITEM, providerCategoryMissReason: 'stale_provider_category_mapping' },
      context: CONTEXT,
    });
    expect(out.issues).toContainEqual(
      expect.objectContaining({ reason: 'stale_provider_category_mapping' }),
    );
  });

  it('emits the mapped node when one resolved', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'cat', sourceKind: 'provider_category' })],
      item: { ...ITEM, providerCategory: '6362' },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'cat')).toBe('6362');
    expect(out.issues).toHaveLength(0);
  });

  it('skips the item when provider_category is required and unmapped (FR-083)', () => {
    const out = resolveFeedItem({
      fields: [
        field({
          outputName: 'cat',
          sourceKind: 'provider_category',
          providerRequired: true,
        }),
      ],
      item: { ...ITEM, providerCategoryMissReason: 'unmapped_provider_category' },
      context: CONTEXT,
    });
    expect(out.skipped).toBe(true);
    expect(out.skipReason).toBe('missing_required_field');
  });

  it('resolves sale_price only when one exists, and omits it otherwise', () => {
    const none = resolveFeedItem({
      fields: [field({ outputName: 'sale', sourceKind: 'sale_price' })],
      item: ITEM,
      context: CONTEXT,
    });
    expect(valueOf(none.fields, 'sale')).toBeUndefined();

    const some = resolveFeedItem({
      fields: [field({ outputName: 'sale', sourceKind: 'sale_price' })],
      item: { ...ITEM, salePrice: { net: '80.0000', gross: '98.40', taxResolved: true, taxRatePercent: 23 } },
      context: CONTEXT,
    });
    expect(valueOf(some.fields, 'sale')).toBe('98.40 PLN');
  });

  it('emits net prices when the feed says net (FR-044)', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'p', sourceKind: 'price' })],
      item: ITEM,
      context: { ...CONTEXT, pricePresentation: 'net', taxCountry: null },
    });
    expect(valueOf(out.fields, 'p')).toBe('100.00 PLN');
  });

  it('warns rather than silently emitting a zero-VAT price on a gross feed (R12)', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'p', sourceKind: 'price' })],
      item: { ...ITEM, price: { net: '100.0000', gross: '100.0000', taxResolved: false, taxRatePercent: null } },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'p')).toBe('100.00 PLN');
    expect(out.issues).toContainEqual(
      expect.objectContaining({ severity: 'warning', reason: 'zero_tax_rate_on_gross_feed' }),
    );
  });

  it('maps availability to the out-of-stock vocabulary (FR-045)', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'a', sourceKind: 'availability' })],
      item: { ...ITEM, inStock: false },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'a')).toBe('out_of_stock');
  });
});

describe('resolveFeedItem — identity defaults (FR-041)', () => {
  it('defaults the item id to the SKU', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'g:id', sourceKind: 'sku' })],
      item: ITEM,
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'g:id')).toBe('SKU-1');
  });

  it('uses the variant SKU for a variant-granularity item', () => {
    const out = resolveFeedItem({
      fields: [
        field({ outputName: 'g:id', sourceKind: 'sku' }),
        field({ outputName: 'g:item_group_id', sourceKind: 'grouping_id' }),
      ],
      item: { ...ITEM, variantId: 'v-1', sku: 'SKU-1-RED', groupingId: ITEM.productId },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'g:id')).toBe('SKU-1-RED');
    // The grouping id ties one product's variants together.
    expect(valueOf(out.fields, 'g:item_group_id')).toBe(ITEM.productId);
  });
});

describe('resolveFeedItem — link (FR-042)', () => {
  it('builds the link from the origin and the prefixed product path, never ?lang= (feature 167)', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'link', sourceKind: 'link' })],
      item: ITEM,
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'link')).toBe('https://shop.example.com/pl/p/blue-widget');
  });

  it('leaves the default language unprefixed with the setting off, prefixes another language', () => {
    const off = { ...CONTEXT, channelUrl: { ...CONTEXT.channelUrl, prefixDefaultLanguage: false } };
    const link = (context: FeedResolutionContext) =>
      valueOf(resolveFeedItem({ fields: [field({ outputName: 'link', sourceKind: 'link' })], item: ITEM, context }).fields, 'link');
    expect(link(off)).toBe('https://shop.example.com/p/blue-widget');
    expect(link({ ...off, languageCode: 'en-US' })).toBe('https://shop.example.com/en/p/blue-widget');
  });

  it('links the channel default language when the feed language is not a channel language (FR-034)', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'link', sourceKind: 'link' })],
      item: ITEM,
      context: { ...CONTEXT, languageCode: 'de-DE' },
    });
    expect(valueOf(out.fields, 'link')).toBe('https://shop.example.com/pl/p/blue-widget');
  });

  it('links a variant to its own address on the product page (#377)', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'link', sourceKind: 'link' })],
      item: { ...ITEM, variantId: 'v-1', sku: 'SKU 1/RED' },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'link')).toBe('https://shop.example.com/pl/p/blue-widget?variant=SKU%201%2FRED');
  });

  it('never emits a double slash when the origin carries a trailing slash', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'link', sourceKind: 'link' })],
      item: ITEM,
      context: { ...CONTEXT, storefrontOrigin: 'https://shop.example.com/' },
    });
    expect(valueOf(out.fields, 'link')).toBe(
      'https://shop.example.com/pl/p/blue-widget',
    );
  });

  it('records unresolvable_link and omits the field when no storefront origin is configured', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'link', sourceKind: 'link' })],
      item: ITEM,
      context: { ...CONTEXT, storefrontOrigin: '' },
    });
    expect(valueOf(out.fields, 'link')).toBeUndefined();
    expect(out.issues).toContainEqual(
      expect.objectContaining({ severity: 'warning', reason: 'unresolvable_link' }),
    );
  });
});

describe('resolveFeedItem — images (FR-043)', () => {
  it('omits the image and never emits a signed URL when no public image exists', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'image_link', sourceKind: 'image_link' })],
      item: { ...ITEM, imageUrls: [], privateImageCount: 0 },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'image_link')).toBeUndefined();
    expect(out.issues).toContainEqual(
      expect.objectContaining({ severity: 'warning', reason: 'missing_image' }),
    );
  });

  it('records private_image_asset when the product only has non-public images', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'image_link', sourceKind: 'image_link' })],
      item: { ...ITEM, imageUrls: [], privateImageCount: 3 },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'image_link')).toBeUndefined();
    expect(out.issues).toContainEqual(
      expect.objectContaining({ severity: 'warning', reason: 'private_image_asset' }),
    );
    // The whole point: no expiring signed URL leaks into a public file.
    expect(JSON.stringify(out.fields)).not.toContain('token=');
  });

  it('emits the remaining images, comma-joined, for additional_image_link', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'extra', sourceKind: 'additional_image_link' })],
      item: { ...ITEM, imageUrls: ['a', 'b', 'c'] },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'extra')).toBe('b,c');
  });
});

describe('resolveFeedItem — fallbacks and required fields (FR-002, FR-037)', () => {
  it('uses the fallback when the source resolves empty', () => {
    const out = resolveFeedItem({
      fields: [
        field({
          outputName: 'brand',
          sourceKind: 'attribute',
          sourceKey: 'missing_key',
          fallbackValue: 'Acme',
        }),
      ],
      item: ITEM,
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'brand')).toBe('Acme');
    expect(out.skipped).toBe(false);
  });

  it('does NOT use the fallback when the source resolved to a real value', () => {
    const out = resolveFeedItem({
      fields: [
        field({
          outputName: 'brand',
          sourceKind: 'attribute',
          sourceKey: 'brand',
          fallbackValue: 'Fallback',
        }),
      ],
      item: ITEM,
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'brand')).toBe('Acme');
  });

  it('skips the item with missing_required_field when required, sourceless and fallbackless', () => {
    const out = resolveFeedItem({
      fields: [
        field({ outputName: 'g:id', sourceKind: 'sku' }),
        field({
          outputName: 'g:gtin',
          sourceKind: 'attribute',
          sourceKey: 'gtin',
          providerRequired: true,
        }),
      ],
      item: ITEM,
      context: CONTEXT,
    });
    expect(out.skipped).toBe(true);
    expect(out.skipReason).toBe('missing_required_field');
    expect(out.issues).toContainEqual(
      expect.objectContaining({
        severity: 'skip',
        reason: 'missing_required_field',
        outputName: 'g:gtin',
      }),
    );
  });

  it('does not skip when a required field is satisfied by its fallback', () => {
    const out = resolveFeedItem({
      fields: [
        field({
          outputName: 'g:condition',
          sourceKind: 'attribute',
          sourceKey: 'condition',
          providerRequired: true,
          fallbackValue: 'new',
        }),
      ],
      item: ITEM,
      context: CONTEXT,
    });
    expect(out.skipped).toBe(false);
    expect(valueOf(out.fields, 'g:condition')).toBe('new');
  });

  it('skips with missing_price when a required price cannot be resolved', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'g:price', sourceKind: 'price', providerRequired: true })],
      item: { ...ITEM, price: null },
      context: CONTEXT,
    });
    expect(out.skipped).toBe(true);
    expect(out.issues.some((i) => i.reason === 'missing_price')).toBe(true);
  });

  it('omits an optional empty field rather than writing a blank one', () => {
    const out = resolveFeedItem({
      fields: [
        field({ outputName: 'g:id', sourceKind: 'sku' }),
        field({ outputName: 'g:gtin', sourceKind: 'attribute', sourceKey: 'gtin' }),
      ],
      item: ITEM,
      context: CONTEXT,
    });
    expect(out.skipped).toBe(false);
    expect(out.fields.map((f) => f.name)).toEqual(['g:id']);
  });
});

// Feature 174 (FR-014, `contracts/readers.md` §1): a product's name and description reach the
// feed as the effective strings at the feed's (C, L), so the 067 language chain (and its
// `missing_translation` warning) no longer applies to them.
describe('resolveFeedItem — product texts are one string (174)', () => {
  it('takes the name and description verbatim, with no warning', () => {
    const out = resolveFeedItem({
      fields: [
        field({ outputName: 'title', sourceKind: 'name' }),
        field({ outputName: 'description', sourceKind: 'description' }),
      ],
      item: ITEM,
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'title')).toBe('Niebieski widget');
    expect(valueOf(out.fields, 'description')).toBe('Opis');
    expect(out.issues).toHaveLength(0);
  });

  it('a product with no description leaves the optional field out', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'description', sourceKind: 'description' })],
      item: { ...ITEM, description: null },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'description')).toBeUndefined();
  });
});

describe('resolveFeedItem — transforms (FR-067)', () => {
  it('applies the closed transform list', () => {
    const cases: Array<[ResolvableTemplateField['transform'], string | null, string]> = [
      ['upper', null, 'NIEBIESKI WIDGET'],
      ['lower', null, 'niebieski widget'],
      ['truncate', '9', 'Niebieski'],
    ];
    for (const [transform, transformArg, expected] of cases) {
      const out = resolveFeedItem({
        fields: [field({ outputName: 't', sourceKind: 'name', transform, transformArg })],
        item: ITEM,
        context: CONTEXT,
      });
      expect(valueOf(out.fields, 't')).toBe(expected);
    }
  });

  it('strips HTML and collapses the leftover whitespace', () => {
    const out = resolveFeedItem({
      fields: [field({ outputName: 'd', sourceKind: 'description', transform: 'strip_html' })],
      item: { ...ITEM, description: '<p>Opis <b>x</b></p>' },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'd')).toBe('Opis x');
  });

  it('makes a relative URL absolute against the storefront origin', () => {
    const out = resolveFeedItem({
      fields: [
        field({
          outputName: 'u',
          sourceKind: 'attribute',
          sourceKey: 'manual',
          transform: 'absolute_url',
        }),
      ],
      item: { ...ITEM, attributes: { ...ITEM.attributes, manual: '/files/manual.pdf' } },
      context: CONTEXT,
    });
    expect(valueOf(out.fields, 'u')).toBe('https://shop.example.com/files/manual.pdf');
  });
});

/**
 * Review finding 2 (release 0.108.0) rounded an x.xx50 price half-up on its
 * decimal digits, where `amount.toFixed(2)` had rounded the binary double
 * (9.0450 became `9.04 PLN`). Issue #430 goes further: such a price has a
 * significant third place, so it is not rounded at all — it is published as
 * the price of ten units, exact, where the template can say so, and skipped
 * where it cannot (`feed-sub-cent-pack.test.ts`).
 */
describe('resolveFeedItem — an x.xx50 price is published as a pack of ten, never rounded', () => {
  it.each([
    ['9.0450', '90.45 PLN'],
    ['1.0050', '10.05 PLN'],
    ['2.6750', '26.75 PLN'],
  ])('%s → %s', (amount, emitted) => {
    const net = amount;
    const prices = { price: { net, gross: net, taxResolved: true, taxRatePercent: null }, salePrice: { net, gross: net, taxResolved: true, taxRatePercent: null } };
    const fields = [field({ outputName: 'p', sourceKind: 'price' }), field({ outputName: 's', sourceKind: 'sale_price' })];
    const context = { ...CONTEXT, pricePresentation: 'net' as const, taxCountry: null };
    const packed = resolveFeedItem({
      fields: [...fields, field({ outputName: 'n', sourceKind: 'pack_quantity' })],
      item: { ...ITEM, ...prices },
      context,
    });
    expect(valueOf(packed.fields, 'p')).toBe(emitted);
    expect(valueOf(packed.fields, 's')).toBe(emitted);
    expect(valueOf(packed.fields, 'n')).toBe('10');

    const unpackable = resolveFeedItem({ fields, item: { ...ITEM, ...prices }, context });
    expect(unpackable.skipReason).toBe('sub_cent_price_without_pack_field');
  });
});

describe('feedLinkLanguage (feature 167)', () => {
  it('is the feed language when the channel serves it (exact, then primary subtag), else the default', () => {
    expect(feedLinkLanguage(CONTEXT)).toBe('pl-PL');
    expect(feedLinkLanguage({ ...CONTEXT, languageCode: 'en' })).toBe('en-US');
    expect(feedLinkLanguage({ ...CONTEXT, languageCode: 'de-DE' })).toBe('pl-PL');
  });
});

describe('resolveFeedItem — ordered below zero (issue #3884)', () => {
  const NOW = new Date('2027-01-01T12:00:00Z');
  const AVAILABILITY = field({ outputName: 'g:availability', sourceKind: 'availability', providerRequired: true });
  const SHIPS = field({ outputName: 'g:availability_date', sourceKind: 'attribute', sourceKey: 'ships_on' });
  const resolved = (
    { ships, fields = [AVAILABILITY, SHIPS], context = {}, ...item }: Partial<FeedItemSource> & {
      ships?: string;
      fields?: ResolvableTemplateField[];
      context?: Partial<FeedResolutionContext>;
    } = {},
  ) =>
    resolveFeedItem({
      fields,
      item: { ...ITEM, inStock: false, backorder: true, attributes: { ships_on: ships ?? null }, ...item },
      context: { ...CONTEXT, providerCode: 'google_merchant', ...context },
      now: NOW,
    }).fields.map(({ name, value }) => `${name}=${value}`);
  const SOLD_OUT = ['g:availability=out_of_stock'];

  it.each(['2027-01-02', '2027-01-01T13:00Z', '2027-01-01T13:30+0100', '2028-01-01'])('is `backorder` with the shipping date %s', (ships) => {
    expect(resolved({ ships })).toEqual(['g:availability=backorder', `g:availability_date=${ships}`]);
  });

  it.each([
    ['no date', undefined],
    ['today', '2027-01-01'],
    ['a date gone by', '2026-12-31'],
    ['more than a year ahead', '2028-01-02'],
    ['a day that does not exist', '2027-02-31'],
    ['no ISO date', '15.02.2027'],
    ['a range', '2027-02-10/2027-02-20'],
  ])('is out of stock, without the date, with %s', (_name, ships) => {
    expect(resolved(ships === undefined ? {} : { ships })).toEqual(SOLD_OUT);
  });

  it('leaves the date out of an item in stock and of one that cannot be ordered', () => {
    expect(resolved({ ships: '2027-01-10', inStock: true, backorder: false })).toEqual(['g:availability=in_stock']);
    expect(resolved({ ships: '2027-01-10', backorder: false })).toEqual(SOLD_OUT);
  });

  it('is out of stock in a template without the date, and in a file for Meta', () => {
    expect(resolved({ ships: '2027-01-10', fields: [AVAILABILITY] })).toEqual(SOLD_OUT);
    expect(resolved({ ships: '2027-01-10', context: { providerCode: 'meta' } })[0]).toBe(SOLD_OUT[0]);
  });

  it('takes the date from the fallback, and judges one field of the preview by the whole template', () => {
    const fallback = { ...SHIPS, fallbackValue: '2027-01-20' };
    expect(resolved({ fields: [AVAILABILITY, fallback] })).toEqual(['g:availability=backorder', 'g:availability_date=2027-01-20']);
    const one = resolveFeedItem({
      fields: [AVAILABILITY],
      templateFields: [AVAILABILITY, fallback],
      item: { ...ITEM, inStock: false, backorder: true },
      context: CONTEXT,
      now: NOW,
    });
    expect(one.fields).toEqual([{ name: 'g:availability', value: 'backorder' }]);
  });

  it('leaves the date alone in a template that writes its own availability', () => {
    const preorder = field({ outputName: 'g:availability', sourceKind: 'constant', constantValue: 'preorder' });
    expect(resolved({ ships: '2027-01-10', inStock: true, fields: [preorder, SHIPS] })).toEqual([
      'g:availability=preorder',
      'g:availability_date=2027-01-10',
    ]);
  });
});
