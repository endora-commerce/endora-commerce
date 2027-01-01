import type {
  AdminUserReadPort,
  CatalogAttributeReadPort,
  CatalogAttributeView,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CatalogProductRecord,
  CatalogProductUrlKeyReadPort,
  CustomerAccountReadPort,
  CustomFieldDefinitionReadPort,
  LineGroup,
  OrganizationDetailsPort,
  QuoteRequestDocumentData,
  QuoteRequestParties,
  QuoteRequestSeparator,
} from '@endora-commerce/contracts';
import {
  accountMessageLanguage,
  arrangeLineGroups,
  flattenSections,
  interleaveSeparators,
  organizationCompanyTaxId,
  productPath,
  scopeLanguageOf,
} from '@endora-commerce/contracts';
import { messageLanguageOf, type SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { QuoteRequest } from '../entities/quote-request.entity.js';
import type { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { localized } from '../../document/texts.js';
import { quoteBooleanTextsIn, type QuoteDocumentTranslate } from './texts-in.js';
import { displayAttributeValue, mergedAttributeValues } from '../services/line-attribute-values.js';
import type { PartiesQuote } from '../services/party-candidates-service.js';
import { payerShown, type QuoteVat } from '../services/quote-vat.js';
import { rfqAudience } from '../services/rfq-service.js';

/**
 * Builds the data one quote PDF prints (`data-model.md` §4.1, research R-12).
 *
 * It is handed a quote the caller has already proven the requesting
 * administrator may see (the service's visibility rule), so a template cannot
 * widen what the PDF shows (152 FR-033, Constitution XI). It reads one port per
 * question and one call per port: the organisation, the requesting customer,
 * the assigned representative, the channel, the products and their variants for
 * SKUs and attribute values, the attributes shown on the product page, and the
 * quote's custom-field definitions — of which only those customers may see
 * reach the document.
 *
 * Issue #1904 — a line's product name is the catalogue's effective name at the
 * quote's channel (the system default channel's for a quote with none) in the
 * document's language, as SKU and attributes are read at render time; the
 * stored name stays where the channel does not offer that language, the
 * catalogue answers none, or the product was deleted. Each line also carries
 * its product page on that channel's storefront (`productPath` over the
 * effective URL key, on `sales_channels.storefront_url`, else
 * `STOREFRONT_BASE_URL`), and none for a deleted product.
 *
 * Issue #1932 — only for a product the quote's Organization can open there:
 * the ids are narrowed with `filterAvailable` at the channel, the scope
 * language and the quote Organization's audience before the URL keys are read,
 * as the `effectiveKeys` contract asks of a buyer-facing caller. A line whose
 * product is not available keeps its name, SKU and attributes.
 *
 * Every owner read here is a binding dependency of this module; `catalog`,
 * `custom_fields` and `sales_channels` are non-deactivatable.
 */

export interface QuoteDocumentDataBuilderDeps {
  readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds' | 'listVariantsByProductIds'>;
  readonly attributes: Pick<CatalogAttributeReadPort, 'listByFlag'>;
  readonly customFieldDefinitions: Pick<CustomFieldDefinitionReadPort, 'listForEntity'>;
  readonly organizations: Pick<OrganizationDetailsPort, 'findById'>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findById'>;
  readonly adminUsers: Pick<AdminUserReadPort, 'findById'>;
  readonly salesChannels: Pick<SalesChannelResolutionPort, 'getById' | 'getSystemDefault'>;
  /**
   * Issue #1904 — the effective product names at (channel, language); issue
   * #1932 — which products the quote's Organization can open there.
   */
  readonly catalogTexts: Pick<CatalogProductAvailabilityPort, 'effectiveTexts' | 'filterAvailable'>;
  /** Issue #1904 — the effective URL keys per channel language. */
  readonly catalogUrlKeys: Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  /**
   * Issue #1904 — a channel's storefront address (`storefrontAddressFor`:
   * the setting, then `STOREFRONT_BASE_URL`); `null` when neither is configured.
   */
  readonly storefrontUrl: (salesChannelId: string) => Promise<string | null>;
  /** The VAT the quote shows (issue #3166): its order's once it became one, else the present rate. */
  readonly quoteVat: (
    quote: QuoteDocumentQuote,
    productIds: readonly string[],
  ) => Promise<QuoteVat>;
  /**
   * `specs/199-quote-request-parties/` T035 — the quote's parties as the admin detail reads them
   * (`PartyCandidatesService.partiesOf`, system scope, FR-006 address).
   */
  readonly parties: (quote: PartiesQuote) => Promise<QuoteRequestParties>;
  /**
   * Issue #2582 — this module's bundle through `_i18n`, for the yes and no a
   * boolean value prints in the document's language. Absent: English/Polish.
   */
  readonly translate?: QuoteDocumentTranslate;
  readonly now?: () => Date;
}

export type QuoteDocumentQuote = Pick<
  QuoteRequest,
  | 'id'
  | 'businessId'
  | 'status'
  | 'currentRevisionNumber'
  | 'createdAt'
  | 'submittedAt'
  | 'approvedAt'
  | 'expiresAt'
  | 'headerNote'
  | 'organizationId'
  | 'convertedOrderId'
  | 'customerAccountId'
  | 'assignedAdminUserId'
  | 'salesChannelId'
  | 'customFieldValues'
  | 'currency'
  | 'payerOrganizationId'
  | 'payerFixedAt'
  | 'sharedWithCustomer'
>;

export type QuoteDocumentLine = Pick<
  QuoteRequestItem,
  | 'id'
  | 'productId'
  | 'variantId'
  | 'productName'
  | 'variantLabel'
  | 'quantity'
  | 'packagingUnitName'
  | 'packagingUnitBaseQuantity'
  | 'agreedUnitPrice'
  | 'desiredUnitPrice'
  | 'referenceUnitPrice'
  | 'referenceCurrency'
  | 'lineCurrency'
  | 'lineNote'
> &
  /** Spec 208 — absent reads as no description. */
  Partial<Pick<QuoteRequestItem, 'lineDescription'>> &
  /** Feature 159 — absent reads as ungrouped at position 0. */
  Partial<Pick<QuoteRequestItem, 'groupId' | 'position'>>;

const decimal = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

const fullName = (first: string | null | undefined, last: string | null | undefined): string | null => {
  const name = [first, last].map((part) => (part ?? '').trim()).filter((part) => part !== '').join(' ');
  return name === '' ? null : name;
};

export class QuoteDocumentDataBuilder {
  private readonly now: () => Date;

  constructor(private readonly deps: QuoteDocumentDataBuilderDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * The requester's language while the quote's channel offers it, else that channel's default, as
   * its e-mails (issue #3346) — the system default channel's for a quote with none.
   */
  async suggestedLanguage(
    salesChannelId: string | null | undefined,
    requesterLanguage: string | null | undefined,
  ): Promise<string> {
    const channel = salesChannelId ? await this.deps.salesChannels.getById(salesChannelId) : null;
    return accountMessageLanguage(channel ?? (await this.deps.salesChannels.getSystemDefault()), requesterLanguage);
  }

  /**
   * The languages the built-in layout prints for a quote of this channel (issue #2520): those it is
   * delivered in, then the channel's own that are switched on as translation languages.
   */
  async builtInLanguages(salesChannelId: string | null | undefined, delivered: readonly string[]): Promise<string[]> {
    const channel =
      (salesChannelId ? await this.deps.salesChannels.getById(salesChannelId) : null) ??
      (await this.deps.salesChannels.getSystemDefault());
    const worded = (channel?.languages ?? []).filter((tag) => messageLanguageOf(tag) === tag.split('-')[0]?.toLowerCase());
    return [...new Set([...delivered, ...worded])];
  }

  async build(input: {
    readonly quote: QuoteDocumentQuote;
    /** In storage order; arranged here into the display order (feature 159). */
    readonly lines: readonly QuoteDocumentLine[];
    /** Feature 159 — the quote's stored groups; empty ones are not printed (D2). */
    readonly groups?: readonly LineGroup[];
    readonly language: string;
    /** The customer's proposal per line from the submission record, where the row lost it (146 R4). */
    readonly proposals?: ReadonlyMap<string, number | null>;
    /** Spec 208 — the quote's stored separators; those of a section with no line are not printed (FR-023). */
    readonly separators?: readonly QuoteRequestSeparator[];
    /** Issue #3423 — when the quote's current revision was made; `null` for a quote with no revision. */
    readonly revisedAt: Date | null;
  }): Promise<QuoteRequestDocumentData> {
    const { quote, language } = input;
    // Feature 159 (FR-011) — the one display order; only groups holding a line
    // reach the document (D2, FR-034).
    const sections = arrangeLineGroups(input.groups ?? [], input.lines);
    const lines = flattenSections(sections);
    const groups = sections.flatMap((section) => (section.group ? [section.group] : []));
    const productIds = [...new Set(lines.map((line) => line.productId))];
    const variantParents = [...new Set(lines.filter((line) => line.variantId).map((line) => line.productId))];
    // `specs/199-quote-request-parties/` FR-006, I-5 — a shared request before its first response
    // carries no payer, whoever it is sent to; an operator draft's preview does.
    const payerPrinted = payerShown(quote);
    const [organization, customer, rep, channel, vat, products, variants, attributes, definitions, parties] =
      await Promise.all([
        this.deps.organizations.findById(quote.organizationId),
        this.deps.customerAccounts.findById(quote.customerAccountId),
        quote.assignedAdminUserId ? this.deps.adminUsers.findById(quote.assignedAdminUserId) : null,
        quote.salesChannelId ? this.deps.salesChannels.getById(quote.salesChannelId) : null,
        this.deps.quoteVat(quote, productIds),
        productIds.length > 0 ? this.deps.catalogProducts.findByIds(productIds) : [],
        variantParents.length > 0 ? this.deps.catalogProducts.listVariantsByProductIds(variantParents) : [],
        this.deps.attributes.listByFlag('isVisibleOnProductPage'),
        this.deps.customFieldDefinitions.listForEntity('quote_request'),
        // A-1 (owner 2026-12-03): read also when no payer prints — the buyer block's address is
        // the branch's default billing address the parties carry.
        this.deps.parties({
          organizationId: quote.organizationId,
          customerAccountId: quote.customerAccountId,
          payerOrganizationId: quote.payerOrganizationId ?? null,
          payerFixedAt: quote.payerFixedAt ?? null,
          status: quote.status,
          salesChannelId: quote.salesChannelId ?? null,
        }),
      ]);
    const productById = new Map(products.map((product) => [product.id, product]));
    const variantById = new Map(variants.map((variant) => [variant.id, variant]));
    const { names, urls } = await this.catalogueLinks(
      channel ?? (await this.deps.salesChannels.getSystemDefault()),
      products.filter((product) => !product.deletedAt),
      language,
      quote.organizationId,
    );

    // Issue #2582 — read at the quote's own channel, whoever asks for the PDF.
    const booleans = await quoteBooleanTextsIn(this.deps.translate, language, { channel: quote.salesChannelId ?? null });

    const attributeValues = (line: QuoteDocumentLine): Record<string, string> => {
      const product = productById.get(line.productId);
      if (!product) return {};
      const variant = line.variantId ? variantById.get(line.variantId) : undefined;
      const values = mergedAttributeValues(product, variant);
      const out: Record<string, string> = {};
      for (const attribute of attributes as readonly CatalogAttributeView[]) {
        const text = displayAttributeValue(values[attribute.key], attribute.options ?? [], language, booleans);
        if (text !== '') out[attribute.key] = text;
      }
      return out;
    };

    const bag = quote.customFieldValues ?? {};
    const details = definitions
      .filter(({ definition }) => definition.audience === 'customer')
      .sort((a, b) => a.definition.sortOrder - b.definition.sortOrder)
      .map(({ definition, options }) => ({
        label: localized(definition.label, language, definition.labelDefault || definition.key),
        value: displayAttributeValue(bag[definition.key], options ?? [], language, booleans),
      }))
      .filter((detail) => detail.value.trim() !== '');

    // A personal (B2C) Organization is not a company (#767): the person is the
    // buyer, so its placeholder tax id and its placeholder head office stay off
    // the document. `specs/199-quote-request-parties/` A-1 (owner 2026-12-03,
    // FR-006): the buyer's address is its default billing address, as the quote
    // card and the storefront show it — also when the buyer is the payer and
    // prints once — never the registered head office.
    const company = organization && !organization.isPersonal ? organization : null;
    const address = parties.branch.address;
    const payer = payerPrinted ? (parties.payer ?? null) : null;
    return {
      generatedAt: this.now().toISOString(),
      quote: {
        id: quote.id,
        businessId: quote.businessId,
        status: quote.status,
        revisionNumber: quote.currentRevisionNumber,
        issuedAt: (input.revisedAt ?? quote.submittedAt ?? quote.createdAt).toISOString(),
        createdAt: quote.createdAt.toISOString(),
        submittedAt: quote.submittedAt?.toISOString() ?? null,
        approvedAt: quote.approvedAt?.toISOString() ?? null,
        expiresAt: quote.expiresAt?.toISOString() ?? null,
        headerNote: quote.headerNote ?? null,
        taxRate: vat.taxRate,
        taxRateStatus: vat.status,
        // `specs/199-quote-request-parties/` T035 (FR-020) — the stored document currency.
        currency: quote.currency,
      },
      channel: channel ? { id: channel.id, name: localized(channel.name, language, channel.code) } : null,
      buyer: {
        organizationName: organization?.name ?? '',
        legalName: company?.legalName ?? null,
        taxId: organization ? organizationCompanyTaxId(organization) : null,
        address:
          address && (address.street || address.city)
            ? { line1: address.street, line2: null, postalCode: address.postalCode, city: address.city, country: address.country }
            : null,
        customerName: customer ? fullName(customer.firstName, customer.lastName) : null,
        customerEmail: customer?.email ?? null,
      },
      payer: payer
        ? {
            organizationName: payer.name,
            taxId: payer.taxId,
            address: payer.address
              ? {
                  line1: payer.address.street,
                  line2: null,
                  postalCode: payer.address.postalCode,
                  city: payer.address.city,
                  country: payer.address.country,
                }
              : null,
            sameAsBuyer: payer.organizationId === quote.organizationId,
          }
        : null,
      salesRep: rep ? { name: fullName(rep.firstName, rep.lastName) ?? rep.email, email: rep.email } : null,
      details,
      groups,
      separators: printedSeparators(sections, input.separators ?? []),
      lines: lines.map((line) => {
        const product = productById.get(line.productId);
        const variant = line.variantId ? variantById.get(line.variantId) : undefined;
        return {
          id: line.id,
          productId: line.productId,
          productName: names.get(line.productId) || line.productName,
          variantLabel: line.variantLabel ?? null,
          sku: variant?.sku ?? product?.sku ?? null,
          quantity: line.quantity,
          packagingUnitName: line.packagingUnitName ?? null,
          packagingUnitBaseQuantity: line.packagingUnitBaseQuantity ?? null,
          agreedUnitPrice: decimal(line.agreedUnitPrice),
          proposedUnitPrice: decimal(line.desiredUnitPrice) ?? input.proposals?.get(line.id) ?? null,
          referenceUnitPrice: decimal(line.referenceUnitPrice),
          referenceCurrency: line.referenceCurrency ?? null,
          lineCurrency: line.lineCurrency,
          taxRate: vat.rateOf(line.productId),
          lineNote: line.lineNote ?? null,
          lineDescription: line.lineDescription?.trim() ? line.lineDescription : null,
          attributes: attributeValues(line),
          groupId: groups.some((group) => group.id === line.groupId) ? (line.groupId ?? null) : null,
          position: line.position ?? 0,
          productUrl: urls.get(line.productId) ?? null,
        };
      }),
    };
  }

  /**
   * Issue #1904 — the live products' names in `language` and their pages, at
   * `channel`. Names only where the channel offers the language (else the
   * catalogue's answer would be another language's); pages in the language the
   * channel resolves it to, on its storefront — none without a storefront
   * address, none for a product the channel does not carry, and (issue #1932)
   * none for a product `organizationId` cannot open there: archived, switched
   * off in the scope language, outside its window or its audience. A product
   * a website rule leaves out of the channel is not admitted either: the
   * buyer cannot open its page.
   */
  private async catalogueLinks(
    channel: ScopeChannel,
    products: readonly Pick<CatalogProductRecord, 'id' | 'slug'>[],
    language: string,
    organizationId: string,
  ): Promise<{ names: Map<string, string>; urls: Map<string, string> }> {
    const names = new Map<string, string>();
    const urls = new Map<string, string>();
    if (products.length === 0) return { names, urls };
    const ids = products.map((product) => product.id);
    const scopeLanguage = scopeLanguageOf(channel, language);
    // `scopeLanguageOf` matches exactly, then by base language, else answers the
    // channel's default — so a different base language means "not offered".
    const served = baseLanguage(scopeLanguage) === baseLanguage(language);
    const [texts, origin] = await Promise.all([
      served ? this.deps.catalogTexts.effectiveTexts(ids, { channelId: channel.id, languageCode: scopeLanguage }) : null,
      this.deps.storefrontUrl(channel.id),
    ]);
    for (const [id, text] of texts ?? []) if (text.name.trim() !== '') names.set(id, text.name);
    const base = origin?.trim().replace(/\/+$/, '') ?? '';
    if (base === '') return { names, urls };
    const available = await this.deps.catalogTexts.filterAvailable(ids, {
      channelId: channel.id,
      languageCode: scopeLanguage,
      audience: rfqAudience({ organizationId }),
    });
    const linkable = products.filter((product) => available.has(product.id));
    if (linkable.length === 0) return { names, urls };
    const keys = await this.deps.catalogUrlKeys.effectiveKeys(
      linkable.map((product) => product.id),
      channel.id,
    );
    for (const product of linkable) {
      // A product the channel does not carry has no keys there, and no page.
      const channelKeys = keys.get(product.id);
      const key = channelKeys ? (channelKeys.get(scopeLanguage) ?? product.slug) : null;
      if (!key) continue;
      urls.set(product.id, `${base}${productPath({ key, languageCode: scopeLanguage, channel })}`);
    }
    return { names, urls };
  }
}

/** What a channel needs for a scope language and a product path. */
type ScopeChannel = {
  readonly id: string;
  readonly languages: string[];
  readonly defaultLanguage: string;
  readonly prefixDefaultLanguage: boolean;
};

const baseLanguage = (tag: string): string => tag.split('-')[0]!.toLowerCase();

/**
 * Spec 208 (FR-023) — the separators the document prints, in display order:
 * those of a section holding a line (any other is dropped, not re-homed),
 * placed as `interleaveSeparators` reads them — an index past the end as the
 * end — so `lineIndex` counts the lines of `groupId`'s section.
 */
function printedSeparators(
  sections: Parameters<typeof interleaveSeparators>[0],
  separators: readonly QuoteRequestSeparator[],
): QuoteRequestSeparator[] {
  return interleaveSeparators(sections, separators, { omitEmptyGroups: true }).flatMap((section) =>
    section.rows.flatMap((row) =>
      row.kind === 'separator'
        ? [
            {
              id: row.separator.id,
              title: row.separator.title,
              groupId: section.group?.id ?? null,
              lineIndex: Math.min(row.separator.lineIndex, section.lines.length),
              ordinal: row.separator.ordinal,
            },
          ]
        : [],
    ),
  );
}
