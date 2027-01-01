import { singleRateVat } from '../services/quote-vat.js';
import { describe, expect, it, vi } from 'vitest';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import type {
  CatalogAttributeView,
  CatalogProductAvailabilityPort,
  CustomFieldDefinitionWithOptions,
  QuoteRequestParties,
} from '@endora-commerce/contracts';
import { QuoteDocumentDataBuilder, type QuoteDocumentDataBuilderDeps, type QuoteDocumentLine, type QuoteDocumentQuote } from './data-builder.js';
import { storefrontAddressFor } from '@endora-commerce/platform/kernel';

/** T036 — the quote's document data, built from the owners' ports, one call each. */

const CHANNEL = {
  id: 'ch-a',
  code: 'a',
  name: { 'pl-PL': 'Sklep A', 'en-US': 'Store A' },
  defaultLanguage: 'pl-PL',
  languages: ['pl-PL', 'en-US'],
  prefixDefaultLanguage: false,
};
const DEFAULT_CHANNEL = { ...CHANNEL, id: 'ch-default', code: 'default', defaultLanguage: 'en-US', languages: ['en-US'] };

/** Issue #1904 — the catalogue's effective names and URL keys per channel language. */
const NAMES: Record<string, Record<string, string>> = {
  'pl-PL': { p1: 'Śruba katalogowa', p2: 'Nakrętka' },
  'en-US': { p1: 'Catalogue bolt', p2: 'Nut' },
};
const KEYS = new Map([
  ['p1', new Map([['pl-PL', 'sruba'], ['en-US', 'bolt']])],
  ['p2', new Map([['pl-PL', 'nakretka']])],
]);

const quote = (over: Partial<QuoteDocumentQuote> = {}): QuoteDocumentQuote => ({
  id: 'q1',
  businessId: 'QR-7',
  status: 'Pending',
  currentRevisionNumber: 1,
  createdAt: new Date('2026-10-01T10:00:00.000Z'),
  submittedAt: new Date('2026-10-01T10:05:00.000Z'),
  approvedAt: null,
  expiresAt: null,
  headerNote: 'Hello',
  organizationId: 'org-1',
  customerAccountId: 'cust-1',
  assignedAdminUserId: 'admin-1',
  salesChannelId: 'ch-a',
  customFieldValues: { po: 'PO-1', secret: 'internal note', site: 'north', empty: '' },
  currency: 'PLN',
  payerOrganizationId: 'payer-1',
  payerFixedAt: null,
  sharedWithCustomer: false,
  ...over,
});

/** `specs/199-quote-request-parties/` T035 — the parties the detail reads (`partiesOf`, admin). */
const PAYER_PARTY = {
  organizationId: 'payer-1',
  name: 'Payer SA',
  taxId: 'PL999',
  address: { recipientName: 'Payer billing', street: 'Pay 2', city: 'Gdańsk', postalCode: '80-001', country: 'PL', phone: null },
  kind: 'linked' as const,
  deleted: false,
};

/**
 * `specs/199-quote-request-parties/` A-1 (owner 2026-12-03) — the buyer's default billing address,
 * which the quote card and the storefront show; the registered address (`Main 1`) differs from it.
 */
const BRANCH_BILLING = { recipientName: 'Acme billing', street: 'Bill 3', city: 'Kraków', postalCode: '30-002', country: 'PL', phone: null };
const BUYER_PRINTED_ADDRESS = { line1: 'Bill 3', line2: null, postalCode: '30-002', city: 'Kraków', country: 'PL' };

const line = (over: Partial<QuoteDocumentLine> = {}): QuoteDocumentLine => ({
  id: 'l1',
  productId: 'p1',
  variantId: null,
  productName: 'Bolt',
  variantLabel: null,
  quantity: 4,
  packagingUnitName: null,
  packagingUnitBaseQuantity: null,
  agreedUnitPrice: '2.50',
  desiredUnitPrice: null,
  referenceUnitPrice: '3.00',
  referenceCurrency: 'PLN',
  lineCurrency: 'PLN',
  lineNote: null,
  ...over,
});

const attribute = (key: string, over: Partial<CatalogAttributeView> = {}): CatalogAttributeView =>
  ({ key, label: { 'pl-PL': `PL-${key}`, 'en-US': `EN-${key}` }, labelDefault: key, options: [], ...over }) as CatalogAttributeView;

const definition = (key: string, audience: 'customer' | 'internal', sortOrder: number, options: { value: string; label: Record<string, string>; labelDefault: string }[] = []): CustomFieldDefinitionWithOptions =>
  ({
    definition: { key, audience, sortOrder, label: { 'pl-PL': `PL ${key}`, 'en-US': `EN ${key}` }, labelDefault: key },
    options,
  }) as unknown as CustomFieldDefinitionWithOptions;

function deps(over: Partial<QuoteDocumentDataBuilderDeps> = {}) {
  const d = {
    catalogProducts: {
      findByIds: vi.fn(async () => [
        { id: 'p1', sku: 'BOLT-1', slug: 'bolt-global', deletedAt: null, attributeValues: { brand: 'acme', colour: { 'pl-PL': 'czerwony', 'en-US': 'red' }, hidden: 'x' } },
        { id: 'p2', sku: 'NUT-1', slug: 'nut-global', deletedAt: null, attributeValues: { brand: 'other', heavy: true } },
      ]),
      listVariantsByProductIds: vi.fn(async () => [{ id: 'v1', parentProductId: 'p2', sku: 'NUT-1-M8', variantAttributeValues: { size: ['m8', 'm10'] } }]),
    },
    attributes: {
      listByFlag: vi.fn(async () => [
        attribute('brand', { options: [{ value: 'acme', label: { 'pl-PL': 'Acme PL', 'en-US': 'Acme' }, labelDefault: 'Acme' }] as never }),
        attribute('colour'),
        attribute('size', { options: [{ value: 'm8', label: {}, labelDefault: 'M8' }, { value: 'm10', label: {}, labelDefault: 'M10' }] as never }),
        attribute('heavy'),
      ]),
    },
    customFieldDefinitions: {
      listForEntity: vi.fn(async () => [
        definition('site', 'customer', 2, [{ value: 'north', label: { 'pl-PL': 'Północ' }, labelDefault: 'North' }]),
        definition('secret', 'internal', 0),
        definition('po', 'customer', 1),
        definition('empty', 'customer', 3),
      ]),
    },
    organizations: {
      findById: vi.fn(async () => ({
        id: 'org-1', name: 'Acme', legalName: 'Acme Sp. z o.o.', taxId: 'PL123', isPersonal: false,
        registeredAddress: { street: 'Main 1', city: 'Kraków', postalCode: '30-001', country: 'PL' },
      })),
    },
    customerAccounts: { findById: vi.fn(async () => ({ id: 'cust-1', firstName: 'Ola', lastName: 'Buyer', email: 'ola@example.com' })) },
    adminUsers: { findById: vi.fn(async () => ({ id: 'admin-1', firstName: 'Rep', lastName: 'One', email: 'rep@example.com' })) },
    salesChannels: {
      getById: vi.fn(async (id: string) => (id === 'ch-a' ? CHANNEL : null)),
      getSystemDefault: vi.fn(async () => DEFAULT_CHANNEL),
    },
    catalogTexts: {
      effectiveTexts: vi.fn(async (ids: readonly string[], scope: { channelId: string; languageCode: string | null }) => {
        const names = NAMES[scope.languageCode ?? 'pl-PL'] ?? {};
        return new Map(ids.filter((id) => names[id] !== undefined).map((id) => [id, { name: names[id]!, description: null }]));
      }),
      filterAvailable: vi.fn(async (ids: readonly string[]) => new Set(ids)),
    },
    catalogUrlKeys: {
      effectiveKeys: vi.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => KEYS.has(id)).map((id) => [id, KEYS.get(id)!]))),
    },
    storefrontUrl: vi.fn(async (_channelId: string): Promise<string | null> => 'https://shop.example.com/'),
    quoteVat: vi.fn(async () => singleRateVat(0.23)),
    parties: vi.fn(async (): Promise<QuoteRequestParties> => ({
      branch: { organizationId: 'org-1', name: 'Acme', taxId: 'PL123', address: BRANCH_BILLING, deleted: false },
      payer: PAYER_PARTY,
      contact: { customerAccountId: 'cust-1', name: 'Ola Buyer', email: 'ola@example.com', organizationId: 'org-1', role: 'branch' as const, status: 'active' as const },
      payerFixedAt: null,
      payerChangeable: 'open' as const,
    })),
    now: () => new Date('2026-10-17T10:00:00.000Z'),
    ...over,
  };
  return d as unknown as QuoteDocumentDataBuilderDeps & typeof d;
}

describe('QuoteDocumentDataBuilder — 199 parties and currency (T035)', () => {
  it('prints the payer with its FR-006 address, and the quote’s stored currency, not the first line’s', async () => {
    const data = await new QuoteDocumentDataBuilder(deps()).build({
      revisedAt: null,
      quote: quote({ currency: 'EUR' }),
      lines: [line({ lineCurrency: 'PLN' })],
      language: 'en-US',
    });
    expect(data.quote.currency).toBe('EUR');
    expect(data.payer).toEqual({
      organizationName: 'Payer SA',
      taxId: 'PL999',
      address: { line1: 'Pay 2', line2: null, postalCode: '80-001', city: 'Gdańsk', country: 'PL' },
      sameAsBuyer: false,
    });
  });

  it('a payer that is the branch is marked sameAsBuyer (FR-002); no address prints none (R3-R7)', async () => {
    const d = deps();
    const parties = vi.mocked(d.parties);
    parties.mockResolvedValueOnce({ ...(await parties({} as never)), payer: { ...PAYER_PARTY, organizationId: 'org-1', address: null, kind: 'self' } });
    const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote({ payerOrganizationId: 'org-1' }), lines: [], language: 'en-US' });
    expect(data.payer).toMatchObject({ sameAsBuyer: true, address: null });
  });

  it('a shared request before its first response carries no payer; an operator draft and a fixed payer do (FR-006, I-5)', async () => {
    const build = (over: Partial<QuoteDocumentQuote>) =>
      new QuoteDocumentDataBuilder(deps()).build({ revisedAt: null, quote: quote(over), lines: [], language: 'en-US' });
    expect((await build({ sharedWithCustomer: true, payerFixedAt: null })).payer).toBeNull();
    expect((await build({ sharedWithCustomer: false, payerFixedAt: null })).payer).not.toBeNull();
    expect((await build({ sharedWithCustomer: true, payerFixedAt: new Date('2026-10-02T00:00:00.000Z') })).payer).not.toBeNull();
  });

  it('a failing parties read alongside another failing read leaves no unhandled rejection (checkpoint A review)', async () => {
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', record);
    try {
      // A plain function: a `vi.fn` spy handles the promise it returns (`mock.settledResults`).
      const d = deps({ parties: () => new Promise((_, reject) => setTimeout(() => reject(new Error('parties down')), 5)) });
      d.organizations.findById = vi.fn(async () => {
        throw new Error('organizations down');
      });
      await expect(new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: [], language: 'en-US' })).rejects.toThrow(
        'organizations down',
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', record);
    }
  });

  it('the buyer block prints the buyer’s default billing address, not its registered one, when the buyer pays (A-1, FR-006)', async () => {
    const d = deps();
    const parties = vi.mocked(d.parties);
    parties.mockResolvedValueOnce({ ...(await parties({} as never)), payer: { ...PAYER_PARTY, organizationId: 'org-1', name: 'Acme', taxId: 'PL123', address: BRANCH_BILLING, kind: 'self' } });
    const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote({ payerOrganizationId: 'org-1' }), lines: [], language: 'en-US' });
    expect(data.payer).toMatchObject({ sameAsBuyer: true });
    expect(data.buyer.address).toEqual(BUYER_PRINTED_ADDRESS);
  });

  it('the buyer block prints the buyer’s default billing address when another Organization pays, as the card does (A-1)', async () => {
    const data = await new QuoteDocumentDataBuilder(deps()).build({ revisedAt: null, quote: quote(), lines: [], language: 'en-US' });
    expect(data.payer).toMatchObject({ sameAsBuyer: false, address: { line1: 'Pay 2' } });
    expect(data.buyer.address).toEqual(BUYER_PRINTED_ADDRESS);
  });

  it('the buyer block prints the billing address also when no payer is printed; a buyer without one prints none (A-1, R3-R7)', async () => {
    const shared = await new QuoteDocumentDataBuilder(deps()).build({ revisedAt: null, quote: quote({ sharedWithCustomer: true, payerFixedAt: null }), lines: [], language: 'en-US' });
    expect(shared.payer).toBeNull();
    expect(shared.buyer.address).toEqual(BUYER_PRINTED_ADDRESS);
    const d = deps();
    const parties = vi.mocked(d.parties);
    parties.mockResolvedValueOnce({ ...(await parties({} as never)), branch: { organizationId: 'org-1', name: 'Acme', taxId: 'PL123', address: null, deleted: false } });
    expect((await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: [], language: 'en-US' })).buyer.address).toBeNull();
  });

  it('an empty payer prints none', async () => {
    const d = deps();
    const parties = vi.mocked(d.parties);
    parties.mockResolvedValueOnce({ ...(await parties({} as never)), payer: null });
    expect((await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote({ payerOrganizationId: null }), lines: [], language: 'en-US' })).payer).toBeNull();
  });
});

describe('QuoteDocumentDataBuilder', () => {
  it('dates the quote by its current revision, else its submission, else its creation (issue #3423)', async () => {
    const issuedAt = async (revisedAt: Date | null, over: Partial<QuoteDocumentQuote> = {}): Promise<string> =>
      (await new QuoteDocumentDataBuilder(deps()).build({ revisedAt, quote: quote(over), lines: [], language: 'en-US' })).quote.issuedAt;
    expect(await issuedAt(new Date('2026-10-05T08:00:00.000Z'))).toBe('2026-10-05T08:00:00.000Z');
    expect(await issuedAt(null)).toBe('2026-10-01T10:05:00.000Z');
    expect(await issuedAt(null, { submittedAt: null })).toBe('2026-10-01T10:00:00.000Z');
  });

  it('builds the quote, buyer, representative, channel and lines in the language, one call per port', async () => {
    const d = deps();
    const data = await new QuoteDocumentDataBuilder(d).build({
      revisedAt: null,
      quote: quote(),
      lines: [line(), line({ id: 'l2', productId: 'p2', variantId: 'v1', productName: 'Nut', agreedUnitPrice: null, desiredUnitPrice: '1.20' })],
      language: 'pl-PL',
    });
    expect(data.quote).toMatchObject({ businessId: 'QR-7', status: 'Pending', revisionNumber: 1, taxRate: 0.23, currency: 'PLN', headerNote: 'Hello' });
    expect(data.generatedAt).toBe('2026-10-17T10:00:00.000Z');
    expect(data.channel).toEqual({ id: 'ch-a', name: 'Sklep A' });
    expect(data.buyer).toEqual({
      organizationName: 'Acme',
      legalName: 'Acme Sp. z o.o.',
      taxId: 'PL123',
      address: BUYER_PRINTED_ADDRESS,
      customerName: 'Ola Buyer',
      customerEmail: 'ola@example.com',
    });
    expect(data.salesRep).toEqual({ name: 'Rep One', email: 'rep@example.com' });
    expect(data.lines[0]).toMatchObject({ sku: 'BOLT-1', agreedUnitPrice: 2.5, referenceUnitPrice: 3, attributes: { brand: 'Acme PL', colour: 'czerwony' } });
    expect(data.lines[1]).toMatchObject({ sku: 'NUT-1-M8', agreedUnitPrice: null, proposedUnitPrice: 1.2, attributes: { size: 'M8, M10', heavy: 'Tak' } });
    for (const fn of [d.catalogProducts.findByIds, d.catalogProducts.listVariantsByProductIds, d.attributes.listByFlag, d.customFieldDefinitions.listForEntity, d.organizations.findById, d.customerAccounts.findById, d.adminUsers.findById, d.quoteVat]) {
      expect(fn).toHaveBeenCalledTimes(1);
    }
    expect(d.attributes.listByFlag).toHaveBeenCalledWith('isVisibleOnProductPage');
  });

  it('prints only the custom fields customers may see, with a value, in their order, labelled in the language', async () => {
    const data = await new QuoteDocumentDataBuilder(deps()).build({ revisedAt: null, quote: quote(), lines: [], language: 'pl-PL' });
    expect(data.details).toEqual([
      { label: 'PL po', value: 'PO-1' },
      { label: 'PL site', value: 'Północ' },
    ]);
  });

  it('a deleted product keeps its stored name; SKU and attributes are empty', async () => {
    const d = deps({ catalogProducts: { findByIds: vi.fn(async () => []), listVariantsByProductIds: vi.fn(async () => []) } as never });
    const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: [line()], language: 'en-US' });
    expect(data.lines[0]).toMatchObject({ productName: 'Bolt', sku: null, attributes: {} });
  });

  it('no representative assigned: none; a submission-record proposal fills a line that lost it', async () => {
    const d = deps();
    const data = await new QuoteDocumentDataBuilder(d).build({
      revisedAt: null,
      quote: quote({ assignedAdminUserId: null }),
      lines: [line()],
      language: 'en-US',
      proposals: new Map([['l1', 2.75]]),
    });
    expect(data.salesRep).toBeNull();
    expect(d.adminUsers.findById).not.toHaveBeenCalled();
    expect(data.lines[0]!.proposedUnitPrice).toBe(2.75);
  });

  it('feature 159 — answers the lines in display order with their group, and only the groups holding a line', async () => {
    const groups = [
      { id: 'g-later', name: 'Later', position: 1 },
      { id: 'g-first', name: 'First', position: 0 },
      { id: 'g-empty', name: 'Empty', position: 2 },
    ];
    const data = await new QuoteDocumentDataBuilder(deps()).build({
      revisedAt: null,
      quote: quote(),
      groups,
      lines: [
        line({ id: 'u', groupId: null, position: 0 }),
        line({ id: 'later-1', groupId: 'g-later', position: 1 }),
        line({ id: 'later-0', groupId: 'g-later', position: 0 }),
        line({ id: 'first', groupId: 'g-first', position: 0 }),
      ],
      language: 'en-US',
    });
    expect(data.lines.map((l) => l.id)).toEqual(['first', 'later-0', 'later-1', 'u']);
    expect(data.lines.map((l) => [l.groupId, l.position])).toEqual([
      ['g-first', 0],
      ['g-later', 0],
      ['g-later', 1],
      [null, 0],
    ]);
    expect(data.groups).toEqual([
      { id: 'g-first', name: 'First', position: 0 },
      { id: 'g-later', name: 'Later', position: 1 },
    ]);
  });

  it('spec 208 — each line carries its description (blank as none) and the data its printable separators', async () => {
    const data = await new QuoteDocumentDataBuilder(deps()).build({
      revisedAt: null,
      quote: quote(),
      groups: [
        { id: 'g-first', name: 'First', position: 0 },
        { id: 'g-empty', name: 'Empty', position: 1 },
      ],
      lines: [
        line({ id: 'first', groupId: 'g-first', position: 0, lineDescription: 'Oak, matt' }),
        line({ id: 'u', groupId: null, position: 0, lineDescription: '   ' }),
      ],
      separators: [
        { id: 's-end', title: 'After first', groupId: 'g-first', lineIndex: 1, ordinal: 0 },
        { id: 's-empty', title: 'Empty group', groupId: 'g-empty', lineIndex: 0, ordinal: 0 },
        { id: 's-u', title: '<script>{{customerName}}', groupId: null, lineIndex: 5, ordinal: 0 },
      ],
      language: 'en-US',
    });
    expect(data.lines.map((l) => [l.id, l.lineDescription])).toEqual([
      ['first', 'Oak, matt'],
      ['u', null],
    ]);
    expect(data.separators).toEqual([
      { id: 's-end', title: 'After first', groupId: 'g-first', lineIndex: 1, ordinal: 0 },
      { id: 's-u', title: '<script>{{customerName}}', groupId: null, lineIndex: 1, ordinal: 0 },
    ]);
  });

  it('feature 159 — an ungrouped quote keeps the order it was handed and carries no group', async () => {
    const data = await new QuoteDocumentDataBuilder(deps()).build({
      revisedAt: null,
      quote: quote(),
      lines: [line({ id: 'b' }), line({ id: 'a' })],
      language: 'en-US',
    });
    expect(data.lines.map((l) => l.id)).toEqual(['b', 'a']);
    expect(data.groups).toEqual([]);
    expect(data.lines.map((l) => l.groupId)).toEqual([null, null]);
  });

  describe('issue #767 — the buyer of a personal and of a company Organization', () => {
    // `specs/199-quote-request-parties/` A-1 (owner 2026-12-03): the address is the default billing
    // address, as on the quote card, no longer the registered one.
    it('prints a company Organization with its legal name, tax id and default billing address', async () => {
      const data = await new QuoteDocumentDataBuilder(deps()).build({ revisedAt: null, quote: quote(), lines: [line()], language: 'en-US' });
      expect(data.buyer).toMatchObject({
        organizationName: 'Acme',
        legalName: 'Acme Sp. z o.o.',
        taxId: 'PL123',
        address: { line1: 'Bill 3', city: 'Kraków' },
      });
    });

    // A-1: the placeholder head office stays off; the person's own default billing address prints,
    // as on the quote card.
    it('prints the person for a personal Organization: no placeholder tax id, no placeholder head office', async () => {
      const d = deps({
        organizations: {
          findById: vi.fn(async () => ({
            id: 'org-1', name: 'Ola Buyer', legalName: null, taxId: '79963f233e3843bd84e144a8fcdd37f8', isPersonal: true,
            registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
          })),
        } as never,
      });
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: [line()], language: 'en-US' });
      expect(data.buyer).toEqual({
        organizationName: 'Ola Buyer',
        legalName: null,
        taxId: null,
        address: BUYER_PRINTED_ADDRESS,
        customerName: 'Ola Buyer',
        customerEmail: 'ola@example.com',
      });
    });

    // `specs/177-tax-id-scope/` T022 (X3) — since 177 a personal Organization has no tax ID at all.
    it('prints no tax ID for a personal Organization whose taxId is null', async () => {
      const d = deps({
        organizations: {
          findById: vi.fn(async () => ({
            id: 'org-1', name: 'Ola Buyer', legalName: null, taxId: null, isPersonal: true,
            registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
          })),
        } as never,
      });
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: [line()], language: 'en-US' });
      expect(data.buyer?.taxId).toBeNull();
    });
  });

  describe('issue #1904 — the product name in the layout’s language, and the product page', () => {
    const lines = () => [line(), line({ id: 'l2', productId: 'p2', variantId: 'v1', productName: 'Nakrętka zapisana' })];

    it('an English layout prints the catalogue’s English names, read once at the channel and language', async () => {
      const d = deps();
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'en-US' });
      expect(data.lines.map((l) => l.productName)).toEqual(['Catalogue bolt', 'Nut']);
      expect(d.catalogTexts.effectiveTexts).toHaveBeenCalledTimes(1);
      expect(d.catalogTexts.effectiveTexts).toHaveBeenCalledWith(['p1', 'p2'], { channelId: 'ch-a', languageCode: 'en-US' });
    });

    it('a Polish layout prints the Polish names, a language tag matched by its base language', async () => {
      const data = await new QuoteDocumentDataBuilder(deps()).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'pl' });
      expect(data.lines.map((l) => l.productName)).toEqual(['Śruba katalogowa', 'Nakrętka']);
    });

    it('keeps the stored name where the catalogue has none for the product', async () => {
      const d = deps();
      vi.mocked(d.catalogTexts.effectiveTexts).mockResolvedValueOnce(new Map([['p1', { name: '', description: null }]]));
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'en-US' });
      expect(data.lines.map((l) => l.productName)).toEqual(['Bolt', 'Nakrętka zapisana']);
    });

    it('keeps the stored names where the channel does not offer the layout’s language', async () => {
      const d = deps();
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'de-DE' });
      expect(data.lines.map((l) => l.productName)).toEqual(['Bolt', 'Nakrętka zapisana']);
      expect(d.catalogTexts.effectiveTexts).not.toHaveBeenCalled();
    });

    it('a product deleted since the quote was made keeps its stored name and has no page', async () => {
      const d = deps();
      vi.mocked(d.catalogProducts.findByIds).mockResolvedValueOnce([
        { id: 'p1', sku: 'BOLT-1', slug: 'bolt-global', deletedAt: new Date('2026-10-10T00:00:00.000Z'), attributeValues: {} },
      ] as never);
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'en-US' });
      expect(data.lines.map((l) => [l.productName, l.productUrl])).toEqual([
        ['Bolt', null],
        ['Nakrętka zapisana', null],
      ]);
      expect(d.catalogTexts.effectiveTexts).not.toHaveBeenCalled();
      expect(d.catalogUrlKeys.effectiveKeys).not.toHaveBeenCalled();
    });

    it('links each line to its page on the quote channel’s storefront, in the layout’s language', async () => {
      const d = deps();
      const en = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'en-US' });
      // `en-US` is prefixed; `p2` has no English key and falls back to its Global key.
      expect(en.lines.map((l) => l.productUrl)).toEqual([
        'https://shop.example.com/en/p/bolt',
        'https://shop.example.com/en/p/nut-global',
      ]);
      expect(d.storefrontUrl).toHaveBeenCalledWith('ch-a');
      expect(d.catalogUrlKeys.effectiveKeys).toHaveBeenCalledWith(['p1', 'p2'], 'ch-a');
      const pl = await new QuoteDocumentDataBuilder(deps()).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'pl-PL' });
      // The channel's default language is not prefixed.
      expect(pl.lines.map((l) => l.productUrl)).toEqual(['https://shop.example.com/p/sruba', 'https://shop.example.com/p/nakretka']);
    });

    it('no page for a product the channel does not carry (no URL key there)', async () => {
      const d = deps();
      vi.mocked(d.catalogUrlKeys.effectiveKeys).mockResolvedValueOnce(new Map([['p1', KEYS.get('p1')!]]));
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'pl-PL' });
      expect(data.lines.map((l) => l.productUrl)).toEqual(['https://shop.example.com/p/sruba', null]);
    });

    it('falls back to STOREFRONT_BASE_URL when the channel has no storefront address', async () => {
      const d = deps({
        storefrontUrl: (channelId: string) =>
          storefrontAddressFor(async () => '', channelId, 'https://env.example.com'),
      } as never);
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: [line()], language: 'pl-PL' });
      expect(data.lines[0]!.productUrl).toBe('https://env.example.com/p/sruba');
    });

    it('no storefront address anywhere: no page, and the URL keys are not read', async () => {
      const d = deps({ storefrontUrl: vi.fn(async () => null) } as never);
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: [line()], language: 'pl-PL' });
      expect(data.lines[0]!.productUrl).toBeNull();
      expect(d.catalogUrlKeys.effectiveKeys).not.toHaveBeenCalled();
    });

    describe('issue #1932 — a page is linked only for a product the Organization can open', () => {
      const availability = (d: ReturnType<typeof deps>) =>
        vi.mocked((d.catalogTexts as unknown as Pick<CatalogProductAvailabilityPort, 'filterAvailable'>).filterAvailable);
      it('asks availability at the channel, the scope language and the quote Organization’s audience', async () => {
        const d = deps();
        await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'en-US' });
        expect(availability(d)).toHaveBeenCalledTimes(1);
        expect(availability(d)).toHaveBeenCalledWith(['p1', 'p2'], {
          channelId: 'ch-a',
          languageCode: 'en-US',
          audience: { organizationId: 'org-1', authenticated: true },
        });
      });

      it('asks in the language the channel resolves the layout’s to', async () => {
        const d = deps();
        await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'pl' });
        expect(availability(d)).toHaveBeenCalledWith(['p1', 'p2'], expect.objectContaining({ languageCode: 'pl-PL' }));
      });

      it('a product it does not answer keeps its name, SKU and attributes and prints no page', async () => {
        const d = deps();
        availability(d).mockResolvedValueOnce(new Set(['p1']));
        const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'en-US' });
        expect(data.lines[0]).toMatchObject({ productName: 'Catalogue bolt', sku: 'BOLT-1', productUrl: 'https://shop.example.com/en/p/bolt' });
        expect(data.lines[1]).toMatchObject({ productName: 'Nut', sku: 'NUT-1-M8', attributes: { size: 'M8, M10', heavy: 'Yes' }, productUrl: null });
        expect(d.catalogUrlKeys.effectiveKeys).toHaveBeenCalledWith(['p1'], 'ch-a');
      });

      it('nothing available: no page, and the URL keys are not read', async () => {
        const d = deps();
        availability(d).mockResolvedValueOnce(new Set());
        const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'en-US' });
        expect(data.lines.map((l) => [l.productName, l.productUrl])).toEqual([
          ['Catalogue bolt', null],
          ['Nut', null],
        ]);
        expect(d.catalogUrlKeys.effectiveKeys).not.toHaveBeenCalled();
      });

      it('no storefront address: availability is not asked', async () => {
        const d = deps({ storefrontUrl: vi.fn(async () => null) } as never);
        await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote(), lines: lines(), language: 'en-US' });
        expect(availability(d)).not.toHaveBeenCalled();
      });
    });

    it('a quote with no channel reads names and pages at the system default channel', async () => {
      const d = deps();
      const data = await new QuoteDocumentDataBuilder(d).build({ revisedAt: null, quote: quote({ salesChannelId: null }), lines: [line()], language: 'en-US' });
      expect(d.catalogTexts.effectiveTexts).toHaveBeenCalledWith(expect.arrayContaining(['p1']), { channelId: 'ch-default', languageCode: 'en-US' });
      expect(d.storefrontUrl).toHaveBeenCalledWith('ch-default');
      expect(data.lines[0]).toMatchObject({ productName: 'Catalogue bolt', productUrl: 'https://shop.example.com/p/bolt' });
    });
  });

  it('suggests the requester’s language while the channel offers it, else the default of the channel or of the system default one', async () => {
    const builder = new QuoteDocumentDataBuilder(deps());
    expect(await builder.suggestedLanguage('ch-a', null)).toBe('pl-PL');
    expect(await builder.suggestedLanguage('ch-a', 'en-US')).toBe('en-US');
    expect(await builder.suggestedLanguage('ch-a', 'fr-FR')).toBe('pl-PL');
    expect(await builder.suggestedLanguage(null, null)).toBe('en-US');
    expect(await builder.suggestedLanguage('ch-gone', null)).toBe('en-US');
  });

  it('issue #2582 — a German document prints yes and no from the bundle', async () => {
    const unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    try {
      const german: Readonly<Record<string, string>> = { 'documentTexts.booleans.yes': 'Ja', 'documentTexts.booleans.no': 'Nein' };
      const translate = vi.fn(async (key: string, language: string) =>
        language === 'de' && german[key] ? german[key] : `quote_requests.${key}`,
      );
      const data = await new QuoteDocumentDataBuilder(deps({ translate })).build({
        revisedAt: null,
        quote: quote(),
        lines: [line({ id: 'l2', productId: 'p2', variantId: 'v1', productName: 'Nut' })],
        language: 'de-DE',
      });
      expect(data.lines[0]!.attributes['heavy']).toBe('Ja');
      // The quote's own channel, whoever asks for the PDF.
      expect(translate).toHaveBeenCalledWith('documentTexts.booleans.yes', 'de', undefined, { channel: 'ch-a' });
    } finally {
      unregister();
    }
  });
});

/** Issue #2520 — the quote dialog offers the built-in layout in the channel's enabled languages. */
describe('QuoteDocumentDataBuilder — the built-in layout’s languages', () => {
  it('are the delivered ones, then the channel’s that are switched on', async () => {
    const unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    try {
      const channel = { ...CHANNEL, languages: ['pl-PL', 'de-DE', 'fr-FR'] };
      const salesChannels = { getById: async () => channel, getSystemDefault: async () => DEFAULT_CHANNEL };
      const builder = new QuoteDocumentDataBuilder(deps({ salesChannels: salesChannels as never }));
      expect(await builder.builtInLanguages('ch-a', ['en-US', 'pl-PL'])).toEqual(['en-US', 'pl-PL', 'de-DE']);
    } finally {
      unregister();
    }
  });
});
