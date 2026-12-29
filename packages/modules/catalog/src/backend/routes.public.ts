import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withProductOfferJsonLd } from './services/product-structured-data.js';
import { z } from 'zod';
import type { CatalogQueryService, FilterNarrowing } from './services/catalog-query.service.js';
import type { ProductLinkService } from './services/product-link.service.js';
import type { BundleService } from './services/bundle.service.js';
import type { ProductCountCache } from './services/product-count-cache.js';
import { parseListingFilterQuery } from './listing-filter-query.js';
import {
  ERROR_CODES,
  isPriceSort,
  listingCurrencyQuerySchema,
  listingPriceChannelContext,
  productLinkKindSchema,
  productListIdsSchema,
  productListPageRefusals,
  productListPageSchema,
  PRODUCT_LIST_MAX_PAGE,
  productDetailQuerySchema,
  priceRangeBasisRequestSchema,
  productListSortSchema,
  requestScopeLanguage,
  resolveListingCurrency,
  validateBundleConfigurationRequestSchema,
  type DisplayMode,
  type ListingPriceOrderPort,
  type PriceRangeBasisRequest,
  type ProductAudience,
  type ProductListCapabilities,
  type ProductListSort,
  type BuyerTaxRateReader,
  type ProductType,
  type SearchQueryPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { effectiveState, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import { markPersonalisedPricing, pricedAudienceOf, productAudienceOf } from '@endora-commerce/platform/http';
import { grossRangeRates } from './services/listing-price-range.js';
import { vatRateFieldFor, type BuyerVatRates } from './services/product-vat-rates.js';

/**
 * Public catalog routes (US1 read surface).
 * Storefront SSR + crawlers + anonymous API consumers. No auth.
 *
 * Read-backend selection (T067/T068):
 *   - A listing that carries a text query (`q`) is served from Meilisearch
 *     whenever a read backend was wired AND `search` is effectively present.
 *     Nobody opts in to that: a substring match in Postgres tolerates no
 *     misspelling, so a buyer's typo is only forgiven by the engine.
 *   - `CATALOG_SEARCH_BACKEND=meilisearch` widens that to every listing,
 *     browsing included; `CATALOG_SEARCH_BACKEND=postgres` narrows it to none.
 *     See {@link indexAnswersListing}.
 *   - When the index is unreachable, `searchQueryPort` answers
 *     `{ status: 'index-unavailable' }` and the route degrades to the Postgres
 *     path (R-08 reserved-fallback, so search is never fully broken).
 *   - The `changedSince` query param stays on Postgres because it has no
 *     equivalent in the Meilisearch index today, and so does any price
 *     ordering or price range (feature 086).
 */

/**
 * Whether the search index, rather than Postgres, is asked for this listing —
 * the half of the decision `CATALOG_SEARCH_BACKEND` and the request settle
 * between them. Whether `search` is present, and whether the request needs
 * something the index cannot express, are decided beside the call.
 *
 * The variable used to be the whole answer, and unset meant Postgres for
 * everything. That left the storefront's search box split in two on every
 * instance that never set it — which was every instance, since nothing this
 * repository ships sets it: the typeahead popup reads the index
 * unconditionally and forgave `helmest`, and the results page it leads to ran
 * `sku ILIKE '%helmest%'` and reported nothing found.
 *
 * So the default follows what was asked. A text query is a search and goes to
 * the search module; a listing without one is browsing and stays where it
 * was, because moving it would change the backend of every category page on
 * every instance for no behaviour a buyer can see.
 */
function indexAnswersListing(
  configured: string | undefined,
  q: string | undefined,
): boolean {
  if (configured === 'meilisearch') return true;
  if (configured === 'postgres') return false;
  return q !== undefined && q.trim().length > 0;
}

const acceptLanguageHeaderSchema = z.string().optional();

export interface CatalogPublicDeps {
  queryService: CatalogQueryService;
  /**
   * `search`'s Meilisearch read backend, as the port it publishes; routed
   * through when the env var enables it and `search` is effectively present.
   * Absent in a composition that wires no read backend at all.
   */
  searchQueryService?: SearchQueryPort;
  /**
   * Feature 002 US4 — public ProductLink reads. Optional so foundation-era
   * tests/composition that don't wire it stay green; when undefined, the
   * `/products/:id/links` route is not registered.
   */
  productLinkService?: ProductLinkService;
  /**
   * Feature 002 US5 — public bundle-configuration validation. Optional
   * for the same reason as productLinkService.
   */
  bundleService?: BundleService;
  /**
   * Resolves the `general.product_image_placeholder_url` setting (global or
   * per sales channel) for the given channel code. Returns the configured URL,
   * or null when unset / on any resolution error. When supplied, storefront
   * product summaries and details with no image of their own fall back to it.
   */
  resolveProductImagePlaceholderUrl?: (
    salesChannelCode: string | undefined,
  ) => Promise<string | null>;
  /**
   * Feature 086 — the ordering slice of `pricingService`, for the one thing
   * this route decides before the query runs: whether the page may show prices
   * at all (FR-016).
   *
   * A page-level display mode of `none` is `price_lists`' fact and is asked of
   * it. Optional in the signature only — a composition that wires no pricing
   * at all cannot be asked for a price ordering either, and the query service
   * refuses loudly when it is.
   */
  listingPriceOrder?: ListingPriceOrderPort;
  /**
   * Issue #852 — the buyer's VAT rate per product tax class, by the rule the
   * cart and the order use. Each product of a listing and the product page
   * carry it as `vatRate`. Absent in a composition that wires none, and then
   * no product carries one.
   */
  productTaxRates?: BuyerTaxRateReader;
  /**
   * `specs/221-numbered-pagination/` — the product count's cache (five minutes per listing,
   * channel, language and audience). Absent in a composition that wires none, and then every
   * count is computed per request.
   */
  productCountCache?: ProductCountCache;
}

export async function registerCatalogPublicRoutes(
  app: FastifyInstance,
  deps: CatalogPublicDeps,
): Promise<void> {
  const { queryService, searchQueryService } = deps;
  const resolvePlaceholder = deps.resolveProductImagePlaceholderUrl;

  // Fills `primaryAssetUrl` on imageless summaries with the configured
  // placeholder (resolved once per request, only when at least one item needs
  // it). Leaves products that already have an image untouched.
  async function withListPlaceholder<
    T extends { data: Array<{ primaryAssetUrl: string | null }> },
  >(result: T, salesChannelCode: string | undefined): Promise<T> {
    if (!resolvePlaceholder) return result;
    if (!result.data.some((p) => !p.primaryAssetUrl)) return result;
    const url = await resolvePlaceholder(salesChannelCode);
    if (!url) return result;
    return {
      ...result,
      data: result.data.map((p) =>
        p.primaryAssetUrl ? p : { ...p, primaryAssetUrl: url },
      ),
    };
  }

  /**
   * Issue #852 — each product's VAT rate for this buyer, so the storefront
   * derives a gross price at the product's own rate rather than a flat one.
   *
   * The rate is the buyer's: it depends on `audience.organizationId` and on
   * nothing else about the caller, which is what keeps it out of every shared
   * cache. A caller naming an Organization is answered `private, no-store`
   * (`markPersonalisedPricing`, set before this runs); a caller naming none —
   * the only answer a shared cache may hold — is answered the guest's rate,
   * the same for every such caller.
   *
   * A failed resolution answers `vatRate: null` on every product, and the
   * storefront shows the net: a listing is not refused because a rate could
   * not be read, and no rate is invented for it. A switched-off owner is not a
   * failure to tolerate (issue #84) and is re-thrown; both owners are
   * non-deactivatable today.
   *
   * Call it once per request: the answer reads the buyer's tax profile once,
   * however many times the request asks it (issue #3195).
   */
  function vatRatesFor(ctx: ReturnType<typeof readContext>, log: FastifyRequest['log']): BuyerVatRates | undefined {
    if (!deps.productTaxRates) return undefined;
    // RP-14 — the VAT rate is the priced Organization's (the payer's on its terms).
    const rates = deps.productTaxRates(ctx.audience.pricingOrganizationId ?? ctx.audience.organizationId);
    return async (productTypes) => {
      try {
        return await rates(productTypes);
      } catch (err) {
        // A failed read degrades to "no rate", never to a rate: see above.
        rethrowIfModuleDisabled(err);
        log.warn({ err }, 'catalog: VAT rate resolution failed; answering no rate');
        return null;
      }
    };
  }

  /** Each product with its rate for this buyer ({@link vatRatesFor}). */
  async function withVatRates<T extends { type: ProductType }>(
    products: T[],
    vatRates: BuyerVatRates | undefined,
  ): Promise<Array<T & { vatRate?: number | null }>> {
    const vatRateOf = await vatRateFieldFor(vatRates, products);
    return products.map((p) => ({ ...p, ...vatRateOf(p) }));
  }

  /**
   * Feature 086 / FR-016 — may this page order or filter by price at all?
   *
   * A refusal rather than a degradation: an ordering by a number the page may
   * not show discloses that number's rank, which is most of what a competitor
   * wants, and it is cheap to get right and expensive to retrofit.
   *
   * The one condition is a **page-level display mode of `none`**, the supported
   * "hide prices until login" configuration — since issue #492 also the only
   * one: the sales channel's own price-visibility flag, which withheld prices
   * from every viewer, is retired into it. Page-level, deliberately:
   * withdrawing the control because one product is overridden to `none` would
   * make the sort appear and disappear as a buyer walks the catalogue (spec
   * clarification 2). Such a product takes no part in the order or a range all
   * the same (issue #491): `price_lists` withholds its amount and leaves it out
   * of the price order, so the walk meets it in the unpriced tail.
   *
   * The mode is resolved for **this viewer**, so the same shop refuses an
   * anonymous visitor and serves a signed-in buyer where the two `pricing.*`
   * settings keys differ, which is exactly what the configuration means.
   */
  async function priceControlsAvailable(
    ctx: ReturnType<typeof readContext>,
  ): Promise<{ available: boolean; reason?: string; mode?: DisplayMode }> {
    if (!deps.listingPriceOrder) return { available: true };
    const organization =
      ctx.audience.organizationId === null ? null : { id: ctx.audience.organizationId };
    const mode = await deps.listingPriceOrder.pageDisplayMode({
      context: {
        ...listingPriceChannelContext(ctx.resolvedChannel, ctx.currency),
        organization,
      },
    });
    if (mode === 'none') {
      return {
        available: false,
        reason:
          'Prices are not displayed on this page, so the catalogue cannot be ordered or filtered by price.',
        mode,
      };
    }
    return { available: true, mode };
  }

  // GET /api/v1/catalog/products
  app.get('/api/v1/catalog/products', async (request, reply) => {
    const { q, ids, limit, cursor, sort: requestedSort, categorySlug, attributeFilters, changedSince, minPrice, maxPrice, priceBasis, page: requestedPage } =
      parseListQuery(request);
    const ctx = await pricedContext(request);
    // The page's prices are resolved for this caller, so a page resolved for a
    // buying organisation must not enter a shared cache.
    markPersonalisedPricing(reply, ctx.audience);

    assertPriceRange({ minPrice, maxPrice });
    // Resolved once and used twice: to refuse the request, and to tell the
    // storefront whether to render the controls at all (FR-023). One answer, so
    // a page cannot advertise a control the next request refuses.
    const priceControls = await priceControlsAvailable(ctx);
    const wantsPrice = isPriceSort(requestedSort) || minPrice !== undefined || maxPrice !== undefined;
    if (wantsPrice && !priceControls.available) {
      request.log.info(
        { channel: ctx.resolvedChannel.code },
        'catalog: price ordering refused — this page does not display prices',
      );
      throw new HttpError(400, ERROR_CODES.PRICE_ORDERING_UNAVAILABLE, priceControls.reason!);
    }
    const vatRates = vatRatesFor(ctx, request.log);
    // Issue #2678 — offered or not, a request for the rating order is answered: without it the listing
    // is the default one, and says so here.
    const ratingOrdering = await queryService.offersRatingOrder(ctx);
    const sort = requestedSort === '-rating' && !ratingOrdering ? undefined : requestedSort;
    const capabilities: ProductListCapabilities = {
      priceOrdering: priceControls.available,
      ratingOrdering,
      ...(priceControls.mode !== undefined ? { priceDisplayMode: priceControls.mode } : {}),
      ...(priceControls.available
        ? { priceRangeBasis: (await grossRangeRates(priceBasis, priceControls.mode, vatRates)) === null ? 'net' : 'gross' }
        : {}),
    };

    // Issue #144 — the presence answer is *decided* here, before the query, and
    // never caught after it. Constitution XVII: a module that is off behaves as
    // if never installed, and with `search` never installed this listing is the
    // Postgres query below.
    //
    // A degrade rather than a refusal, deliberately: `catalog` is
    // non-deactivatable, Postgres is this route's default backend, and 503-ing a
    // public catalogue because an optional search module is off would take the
    // storefront down for a capability it never required. The manifest declares
    // it, in `nonBindingDependencies`, so the operator's confirmation dialog
    // says so before they flip `search` off.
    //
    // Issue #153 — `searchQueryService` is `search`'s **port** now, not a
    // `SearchQueryService` this module constructed out of `search`'s class. The
    // two facts that follow are why the code below looks different:
    //
    //  - the presence probe is load-bearing rather than belt-and-braces. A
    //    port resolution is gated, so calling it with `search` off throws
    //    `ModuleDisabledError` — which is exactly what must not reach a public
    //    catalogue listing;
    //  - the unreachable-index fallback is read off the return type. It used to
    //    be `catch (err) { if (err instanceof SearchBackendUnavailable) … else
    //    throw err }`, which is the conditional re-throw `check:port-catches`
    //    refuses around a port call, and refuses because a status test lets a
    //    switched-off module through by accident. `SearchListOutcome` states
    //    the two answers, and the conversion happens inside `search`.
    //
    // Feature 086 adds one conjunct: **and no price ordering or price range was
    // requested.** Not because Meilisearch cannot sort — issue #287 repaired
    // that, and `name` and `-createdAt` are answered by the index now — but
    // because the index has never carried a price, deliberately: one document
    // per product per channel, and per-buyer pricing would multiply the corpus
    // by the customer base. Nor could it express the resolution even if the
    // fields were there: its `sort` is a tie-break *sequence*, not a coalesce,
    // so `[priceOnListA, priceOnListB]` orders every product A prices above
    // every product it does not and only then consults B — a different relation
    // from "A's price if A prices it, else B's".
    //
    // A search document carries no price at all (issue #287), and since
    // feature 160 a product has none of its own either: the price is the
    // viewer's, resolved from the price books.
    const useMeili =
      indexAnswersListing(process.env['CATALOG_SEARCH_BACKEND'], q) &&
      searchQueryService !== undefined &&
      effectiveState.isPresent('search') &&
      changedSince === undefined &&
      // Issue #590 — the index has no id filter; a read by id is Postgres's.
      ids === undefined &&
      // `specs/221-numbered-pagination/` FR-044 — a numbered page is cut by position in the
      // database's own ordering, whatever the search backend.
      requestedPage === undefined &&
      // Issue #2678 — the index carries no rating either: its score depends on the channel's settings.
      sort !== '-rating' &&
      !wantsPrice;
    if (useMeili) {
      const outcome = await searchQueryService.listProducts(
        {
          ...(q !== undefined ? { q } : {}),
          limit,
          ...(cursor !== undefined ? { cursor } : {}),
          ...(sort !== undefined ? { sort } : {}),
          // Issue #3087 — the index knows a category by its current slug only.
          ...(categorySlug !== undefined ? { categorySlug: await queryService.currentCategorySlug(categorySlug) } : {}),
          ...(attributeFilters !== undefined ? { attributeFilters } : {}),
        },
        ctx,
      );
      if (outcome.status === 'ok') {
        reply.header('x-search-backend', 'meilisearch');
        const page = await withListPlaceholder(outcome.result, ctx.resolvedChannel.code);
        return { ...page, data: await withVatRates(page.data, vatRates), capabilities };
      }
      request.log.warn(
        { err: outcome.reason },
        'meilisearch unavailable; falling back to postgres',
      );
    }

    // Issue #420 — the service refuses a price control on a page that hides
    // prices by itself; handing it the mode resolved above spares it asking twice.
    //
    // `specs/221-numbered-pagination/` FR-043 — a numbered page may be answered from the product
    // count the cache holds for this caller, read and never computed.
    const countCache = deps.productCountCache;
    const result = await queryService.listProducts(
      { q, ids, limit, cursor, sort, categorySlug, attributeFilters, changedSince, minPrice, maxPrice, priceBasis, page: requestedPage },
      { ...ctx, vatRates, ...(priceControls.mode !== undefined ? { pageDisplayMode: priceControls.mode } : {}) },
      requestedPage !== undefined && countCache !== undefined
        ? { knownCount: (listing) => countCache.knownTotalItems(listing, ctx.audience) }
        : {},
    );
    reply.header('x-search-backend', 'postgres');
    const page = await withListPlaceholder(result, ctx.resolvedChannel.code);
    return { ...page, data: await withVatRates(page.data, vatRates), capabilities };
  });

  // GET /api/v1/catalog/product-count — `specs/221-numbered-pagination/` FR-046: how many products
  // the listing narrowed by `filter[category]` and `filter[attr.<key>]` holds for this caller, at
  // most five minutes old, or `null` when the count did not finish inside its time limit (FR-050).
  // Not under `/catalog/products/…`, where a product slug `count` would collide with
  // `/products/:idOrSlug`. Read from the database whatever the search backend (FR-044).
  app.get('/api/v1/catalog/product-count', async (request, reply) => {
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const range = parsePriceRange(raw);
    assertPriceRange(range);
    const priced = range.minPrice !== undefined || range.maxPrice !== undefined;
    const filter = { ...parseListingFilterQuery(raw), ...range };
    const caller = priced ? await pricedContext(request) : readContext(request);
    const ctx = priced ? { ...caller, vatRates: vatRatesFor(caller, request.log) } : caller;
    // The count is the caller's audience's (FR-013), so a count for a signed-in caller must not
    // enter a shared cache, where it could be served to another audience.
    markPersonalisedPricing(reply, ctx.audience);
    const prepared = await queryService.prepareProductCount(filter, ctx);
    // Issue #3437 — a count under a price range is over this caller's own prices: never cached.
    if (deps.productCountCache && !priced) {
      return { totalItems: await deps.productCountCache.totalItems(prepared.listing, ctx.audience, prepared.count) };
    }
    const outcome = await prepared.count(ctx.audience);
    return { totalItems: typeof outcome === 'number' ? outcome : null };
  });

  // GET /api/v1/catalog/products/:idOrSlug
  app.get<{ Params: { idOrSlug: string } }>(
    '/api/v1/catalog/products/:idOrSlug',
    async (request, reply) => {
      // Feature 172 (research R-11) — `?include=content` asks for the product
      // page's Page Builder content; any other `include` is refused (400).
      const query = productDetailQuerySchema.parse(request.query ?? {});
      const ctx = await pricedContext(request);
      markPersonalisedPricing(reply, ctx.audience);
      // Issue #3164 — its links and the lines of a set carry their rates too.
      const vatRates = vatRatesFor(ctx, request.log);
      const found = await queryService.getProductByIdOrSlug(
        request.params.idOrSlug,
        { ...ctx, vatRates },
        // Issue #3088 — a slug a document stored may be one the product had before.
        { formerSlug: query.formerSlug === 'accept', variantPrices: true },
      );
      const product = (await withVatRates([found], vatRates))[0] ?? found;
      // Issue #3160 — with the rate known, the offer states the price the page shows.
      product.structuredDataJsonLd = withProductOfferJsonLd(product);
      // Imageless product → fall back to the configured placeholder so the PDP
      // hero/card renders something instead of an empty box.
      if (
        resolvePlaceholder &&
        !product.primaryAssetUrl &&
        product.assets.length === 0
      ) {
        const url = await resolvePlaceholder(ctx.resolvedChannel.code);
        if (url) product.primaryAssetUrl = url;
      }
      // Read only after the product was found visible to this request, and only
      // when asked: every other read of the product — the external API, the
      // listings, every port — stays byte-identical (FR-036, FR-042).
      if (query.include === 'content') {
        const contentAttributes = await queryService.getProductPageContent(
          product.id,
          product.attributeSet?.id,
          ctx,
        );
        return { data: { ...product, contentAttributes } };
      }
      return { data: product };
    },
  );

  // Feature 002 US4 — public Product Links read.
  if (deps.productLinkService) {
    const links = deps.productLinkService;
    app.get<{ Params: { idOrSlug: string }; Querystring: { kind?: string } }>(
      '/api/v1/catalog/products/:idOrSlug/links',
      async (request, reply) => {
        const ctx = await pricedContext(request);
        markPersonalisedPricing(reply, ctx.audience);
        const product = await queryService.getProductByIdOrSlug(
          request.params.idOrSlug,
          ctx,
        );
        const kind = request.query.kind
          ? productLinkKindSchema.parse(request.query.kind)
          : undefined;
        const rows = await links.listForStorefront(product.id, { ...ctx, vatRates: vatRatesFor(ctx, request.log) }, kind);
        return { data: rows };
      },
    );
  }

  // Feature 002 US5 — public bundle-configuration validation. Pure
  // compute, no state mutation; only POST on the public surface. Errors
  // are returned inside the data envelope so the storefront can highlight
  // each offending slot — except PRODUCT_TYPE_MISMATCH (400) and
  // PRODUCT_NOT_FOUND (404), which are HTTP-level rejections.
  if (deps.bundleService) {
    const bundle = deps.bundleService;
    app.post<{ Params: { idOrSlug: string } }>(
      '/api/v1/catalog/products/:idOrSlug/bundle-configuration/validate',
      {
        schema: { body: validateBundleConfigurationRequestSchema },
      },
      async (request) => {
        const ctx = await pricedContext(request);
        const product = await queryService.getProductByIdOrSlug(
          request.params.idOrSlug,
          ctx,
        );
        const body = validateBundleConfigurationRequestSchema.parse(request.body);
        const result = await bundle.validateConfiguration(product.id, body.selections, (ids) =>
          queryService.filterAvailableForRequest(ids, ctx),
        );
        return { data: result };
      },
    );
  }

  // GET /api/v1/catalog/categories
  app.get('/api/v1/catalog/categories', async (request, reply) => {
    const ctx = await pricedContext(request);
    assertChannelDiscriminator(request.query, ctx.resolvedChannel.code);
    // Feature 163 — the tree is cut by what this caller may reach (a category
    // whose products are all restricted to an organisation is not shown to the
    // public), so a caller's tree must not enter a shared cache.
    markPersonalisedPricing(reply, ctx.audience);
    const tree = await queryService.getCategoryTree(ctx);
    return { data: tree };
  });

  // GET /api/v1/catalog/categories/:id/content — the Page Builder document of
  // one category's storefront page, resolved to the caller's language.
  app.get<{ Params: { id: string } }>(
    '/api/v1/catalog/categories/:id/content',
    async (request) => {
      const ctx = await pricedContext(request);
      assertChannelDiscriminator(request.query, ctx.resolvedChannel.code);
      const content = await queryService.getCategoryPageContent(request.params.id, ctx);
      return { data: content };
    },
  );

  // GET /api/v1/catalog/filters
  app.get('/api/v1/catalog/filters', async (request, reply) => {
    const caller = await pricedContext(request);
    const ctx = { ...caller, vatRates: vatRatesFor(caller, request.log) };
    // Feature 163 — the facet counts are counted over what this caller may
    // reach, so they are the caller's and must not enter a shared cache.
    markPersonalisedPricing(reply, ctx.audience);
    // Issue #1326 — with a text query the counts are the result set's, and
    // the result set is the one `GET /catalog/products?q=` lists: the index's
    // when it answers that listing, Postgres's text match when the listing
    // degrades there. The counting stays Postgres's either way — the index
    // contributes ids, never a count, because it does not carry who may see a
    // product (issue #227).
    //
    // Issue #1380 — and the listing's category and attribute filters narrow
    // them too, read by the listing's own parser. The category narrows the
    // index's matches as it narrows the listing's; the attribute filters are
    // never sent to the index, because a facet's count is taken under every
    // selection **but its own** (OR within a facet, AND across facets), so
    // they are applied per facet while counting.
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const range = parsePriceRange(raw);
    assertPriceRange(range);
    const listing: FilterNarrowing = { ...parseListingFilterQuery(raw), ...range };
    const rawQ = raw['q'];
    const q = typeof rawQ === 'string' && rawQ.trim().length > 0 ? rawQ : undefined;
    if (q === undefined) {
      return {
        data:
          Object.values(listing).every((v) => v === undefined)
            ? await queryService.getFilterDefinitions(ctx)
            : await queryService.getFilterDefinitions(ctx, listing),
      };
    }
    if (
      indexAnswersListing(process.env['CATALOG_SEARCH_BACKEND'], q) &&
      searchQueryService !== undefined &&
      effectiveState.isPresent('search') &&
      // The list a price range narrows is Postgres's (feature 086), so its counts are too.
      range.minPrice === undefined &&
      range.maxPrice === undefined
    ) {
      const outcome = await searchQueryService.matchingProductIds(
        {
          q,
          ...(listing.categorySlug !== undefined
            ? { categorySlug: await queryService.currentCategorySlug(listing.categorySlug) }
            : {}),
        },
        ctx,
      );
      if (outcome.status === 'ok') {
        reply.header('x-search-backend', 'meilisearch');
        return { data: await queryService.getFilterDefinitions(ctx, { ids: outcome.ids, ...listing }) };
      }
      request.log.warn(
        { err: outcome.reason },
        'meilisearch unavailable; counting filters over the postgres match',
      );
    }
    reply.header('x-search-backend', 'postgres');
    return { data: await queryService.getFilterDefinitions(ctx, { q, ...listing }) };
  });
}

/**
 * The catalogue's request context: the resolved channel, the request language and
 * the audience from the session. Exported for the URL-key resolve route (feature
 * 163), which must read a request exactly as the product page does.
 */
/**
 * {@link readContext} with the **priced** audience (`specs/182-related-payers/` FR-115,
 * research R-4): a buyer on a payer's commercial terms sees that payer's prices and VAT rate,
 * while visibility and the display mode stay its own. The one derivation of "who is priced".
 */
export async function pricedContext(request: FastifyRequest): Promise<ReturnType<typeof readContext>> {
  return { ...readContext(request), audience: await pricedAudienceOf(request) };
}

export function readContext(request: FastifyRequest): {
  resolvedChannel: {
    id: string;
    code: string;
    defaultCurrency: string;
    defaultLanguage: string;
    languages: readonly string[];
    prefixDefaultLanguage: boolean;
  };
  audience: ProductAudience;
  preferredLanguage?: string | undefined;
  currency: string;
} {
  // Feature 053 / FR-002: the sales channel is resolved once by the canonical
  // middleware. Read it here instead of re-parsing the `x-sales-channel` header.
  const ch = getResolvedChannel(request);
  // Issue #249 — the currency every read on this request is priced in,
  // resolved once here so a listing, its ordering, its price range and the
  // Meilisearch path cannot disagree. A malformed `?currency=` is a 400 (the
  // ZodError reaches the error envelope); one the channel does not offer falls
  // back to its default — see `resolveListingCurrency`.
  const requestedCurrency = (request.query as Record<string, unknown> | undefined)?.['currency'];
  const currency = resolveListingCurrency(
    requestedCurrency === undefined ? undefined : listingCurrencyQuerySchema.parse(requestedCurrency),
    ch,
  );
  // Issue #397 — the request language is the channel's language the header asks
  // for: q-weighted, matched exactly then by base language, else the default.
  const acceptLanguage = acceptLanguageHeaderSchema.parse(request.headers['accept-language']);
  const preferredLanguage = acceptLanguage ? requestScopeLanguage(ch, acceptLanguage) : undefined;
  return {
    resolvedChannel: {
      id: ch.id,
      code: ch.code,
      defaultCurrency: ch.defaultCurrency,
      defaultLanguage: ch.defaultLanguage,
      // Feature 163 — the channel's content languages, from the resolved record.
      languages: ch.languages,
      // Feature 167 — whether its default language carries a URL prefix.
      prefixDefaultLanguage: ch.prefixDefaultLanguage,
    },
    audience: productAudienceOf(request),
    preferredLanguage,
    currency,
  };
}

/**
 * Parses list-query parameters out of the request URL, including the nested
 * `filter[attr.<key>]=value` syntax. We hand-parse this because Fastify's
 * default query parser flattens bracketed keys into strings.
 */
function parseListQuery(request: FastifyRequest): {
  q?: string | undefined;
  ids?: readonly string[] | undefined;
  limit: number;
  cursor?: string | undefined;
  sort?: ProductListSort | undefined;
  categorySlug?: string | undefined;
  attributeFilters?: Record<string, string[]>;
  changedSince?: string | undefined;
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  priceBasis?: PriceRangeBasisRequest | undefined;
  page?: number | undefined;
} {
  const raw = (request.query ?? {}) as Record<string, unknown>;

  const q = typeof raw['q'] === 'string' ? raw['q'] : undefined;
  const ids = parseIds(raw['ids']);
  const page = parsePage(raw['page']);
  const limitRaw = typeof raw['limit'] === 'string' ? Number(raw['limit']) : undefined;
  const limitAsked = Number.isFinite(limitRaw) && limitRaw! > 0 ? limitRaw! : undefined;
  const limit = limitAsked !== undefined ? Math.min(200, limitAsked) : 50;
  const cursor = typeof raw['cursor'] === 'string' ? raw['cursor'] : undefined;
  const changedSince = typeof raw['changedSince'] === 'string' ? raw['changedSince'] : undefined;

  // The enum is the contract's, read once, so a member added there reaches this
  // route without a second list to keep in step (feature 086 added two).
  const sortRaw = typeof raw['sort'] === 'string' ? raw['sort'] : undefined;
  const sortParsed = productListSortSchema.safeParse(sortRaw);
  const sort: ProductListSort | undefined = sortParsed.success ? sortParsed.data : undefined;

  const { minPrice, maxPrice, priceBasis } = parsePriceRange(raw);

  // `specs/221-numbered-pagination/` FR-042 — what `page` may not be combined with, refused by the
  // contract's own rule over what was read here. `limit` is the one asked for, before the cap of
  // 200 above, so `limit=300&page=2` is refused rather than answered at 200 a page.
  const refusals = productListPageRefusals({
    page,
    cursor,
    q,
    ids,
    changedSince,
    sort,
    minPrice,
    maxPrice,
    limit: limitAsked,
  });
  if (refusals.length > 0) {
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      refusals.map((r) => `${r.path}: ${r.issue}`).join(' '),
      refusals.map((r) => ({ path: r.path, issue: r.issue })),
    );
  }

  // Issue #1380 — the one parser `GET /catalog/filters` reads the same
  // narrowing with, so the counts and the list are asked one question.
  const { categorySlug, attributeFilters } = parseListingFilterQuery(raw);

  return {
    q,
    ids,
    // A numbered page is cut at whole positions, so a fractional `limit` beside `page` is read down.
    limit: page === undefined ? limit : Math.max(1, Math.floor(limit)),
    cursor,
    sort,
    categorySlug,
    ...(attributeFilters !== undefined ? { attributeFilters } : {}),
    changedSince,
    minPrice,
    maxPrice,
    priceBasis,
    ...(page !== undefined ? { page } : {}),
  };
}

/** The price bounds of a listing request, as `GET /catalog/products`, `/filters` and `/product-count` read them. */
interface PriceRangeQuery {
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  priceBasis?: PriceRangeBasisRequest | undefined;
}

/**
 * Feature 086 — the range bounds. A non-numeric or negative bound is dropped
 * rather than refused, which is what every other malformed parameter on this
 * hand-parsed surface does; `minPrice > maxPrice` is the one the buyer is
 * told about, because it is the one they typed on purpose. A `priceBasis` that
 * is not one is refused too: dropping it would compare other prices than asked.
 */
function parsePriceRange(raw: Record<string, unknown>): PriceRangeQuery {
  const parseBound = (value: unknown): number | undefined => {
    if (typeof value !== 'string' || value.trim() === '') return undefined;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const basis = priceRangeBasisRequestSchema.optional().safeParse(raw['priceBasis']);
  if (!basis.success) {
    const issue = `must be one of ${priceRangeBasisRequestSchema.options.join(', ')}`;
    throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `priceBasis: ${issue}`, [{ path: 'priceBasis', issue }]);
  }
  return { minPrice: parseBound(raw['minPrice']), maxPrice: parseBound(raw['maxPrice']), priceBasis: basis.data };
}

/**
 * FR-008 — a minimum above a maximum is a 400 naming both parameters, not an
 * empty page. An empty page for a contradictory range is indistinguishable from
 * an empty page for a genuine one.
 */
function assertPriceRange({ minPrice, maxPrice }: PriceRangeQuery): void {
  if (minPrice === undefined || maxPrice === undefined || minPrice <= maxPrice) return;
  throw new HttpError(400, ERROR_CODES.PRICE_RANGE_INVALID, 'The minimum price must not exceed the maximum price.', [
    { path: 'minPrice', issue: 'must not exceed maxPrice' },
    { path: 'maxPrice', issue: 'must not be below minPrice' },
  ]);
}

/**
 * `specs/221-numbered-pagination/` — `?page=`, the contract's `productListPageSchema`. Refused
 * rather than dropped, as `?ids=` is: a caller asking for a page is a program, and answering page 1
 * silently would hide its bug. A repeated `page` is refused with the same issue.
 */
function parsePage(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const parsed = typeof value === 'string' ? productListPageSchema.safeParse(value) : null;
  if (parsed === null || !parsed.success) {
    const issue = `must be an integer between 1 and ${String(PRODUCT_LIST_MAX_PAGE)}`;
    throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `page: ${issue}`, [{ path: 'page', issue }]);
  }
  return parsed.data;
}

/**
 * Issue #590 — `?ids=`, the contract's `productListIdsSchema`. Refused rather
 * than dropped, unlike the malformed parameters above: a caller naming products
 * by id is a program, and answering fewer products than it named, silently,
 * would hide its bug. A repeated parameter is refused too — the list is one
 * comma-separated value.
 */
function parseIds(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  const parsed = productListIdsSchema.safeParse(value);
  if (!parsed.success) {
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      parsed.error.issues.map((i) => `ids: ${i.message}`).join(' '),
      parsed.error.issues.map((i) => ({ path: ['ids', ...i.path].join('.'), issue: i.message })),
    );
  }
  return parsed.data;
}

/**
 * Issue #2680 — which categories a channel shows differs per channel, and the storefront's Data
 * Cache keys a `fetch` by its URL, so the reference storefront names the channel in the category
 * reads' URLs (`?channel=`), as it does on the category resolve. The parameter decides nothing:
 * it must be the code of the channel the request resolved to, or the read is refused.
 */
function assertChannelDiscriminator(query: unknown, resolvedCode: string): void {
  const channel = (query as Record<string, unknown> | undefined)?.['channel'];
  if (channel === undefined) return;
  if (typeof channel !== 'string' || channel.toLowerCase() !== resolvedCode.toLowerCase()) {
    throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'channel: must be the sales channel the request resolved to.', [
      { path: 'channel', issue: 'must be the sales channel the request resolved to' },
    ]);
  }
}
