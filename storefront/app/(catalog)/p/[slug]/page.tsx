import type { Metadata } from 'next';
import { routeSegment } from '../../../../lib/route-segment';
import { withoutRedirectedAlternates } from '../../../../lib/seo/hreflang-redirects';
import type { ReactNode } from 'react';
import { categoryLogicalPath } from '@endora-commerce/contracts';
import {
  type AddToCartResult,
  nextAddToCartToken,
} from '../../../../lib/cartAddState';
import type { OneClickPurchase, OneClickResult, OneClickTotalAnswer } from '../../../../lib/oneClickState';
import { Breadcrumbs } from '../../../../components/Breadcrumbs';
import { ProductGallery } from '../../../../components/ProductGallery';
import { GallerySwitcher } from '../../../../components/GallerySwitcher';
import { AttachmentsList } from '../../../../components/AttachmentsList';
import { ProductLinksSections } from '../../../../components/ProductLinksSections';
import { ProductTabs, type ProductTab } from '../../../../components/ProductTabs';
import { BundleConfigurator } from '../../../../components/BundleConfigurator';
import { GroupedSummary } from '../../../../components/GroupedSummary';
import { VirtualCta } from '../../../../components/VirtualCta';
import { VariantChoice } from '../../../../components/VariantChoice';
import { VariantOptions } from '../../../../components/VariantOptions';
import { VariantPicker } from '../../../../components/VariantPicker';
import { PriceTag } from '../../../../components/PriceTag';
import { PdpPriceToggle } from '../../../../components/pricing/PdpPriceToggle';
import { StockBadge } from '../../../../components/StockBadge';
import { NotifyWhenAvailableDialog } from '../../../../components/inventory/NotifyWhenAvailableDialog';
import { BackorderHint } from '../../../../components/inventory/BackorderHint';
import { OrderCurrencyNotice } from '../../../../components/OrderCurrencyNotice';
import { ProductBuyActions } from '../../../../components/ProductBuyActions';
import { AddToShoppingListButton } from '../../../../components/AddToShoppingListButton';
import { CompareToggle } from '../../../../components/CompareToggle';
import { QuoteRequestCta } from '../../../../components/pricing/QuoteRequestCta';

// Handed to client components (shopping-list heart, buy actions) that fetch
// from the browser, so it must be the public, build-time-baked
// `NEXT_PUBLIC_API_BASE_URL` — never the server-only `BACKEND_BASE_URL`
// (internal `http://backend:3001`) that triggers a Mixed Content block.
const PDP_API_BASE = publicApiBaseUrl();
import { ParametryTab } from '../../../../components/attributes/ParametryTab';
import { Hook } from '../../../../components/Hook';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { ProductJsonLd, ProductReviewsSection, ProductReviewsSummaryLink } from '../../../../components/reviews/ProductReviews';
import { startProductReviews } from '../../../../lib/reviews/product-reviews-read';
import { ViewItemTracker } from '../../../../components/analytics/EcommerceTrackers';
import { getStorefrontQuoteRequestSettings } from '../../../../lib/api/rfq';
import { getCategoryTree, getProductBySlug, resolveProductKey } from '../../../../lib/api/catalog';
import { getResolvedPrice, PRICING_UNAVAILABLE } from '../../../../lib/api/pricing';
import { getStorefrontProductStock } from '../../../../lib/api/inventory';
import { isKnownCompany, placeOrderLabelKey } from '../../../../lib/account/organization-area';
import { getMe, type MeResult } from '../../../../lib/api/account';
import { commerceAbilities, memberSession } from '../../../../lib/commerce-permissions';
import { moduleActionPresence, withModulePresence } from '../../../../lib/module-action-presence';
import { linkedPriceLabels } from '../../../../lib/linked-price';
import { addCartItem, addCartItems, approvalWithdrawn, type CartCookieJar } from '../../../../lib/api/cart';
import {
  getAnonCartCookie,
  getSessionCookie,
  setAnonCartCookie,
} from '../../../../lib/session';
import { cookies } from 'next/headers';
import {
  getOneClickEligibility,
  placeOneClickOrder,
} from '../../../../lib/api/quick-order';
import { PageLanguagePathsMarker } from '../../../../components/PageLanguagePathsMarker';
import { pageLanguagePaths } from '../../../../lib/i18n/page-languages';
import { getServerContext } from '../../../../lib/server-context';
import { alternateLanguages, productById, productIdForKey } from './resolution';
import { productTabPlan } from '../../../../lib/catalog/product-tabs';
import { holdsOptions, lowestPrice, optionParam, resolveSelection } from '../../../../lib/catalog/variant-selection';
import { ProductDescriptionPanel } from '../../../../components/catalog/ProductDescriptionPanel';
import { tForLocale } from '../../../../lib/i18n/messages';
import { cartActionFailure } from '../../../../lib/cart-action-failure';
import { CART_ERRORS } from '../../../../lib/commerce-errors';
import { errorFiguresQuery } from '../../../../lib/url-error-figures';
import { bundleSetLines, groupedSetLines, type SetMemberLine } from '../../../../lib/set-members';
import { withoutViewer } from '../../../../lib/api/client';
import { getPageDirectives } from '../../../../lib/api/seo-directives';
import { pageHeadMetadata } from '../../../../lib/seo/page-head';
import { productShareImage, productShareImages } from '../../../../lib/seo/share-image';
import { productStructuredData } from '../../../../lib/seo/product-json-ld';
import { categoryTrail } from '../../../../lib/catalog/category-tree';
import { publicApiBaseUrl } from '../../../../lib/env.mjs';
import { justPlacedOrderHref } from '../../../../lib/orders/just-placed';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { pageOrigin } from '../../../../lib/seo/page-origin';

interface PageProps {
  params: Promise<{ slug: string }>;
  /**
   * `variant` — a preselected variant SKU; `opt.<axis>` — a choice in progress (issue #377).
   * The page language is the path's
   * (feature 167, OR-4); 163's interim `?lang=` is no longer read.
   */
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * PDP — server-rendered, with backend-resolved meta + JSON-LD, gallery,
 * attribute table, and an action zone (request quote / add to cart). The
 * action buttons are server-rendered links today; a theme adds client-side
 * cart wiring by replacing them.
 */

export async function generateMetadata({
  params,
  searchParams,
}: PageProps): Promise<Metadata> {
  const slug = routeSegment((await params).slug);
  const search = searchParams ? await searchParams : {};
  const variantSku = typeof search.variant === 'string' ? search.variant : null;
  const { ctx, locale, modules, anonymousAccess } = await getServerContext();
  // Deliberately the anonymous answer, even for a signed-in buyer (issue
  // #265): this output is the crawler's and the social card's, it carries no
  // price to personalise, and asking it as the buyer would cost the shared
  // Data Cache entry every visitor to this page reuses.
  // Only a channel closed to anonymous visitors is asked as the buyer: it has no crawler, and the
  // buyer's tab must name the product.
  const reader = anonymousAccess === false ? ctx : withoutViewer(ctx);
  try {
    // Feature 163 — the key first (K1). A redirect key has no metadata of its
    // own: the page answers the permanent redirect, so nothing here is indexed.
    const resolution = await resolveProductKey(slug, reader);
    if (resolution.kind === 'redirect') return { robots: { index: false, follow: true } };
    // Spec 220 — the product's own robots directive and canonical override, read beside the
    // product (it never rejects; `null` leaves the head as it was).
    const [product, directives] = await Promise.all([
      getProductBySlug(resolution.productId, reader),
      getPageDirectives({ entityType: 'product', entityId: resolution.productId }, reader, modules),
    ]);
    // Issue #3041 — no language at an address a public URL redirect rule covers.
    const languages = await withoutRedirectedAlternates(alternateLanguages(product.paths));
    const pageHead = pageHeadMetadata(
      { canonical: product.paths.canonical, languages },
      { directives },
    );
    // Feature 002 (T052) — if `?variant=<sku>` is present and the
    // SKU is a known variant, surface the variant's identity in the
    // social card title so different variants get distinct previews
    // when shared. Foundation's ProductVariant entity does NOT have
    // its own assets, so the OG image keeps coming from the parent
    // Product (this is intentional — until variants get their own
    // primary asset, sharing variant URLs reuses the parent image).
    const selectedVariant =
      variantSku != null
        ? product.variants.find((v) => v.sku === variantSku) ?? null
        : null;
    const titleSuffix = selectedVariant ? ` — ${selectedVariant.sku}` : '';
    const shareImage = productShareImage(product);
    return {
      title: `${product.seo.metaTitle}${titleSuffix}`,
      description: product.seo.metaDescription,
      // Indexable (FR-010/FR-012), and the canonical is the product's own path
      // **without** `?variant=`: every variant URL is the same product page
      // with a different preselection, so one of them is the page a crawler
      // should hold and the rest point at it. Feature 163 (FR-074) — both the
      // canonical and the `hreflang` alternates are the backend's paths, built
      // for the effective key per language; alternates only where the product
      // is available to anonymous visitors. Spec 220 — `resolvePageHead` over them: the product's
      // `noindex` drops both, an active canonical override replaces the canonical and drops the
      // alternates, and an excluded language version leaves them (`page-head-resolution.md` §3b).
      // Issue #377 — a choice in progress is not a page: a crawler that followed it would find one per
      // combination of options.
      ...(holdsOptions(search)
        ? { robots: { index: false, follow: true } }
        : pageHead.robots !== undefined
          ? { robots: pageHead.robots }
          : {}),
      alternates: {
        canonical: pageHead.alternates.canonical,
        ...(pageHead.alternates.languages ? { languages: pageHead.alternates.languages } : {}),
      },
      // Issue #3213 — `og:url` is the page's own address, as on a CMS page and a filter landing page.
      // Issue #3209 — the image is one a link preview can fetch: the next product image when the
      // resolved one is not an http(s) address (an inline SVG placeholder), and none when no image is.
      openGraph: {
        title: `${product.seo.openGraph.title}${titleSuffix}`,
        description: product.seo.openGraph.description,
        url: product.paths.canonical,
        ...(shareImage !== null ? { images: [shareImage] } : {}),
      },
    };
  } catch {
    return { title: tForLocale(locale)('commerce.pdp.notFound'), robots: { index: false, follow: false } };
  }
}

export default async function ProductPage({
  params,
  searchParams,
}: PageProps): Promise<ReactNode> {
  const slug = routeSegment((await params).slug);
  const search = searchParams ? await searchParams : {};
  const selectedVariantSku = typeof search.variant === 'string' ? search.variant : null;
  const { ctx, locale, modules, currency, defaultCurrency, timeZone } = await getServerContext();
  const t = tForLocale(locale);

  // Feature 163 — which product the key names here, or the permanent redirect to
  // where it moved (FR-071, FR-072); then the product, read by id.
  const productId = await productIdForKey(slug, ctx);
  const product = await productById(productId, ctx);

  // Issue #377 — what the address chooses. A complete choice has one address, the variant's own.
  const selection = product.type === 'configurable' ? resolveSelection(product, search) : null;
  if (selection?.variant && holdsOptions(search) && selection.variant.sku !== selectedVariantSku) {
    await localeRedirect(`${product.paths.canonical}?variant=${encodeURIComponent(selection.variant.sku)}`);
  }
  const selectedVariant = selection
    ? selection.variant
    : (product.variants.find((variant) => variant.sku === selectedVariantSku) ?? null);
  const selectedVariantId = selectedVariant?.id ?? null;

  // Started here and never awaited: the page is sent without waiting for its reviews.
  const reviews = startProductReviews(product.id, search.reviewsPage, { ctx, modules });

  const primaryCategory = product.categories[0];
  // Issue #3213 — the breadcrumb names every category above the product's own, read off the cached
  // tree; a tree that cannot be read, or does not hold the category, leaves the category alone.
  const categoryCrumbs = primaryCategory
    ? await getCategoryTree(ctx)
        .then((tree) => categoryTrail(tree, primaryCategory.id))
        .catch(() => [])
        .then((trail) => (trail.length > 0 ? trail : [primaryCategory]))
    : [];
  const origin = await pageOrigin();
  const rfqSettings = await getStorefrontQuoteRequestSettings(ctx);
  const productStock = await getStorefrontProductStock(product.id, ctx);
  // Issue #377 — the chosen variant's own stock, where the variants do not share the product's.
  const variantStock = productStock?.variants?.find(({ variantId }) => variantId === selectedVariantId);
  const stock = productStock && variantStock ? { ...productStock, ...variantStock } : productStock;
  const member = await readMember();
  const customerEmail = member?.customerAccount.email ?? null;
  // `specs/170-organization-roles/` (FR-030, FR-040, FR-047, FR-057; research
  // R-12) — each action the member's role does not allow is hidden: on a
  // product page its absence explains itself. A signed-out visitor keeps
  // add-to-cart and the rest exactly as before (owner ruling PR-4).
  // Issue #672 (Principle XVII item 5) — and each action of a module that is
  // off is absent too, whatever the role allows: both gates must allow.
  const presence = moduleActionPresence(modules);
  const abilities = withModulePresence(commerceAbilities(memberSession(member)), presence);
  /**
   * D-287 P0 — **one** resolution prices this page. The product detail carries
   * the base / sale / display-mode split (`resolvedPrice`) from the resolution
   * that priced `price`; this page used to ask
   * `GET /storefront/products/:id/resolved-price` as well, so every view
   * resolved the product twice.
   *
   * `price_lists` not being present (issue #124) still quotes nothing: the
   * catalogue detail cannot price without it and refuses, so no figure reaches
   * this page from a module the platform is not serving. A viewer whose
   * display mode withholds prices (`none`, e.g. a guest on a channel that hides
   * prices until sign-in) is answered `price: null` and a `resolvedPrice` with
   * no amounts and `displayMode: 'none'`.
   */
  let resolved = product.resolvedPrice ?? null;
  let price = product.price;
  const vatRate = product.vatRate ?? null;
  const isQuoteOnly = resolved?.displayMode === 'none';
  // Feature 039 (US5) — one-click buy is offered only to a logged-in buyer who
  // is eligible (setting enabled for the channel + all four valid defaults).
  // One-click buying is `quick_order`'s: while it is off it is not asked (issue #672).
  const oneClickSession = modules.isPresent('quick_order') ? await getSessionCookie() : null;
  const oneClick = oneClickSession
    ? await getOneClickEligibility(oneClickSession, product.id, ctx, selectedVariantId).catch(() => null)
    : null;
  const oneClickEnabled = oneClick?.enabled === true;
  // Issue #359 — on for the channel and open to this member, but the defaults
  // are not all set (or one is no longer usable): say where to set them rather
  // than offering nothing. No other reason is the buyer's to fix.
  const oneClickNeedsDefaults =
    oneClick?.enabled === false &&
    (oneClick.reason === 'missing_defaults' || oneClick.reason === 'ineligible_default');
  // Feature 160 (FR-031) — a selected variant is priced as itself: the price
  // the cart will charge for it, resolved by the price books. One resolution,
  // and only when a variant is selected; the listing's "from" price stands
  // otherwise.
  let selectedVariantPrice: { amount: string; currency: string } | null = null;
  if (selectedVariantId) {
    const variantResolved = await getResolvedPrice(product.id, { variantId: selectedVariantId }, ctx);
    if (variantResolved && variantResolved !== PRICING_UNAVAILABLE) {
      resolved = {
        basePrice: variantResolved.basePrice,
        salePrice: variantResolved.salePrice,
        displayMode: variantResolved.displayMode,
        // Feature 161 (FR-026) — the variant's own "list price / your price".
        ...(variantResolved.listPrice ? { listPrice: variantResolved.listPrice } : {}),
      };
      const charged = variantResolved.salePrice ?? variantResolved.basePrice;
      selectedVariantPrice = charged;
      price = charged ? { amount: Number(charged.amount), currency: charged.currency } : null;
    }
  }
  // Issue #377 — until then the lowest price among the variants the choice leaves. The product's own
  // resolution stands where it is that price: it may carry the price before the sale.
  const lowest = selection && !selectedVariantId ? lowestPrice(selection.fitting) : null;
  if (lowest && resolved && Number(lowest.price.amount) !== price?.amount) {
    resolved = { basePrice: lowest.price, salePrice: null, displayMode: resolved.displayMode };
    price = { amount: Number(lowest.price.amount), currency: lowest.price.currency };
  }

  // Issue #3164 — a linked product or a set line shows the gross on a store that shows gross prices, at
  // its own rate. Where it shows the net on a store that shows gross prices too, it says so.
  const { netLabel, grossLabel } = linkedPriceLabels(resolved?.displayMode, {
    net: t('commerce.common.net'),
    gross: t('commerce.common.gross'),
  });

  // The "Add to compare" toggle rides in the ProductBuyActions second row when
  // that row renders; otherwise it's shown on its own below the action zone.
  // Issue #3558 — a configurable product is ordered, listed and quoted as one of its variants, so
  // until one is chosen the page asks for it; with no variant left there is nothing to sell.
  const notForSale = product.type === 'configurable' && product.variants.length === 0;
  const variantToChoose = product.type === 'configurable' && !notForSale && selectedVariantId === null;
  const buyShowCart = !!price && !stock?.showNotifyButton && abilities.editCart && !notForSale && !variantToChoose;
  const buyShowQuote = rfqSettings.showAddToQuoteOnPdp && abilities.requestQuote;
  // Sold out by the stock that hides add-to-cart: placement would only refuse it.
  const oneClickOffered = oneClickEnabled && !!price && !stock?.showNotifyButton;
  const buyRowOffered = (!!price && abilities.editCart) || buyShowQuote;
  const buyActionsRendered =
    (product.type === 'simple' || product.type === 'configurable') &&
    !isQuoteOnly &&
    !notForSale &&
    !variantToChoose &&
    buyRowOffered &&
    (buyShowCart || buyShowQuote);

  // Issue #3348 — the page offers a way into the cart, so it says which currency the order is in.
  const cartOffered =
    product.type === 'simple' || product.type === 'configurable' ? !isQuoteOnly && buyShowCart : abilities.editCart;

  // Industria PDP detail tabs (below the gallery). "Opis" (description) is the
  // lead tab; "Parametry" and "Załączniki" are added only when they have
  // content — mirroring the reference `.tabs`/`.tabpanel` section. Which tabs,
  // and what each holds, is `productTabPlan`'s to decide (feature 172).
  // Feature 172 — a content attribute counts toward "Opis" only when it would
  // draw something here: blocks of switched-off modules draw nothing, and with
  // the CMS off no content is drawn at all (FR-051). The backend omits it too
  // (research R-13); this check closes the window in which a cached product
  // read still carries content after the CMS was switched off.
  const tabPlan = productTabPlan(product, {
    pageBuilderPresent: modules.isPresent('cms'),
    absentModuleIds: modules.absentIds,
  });
  const productTabs: ProductTab[] = [];
  if (tabPlan.description) {
    productTabs.push({
      id: 'description',
      label: t('product.tabs.description'),
      // The plain description, then each content attribute (feature 172, FR-030).
      panel: <ProductDescriptionPanel text={tabPlan.description.text} content={tabPlan.description.content} />,
    });
  }
  if (tabPlan.parameters) {
    productTabs.push({
      id: 'parameters',
      label: t('product.tabs.parameters'),
      // Feature 012 / US6 — "Parametry produktu": only attributes the operator
      // flagged isVisibleOnProductPage AND that have a value on this product.
      // Feature 172 (US4, FR-038) removed the raw table that used to sit above
      // it and listed every stored value, hidden ones included, by key.
      panel: <ParametryTab attributes={tabPlan.parameters} locale={locale} />,
    });
  }
  if (tabPlan.attachments !== null && product.attachments) {
    productTabs.push({
      id: 'attachments',
      label: t('product.tabs.attachments'),
      count: tabPlan.attachments,
      panel: <AttachmentsList attachments={product.attachments} locale={locale} />,
    });
  }

  const stockBadge =
    variantToChoose && productStock?.variants?.some(({ isOutOfStock }) => !isOutOfStock) ? (
      <span className="text-[12px] text-muted">{t('product.variants.stockDepends')}</span>
    ) : (
      <StockBadge product={product} stock={stock} locale={locale} quoteRequests={presence.quoteRequests} />
    );

  // Feature 167 — `<html lang>` is the path language, which is this page's, so
  // T155 (B3)'s own `lang` mark on this element is gone.
  return (
    <div className="mx-auto max-w-[1360px] px-[24px] pt-[18px] pb-[64px] max-md:pb-[96px]">
      <PageLanguagePathsMarker paths={await pageLanguagePaths()} />
      {/* Feature 049 — GA4 view_item (no-op unless Enhanced Ecommerce is on). */}
      <ViewItemTracker
        item={{
          sku: product.sku,
          name: product.name,
          price: price?.amount ?? 0,
          quantity: 1,
          ...(price?.currency ? { currency: price.currency } : {}),
        }}
      />
      <Breadcrumbs locale={locale} origin={origin.toString()}
        crumbs={[
          { href: '/', label: t('nav.home') },
          { href: '/catalog', label: t('catalog.heading') },
          // Feature 214 — each category's address at this channel and language.
          ...categoryCrumbs.map((category) => ({ href: categoryLogicalPath(category.urlKey), label: category.name })),
          // Feature 163 — the page's own URL as the backend built it (`productPath()`).
          { href: product.paths.canonical, label: product.name },
        ]}
      />
      <Hook code="product.top" />

      <article className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-[24px] max-[720px]:grid-cols-1">
        {product.gallery && product.gallery.length > 0 ? (
          <GallerySwitcher gallery={product.gallery} alt={product.name} locale={locale} />
        ) : (
          <ProductGallery
            assets={product.assets}
            alt={product.name}
            locale={locale}
            placeholderUrl={product.primaryAssetUrl}
          />
        )}
        <div>
          {/* Industria PDP identity header: category eyebrow, title, and a
              monospace id-strip — mirrors `.pdp__brand` / `.pdp__title` /
              `.pdp__id-strip` from the design. */}
          {primaryCategory ? (
            <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-subtle">
              {primaryCategory.name}
            </div>
          ) : null}
          <h1 className="mt-[4px] mb-[12px] text-[26px] font-semibold leading-[1.25] tracking-[-0.015em] text-fg">
            {product.name}
          </h1>
          <div className="mb-[16px] flex flex-wrap items-center gap-x-[18px] gap-y-[6px] border-y border-line py-[10px] font-mono text-[12px] text-muted">
            <span className="inline-flex gap-[6px]">
              {t('commerce.pdp.sku')} <strong className="font-medium text-fg">{selectedVariant?.sku ?? product.sku}</strong>
            </span>
            <ProductReviewsSummaryLink reviews={reviews} locale={locale} />
          </div>
          {/* Give the price extra breathing room (above + below) so it draws the
              eye on the PDP. In both-mode the net/gross switch pins to the price
              block's top-right and the stock badge drops below; otherwise the
              badge sits directly beside the price. */}
          {/* Issue #852 — every gross here is derived at the product's own rate
              for this buyer (`vatRate`; a variant shares its product's tax
              class). Without one the toggle has nothing to switch to, so the
              plain price shows the net, labelled net. */}
          {lowest?.varies && !isQuoteOnly ? (
            <p className="mt-7 -mb-6 text-[12px] text-muted">{t('product.priceFromVariants')}</p>
          ) : null}
          {resolved && resolved.displayMode === 'both' && vatRate !== null ? (
            <div className="my-7">
              <PdpPriceToggle
                basePrice={resolved.basePrice}
                salePrice={resolved.salePrice}
                listPrice={resolved.listPrice ?? null}
                listPriceLabel={t('product.listPrice')}
                yourPriceLabel={t('product.yourPrice')}
                locale={locale}
                vatRate={vatRate}
              />
              <div className="mt-3">
                {stockBadge}
              </div>
            </div>
          ) : (
            <div className="my-7 flex flex-wrap items-center gap-3">
              <PriceTag
                price={price}
                resolved={resolved}
                vatRate={vatRate}
                locale={locale}
                variant="pdp"
                quoteRequests={presence.quoteRequests}
              />
              {stockBadge}
            </div>
          )}

          {stock?.backorderEnabled && stock.isOutOfStock ? (
            <BackorderHint label={t('product.backorder.hint')} />
          ) : null}

          {cartOffered ? (
            <OrderCurrencyNotice
              place="product"
              chosen={currency}
              channelDefault={defaultCurrency}
              locale={locale}
              className="mt-4"
            />
          ) : null}

          {product.type === 'configurable' && !notForSale && selection === null ? (
            <VariantPicker
              productSlug={product.slug}
              locale={locale}
              displayMode={resolved?.displayMode}
              vatRate={vatRate}
              variants={product.variants.map((v) => ({
                ...v,
                price: v.id === selectedVariantId ? selectedVariantPrice : null,
              }))}
              axes={product.variantAxes}
              selectedSku={selectedVariantSku}
              labels={{
                heading: t('product.variants.heading'),
                sku: t('product.variants.sku'),
                selectThisVariant: t('product.variants.selectThisVariant'),
              }}
            />
          ) : null}

          <VariantChoice
            productPath={product.paths.canonical}
            options={selection ? <VariantOptions selection={selection} stock={productStock} locale={locale} /> : null}
            chosen={Object.fromEntries((selection?.axes ?? []).map((axis) => [optionParam(axis.key), axis.chosen?.value ?? '']))}
            variants={
              selection
                ? product.variants.flatMap(({ sku, offered, values }) =>
                    offered && values ? [{ sku, fields: Object.fromEntries(Object.entries(values).map(([key, value]) => [optionParam(key), value])) }] : [],
                  )
                : []
            }
            submitLabel={t('product.variants.show')}
          >
          <div className="mt-4 flex flex-col items-stretch gap-3">
            {/* Feature 002 US5 — type switch for the action zone:
              * - simple/configurable keep the legacy Add-to-cart + RFQ
              * - grouped → GroupedSummary
              * - bundle → BundleConfigurator
              * - virtual → VirtualCta
              */}
            {notForSale ? (
              <p className="m-0 text-[14px] text-fg-soft">{t('product.variants.noneForSale')}</p>
            ) : variantToChoose ? (
              abilities.editCart || abilities.requestQuote ? (
                <p className="m-0 text-[14px] text-fg-soft">{t('product.variants.chooseFirst')}</p>
              ) : null
            ) : product.type === 'simple' || product.type === 'configurable' ? (
              isQuoteOnly ? (
                abilities.requestQuote ? (
                  <QuoteRequestCta
                    productId={product.id}
                    {...(selectedVariant ? { variantId: selectedVariant.id, variantSku: selectedVariant.sku } : {})}
                    productSlug={product.slug}
                    productName={product.name}
                    unitPrice={price ?? null}
                    variant="pdp"
                    minOrderQuantity={product.minOrderQuantity ?? null}
                    locale={locale}
                  />
                ) : null
              ) : (
                <>
                  {stock?.showNotifyButton ? (
                    <NotifyWhenAvailableDialog
                      key={variantStock?.variantId ?? product.id}
                      productId={product.id}
                      variantId={variantStock?.variantId ?? null}
                      defaultEmail={customerEmail}
                      salesChannelCode={ctx.salesChannelCode}
                      labels={{
                        cta: t('product.notify.cta'),
                        dialogTitle: t('product.notify.dialogTitle'),
                        emailLabel: t('product.notify.emailLabel'),
                        submit: t('product.notify.submit'),
                        submitting: t('product.notify.submitting'),
                        success: t('product.notify.success'),
                        errorGeneric: t('product.notify.errorGeneric'),
                        cancel: t('product.notify.cancel'),
                        close: t('product.notify.close'),
                      }}
                    />
                  ) : null}
                  {buyRowOffered || oneClickOffered ? (
                    <ProductBuyActions
                      productId={product.id}
                      productSlug={product.slug}
                      productName={product.name}
                      unitPrice={price ?? null}
                      {...(selectedVariantId ? { variantId: selectedVariantId } : {})}
                      {...(selectedVariant ? { variantSku: selectedVariant.sku } : {})}
                      showCart={buyShowCart}
                      showQuote={buyShowQuote}
                      packagingUnits={product.packagingUnits}
                      singlePieceLabel={t('product.packaging.singlePiece')}
                      piecesLabel={t('product.packaging.pieces')}
                      minOrderQuantity={product.minOrderQuantity ?? null}
                      locale={locale}
                      addToCartAction={addToCartAction}
                      addToCartLabel={t('product.addToCart')}
                      // FR-051 — only when eligibility answers enabled: the backend judges the
                      // member's `quick_order.one_click` and `carts.order_without_approval` first.
                      {...(oneClickOffered
                        ? {
                            oneClickAction,
                            oneClickTotalAction,
                            // Issue #3892 — a private customer does not order before seeing the total.
                            oneClickNeedsTotal: !isKnownCompany(member?.organization),
                            oneClickLabel: t(placeOrderLabelKey(member?.organization, 'commerce.pdp.oneClick')),
                            oneClickNote: isKnownCompany(member?.organization) ? undefined : t('commerce.pdp.oneClickNote'),
                          }
                        : {})}
                      // Secondary actions row, next to compare + quote.
                      leadingAction={
                        abilities.editShoppingLists ? (
                          <AddToShoppingListButton
                            locale={locale}
                            apiBase={PDP_API_BASE}
                            productId={product.id}
                            {...(selectedVariantId ? { variantId: selectedVariantId } : {})}
                            label={t('card.list.add')}
                            removeLabel={t('card.list.remove')}
                            showLabel
                            className="btn btn--outline h-[40px] w-full justify-center md:w-auto"
                          />
                        ) : null
                      }
                      // Secondary actions row, alongside the shopping-list + quote.
                      compareAction={
                        presence.comparisons ? (
                          <CompareToggle
                            productId={product.id}
                            variant="inline"
                            salesChannelCode={ctx.salesChannelCode}
                            locale={locale}
                          />
                        ) : null
                      }
                    />
                  ) : abilities.editShoppingLists ? (
                    // No buy-actions row (no price and RFQ-on-PDP off, or neither
                    // offered to this member): still offer the shopping-list heart.
                    <AddToShoppingListButton
                      locale={locale}
                      apiBase={PDP_API_BASE}
                      productId={product.id}
                      {...(selectedVariantId ? { variantId: selectedVariantId } : {})}
                      label={t('card.list.add')}
                      removeLabel={t('card.list.remove')}
                    />
                  ) : null}
                  {oneClickNeedsDefaults && price && !stock?.showNotifyButton ? (
                    <p className="muted">
                      {t('commerce.pdp.oneClickSetup')}{' '}
                      <LocalizedLink href="/preferences">{t('commerce.pdp.oneClickSetupLink')}</LocalizedLink>
                    </p>
                  ) : null}
                </>
              )
            ) : null}
            {product.type === 'virtual' && product.virtual && abilities.editCart ? (
              <VirtualCta
                productId={product.id}
                virtual={product.virtual}
                labels={{
                  buyAndDownload: t('product.virtual.buyAndDownload'),
                  digitalDelivery: t('product.virtual.digitalDelivery'),
                }}
                addToCartAction={addToCartAction}
                locale={locale}
              />
            ) : null}
          </div>
          </VariantChoice>
          {!buyActionsRendered && presence.comparisons ? (
            <div className="mt-3">
              <CompareToggle
                productId={product.id}
                variant="inline"
                salesChannelCode={ctx.salesChannelCode}
                locale={locale}
              />
            </div>
          ) : null}
          <Hook code="product.buttons.after" />

          {product.type === 'grouped' && product.groupedItems && abilities.editCart ? (
            <GroupedSummary
              items={product.groupedItems}
              addToCartLabel={t('product.grouped.addBundleToCart')}
              addToCartAction={addGroupedToCartAction}
              locale={locale}
              netLabel={netLabel}
              grossLabel={grossLabel}
            />
          ) : null}

          {product.type === 'bundle' && product.bundleSlots && abilities.editCart ? (
            <BundleConfigurator
              productSlug={product.slug}
              slots={product.bundleSlots}
              labels={{
                addToCart: t('product.bundle.addToCart'),
                requiredSlot: t('product.bundle.requiredSlot'),
              }}
              locale={locale}
              addToCartAction={addBundleToCartAction}
            />
          ) : null}

        </div>
      </article>

      {productTabs.length > 0 ? <ProductTabs tabs={productTabs} /> : null}

      <ProductReviewsSection reviews={reviews} productPath={product.paths.canonical} variant={selectedVariantSku} locale={locale} timeZone={timeZone} />

      {product.links ? (
        <ProductLinksSections
          related={product.links.related}
          upSell={product.links.upSell}
          labels={{
            related: t('product.links.related'),
            upSell: t('product.links.upSell'),
            seeAll: t('product.links.seeAll'),
          }}
          locale={locale}
          netLabel={netLabel}
          grossLabel={grossLabel}
        />
      ) : null}
      <Hook code="product.bottom" />

      {/* Issue #3213 — no empty value, and the page's own address and fetchable images (#3209); the stock shown above (#3572). */}
      <ProductJsonLd
        product={productStructuredData(product.structuredDataJsonLd, {
          url: new URL(product.paths.canonical, origin).toString(),
          images: productShareImages(product).map((image) => new URL(image, origin).toString()),
          stock,
        })}
        reviews={reviews}
      />
    </div>
  );
}

/**
 * The signed-in buyer's `/api/v1/me`, or `null` for a visitor or a session it
 * does not answer for — read once for the notify dialog's e-mail and the
 * member's role (170, FR-057).
 */
async function readMember(): Promise<MeResult | null> {
  const cookieStore = await cookies();
  const session = cookieStore.get('b2b_session')?.value;
  if (!session) return null;
  try {
    return await getMe(session);
  } catch {
    return null;
  }
}

async function readCartJar(): Promise<CartCookieJar> {
  const session = await getSessionCookie();
  const anon = await getAnonCartCookie();
  return {
    ...(session ? { session } : {}),
    ...(anon ? { anon } : {}),
  };
}

/**
 * The request's locale, for an action's failure message (issue #249). It is
 * read while handling a failure — possibly the backend being unreachable, which
 * `getServerContext` reads too — so it never throws: an unreadable locale
 * falls back to the catalogue's default rather than replacing the shopper's
 * error with an error page.
 */
async function failureLocale(): Promise<string | undefined> {
  try {
    return (await getServerContext()).locale;
  } catch {
    return undefined;
  }
}

/**
 * Add-to-cart server action for the PDP. POSTs to the carts module,
 * persists the `b2b_cart_anon` cookie the backend mints on the first
 * call (without it the redirect lands on `/cart` with no jar and the
 * full GET returns an empty cart), then redirects to `/cart`.
 */
/**
 * One-click buy server action (feature 039 / US5). Places the order from the
 * buyer's defaults and routes by the payment `nextAction`: a gateway redirect
 * goes to the payment URL; otherwise (bank transfer / no payment step) we land
 * on the order/success page.
 *
 * Issue #2626 — a refusal returns an error state for `useActionState` so the
 * buyer stays on the PDP (same pattern as {@link addToCartAction}); success
 * still redirects. Guests still go to `/login`.
 */
async function oneClickAction(
  _prevState: OneClickResult,
  formData: FormData,
): Promise<OneClickResult> {
  'use server';
  const session = await getSessionCookie();
  if (!session) {
    await localeRedirect('/login');
    return _prevState;
  }
  const productId = ((formData.get('productId') as string) ?? '').trim();
  const variantId = ((formData.get('variantId') as string) ?? '').trim();
  if (!productId) {
    return {
      status: 'error',
      message: cartActionFailure(null, await failureLocale(), 'product.oneClickFailed'),
    };
  }

  // Issue #3810 — the quantity the page showed. Without one nothing is ordered: an order binds, so
  // no quantity is made up here.
  const quantity = Number(formData.get('quantity') ?? '');
  const packagingUnitId = ((formData.get('packagingUnitId') as string) ?? '').trim();
  if (!Number.isInteger(quantity) || quantity < 1) {
    return {
      status: 'error',
      message: cartActionFailure(null, await failureLocale(), 'product.oneClickFailed'),
    };
  }

  const shownTotal = ((formData.get('expectedTotal') as string) ?? '').trim();
  const shownCurrency = ((formData.get('expectedTotalCurrency') as string) ?? '').trim();

  let result;
  try {
    const { ctx } = await getServerContext();
    result = await placeOneClickOrder(
      session,
      {
        productId,
        ...(variantId ? { variantId } : {}),
        ...(packagingUnitId ? { packagingUnitId } : {}),
        quantity,
        ...(shownTotal && shownCurrency ? { expectedTotal: { amount: shownTotal, currency: shownCurrency } } : {}),
      },
      ctx,
    );
  } catch (err) {
    return {
      status: 'error',
      message: cartActionFailure(err, await failureLocale(), 'product.oneClickFailed'),
    };
  }
  if (result!.nextAction?.kind === 'redirect_to_gateway' && result!.nextAction.url) {
    await localeRedirect(result!.nextAction.url);
    return _prevState;
  }
  // Issue #3286 — the order page thanks only for an order placed a moment ago.
  await localeRedirect(justPlacedOrderHref(result!.order.id));
  return _prevState;
}

/** Issue #3892 — what the one-click order of `purchase` would cost now; nothing is ordered or written. */
async function oneClickTotalAction(purchase: OneClickPurchase): Promise<OneClickTotalAnswer> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return { total: null, refusal: null };
  try {
    const { ctx } = await getServerContext();
    const { total, totalRefusal } = await getOneClickEligibility(
      session, purchase.productId, ctx, purchase.variantId,
      { quantity: purchase.quantity, packagingUnitId: purchase.packagingUnitId },
    );
    return total ? { total } : { total: null, refusal: totalRefusal ?? null };
  } catch {
    return { total: null, refusal: null };
  }
}

async function addGroupedToCartAction(formData: FormData): Promise<void> {
  'use server';
  // A grouped product is a fixed set, so we add one cart line per child rather
  // than the (price-less) container product itself.
  const lines = groupedSetLines(formData);
  if (lines === null) return await localeRedirect('/cart?error=PRODUCT_VARIANT_REQUIRED');
  return await addSetToCart(lines);
}

async function addBundleToCartAction(formData: FormData): Promise<void> {
  'use server';
  // The cart API has no native bundle line, so — like grouped products — we add
  // one cart line per selected slot option.
  return await addSetToCart(bundleSetLines(formData));
}

async function addSetToCart(lines: SetMemberLine[]): Promise<void> {
  if (lines.length === 0) return await localeRedirect('/cart?error=MISSING_PRODUCT');
  // `ctx` carries the storefront's language and channel, so a refusal reads in the page's language.
  const { ctx } = await getServerContext();
  try {
    // One request, refused as a whole: a member that cannot be ordered leaves no half of the set behind.
    const result = await addCartItems(await readCartJar(), lines, ctx);
    if (result.newAnonCookie) await setAnonCartCookie(result.newAnonCookie);
  } catch (err) {
    return await localeRedirect(`/cart?error=${CART_ERRORS.failureCode(err, 'ADD_TO_CART_FAILED')}${errorFiguresQuery(err)}`);
  }
  return await localeRedirect('/cart');
}

// PDP add-to-cart. Returns a result state (consumed by `useActionState` in the
// buy-actions client components) instead of redirecting to `/cart`, so the buyer
// stays on the product page and sees a "product added" confirmation popup.
async function addToCartAction(
  prevState: AddToCartResult,
  formData: FormData,
): Promise<AddToCartResult> {
  'use server';
  const productId = ((formData.get('productId') as string) ?? '').trim();
  const variantId = ((formData.get('variantId') as string) ?? '').trim();
  const packagingUnitId = ((formData.get('packagingUnitId') as string) ?? '').trim();
  const quantity = Number(formData.get('quantity') ?? '1');
  if (!productId) {
    return {
      status: 'error',
      message: cartActionFailure(null, await failureLocale(), 'product.addToCartFailed'),
    };
  }
  const qty = Number.isFinite(quantity) && quantity >= 1 ? Math.floor(quantity) : 1;
  let withdrawn: boolean;
  try {
    // `ctx` carries the storefront's language: the minimum refusal (FR-008) is worded in it.
    const { ctx } = await getServerContext();
    const result = await addCartItem(
      await readCartJar(),
      {
        productId,
        ...(variantId ? { variantId } : {}),
        ...(packagingUnitId ? { packagingUnitId } : {}),
        quantity: qty,
      },
      ctx,
    );
    if (result.newAnonCookie) await setAnonCartCookie(result.newAnonCookie);
    withdrawn = approvalWithdrawn(result.cart);
  } catch (err) {
    return {
      status: 'error',
      message: cartActionFailure(err, await failureLocale(), 'product.addToCartFailed'),
    };
  }
  return { status: 'success', token: nextAddToCartToken(prevState), approvalWithdrawn: withdrawn };
}
