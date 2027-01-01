import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  hiddenProductIds,
  isNarrowed,
  productStanding,
  variantStanding,
  withNoFixedPrice,
  SYSTEM_PRODUCT_SCOPE,
  type AdminProductReadScope,
  type CatalogAdminProductVisibility,
  type HiddenProducts,
} from './services/admin-product-visibility.js';

/**
 * Spec 202 (FR-030, FR-035, FR-088, R-7; threat model TM-1, TM-5) — **a hidden product answers
 * exactly as a product that does not exist**, on every catalog admin route that names one by id.
 *
 * ## Placement is the oracle question
 *
 * The platform moves a route's own `preHandler` chain to `preValidation`
 * (`guards-before-validation.ts`), and appends the API pre-interceptor dispatcher to the end of
 * the route-level `preHandler` chain (`interceptors/dispatch.ts`). This guard is a
 * **plugin-scope** `addHook('preHandler')` on the catalog's own route context, so it runs after
 * schema validation (a malformed body answers `400` for a hidden and a missing id alike) and
 * before the dispatcher (no other module's interceptor ever sees a hidden id).
 *
 * ## Default-closed: the guard answers a missing product too
 *
 * A handler may refuse a request before it looks the product up (a query or body it checks
 * itself: `?extensions=`, a price field, a content attribute value, an unclaimed `extensions`
 * key), which would answer a missing id with that refusal while the guard answers a hidden one
 * `404`. So for a restricted caller the guard answers **every** product it does not let through —
 * hidden, missing, or deleted where the handler reads only live rows — with the route's own
 * not-found, and the handler's refusals are only ever reached for a product the caller sees. One
 * primary-key lookup, for restricted callers only.
 *
 * ## Every by-id route is declared
 *
 * {@link BY_ID_ROUTES} names each route that takes a product id; a route missing from it refuses to
 * mount, and so does a route under `/products/:<param>` whose parameter is not one of
 * {@link PRODUCT_ID_PARAMS}. A route the guard answers declares which rows its handler reads — `'live'` (a deleted
 * product is a missing one) or `'any'` (it reads a deleted row) — and its not-found where that is
 * not `404 PRODUCT_NOT_FOUND` "Product not found." (sub-resources looked up under the product
 * answer with the sub-resource's not-found). A product the rules hide is hidden whether deleted or
 * not; a deleted product the caller sees reaches an `'any'` handler as before. The route-inventory
 * contract test (`test/contract/catalog/visibility-route-inventory.test.ts`) holds every route's
 * hidden and soft-deleted-hidden answers equal to its missing-id answer, and that answer equal to
 * the one the handler gives the platform administrator.
 *
 * A route that answers a missing product with something other than its not-found **before**
 * looking it up (a body it parses itself) is `'in-handler'`: the guard abstains and the handler
 * asks {@link CatalogRequestVisibility.refuseHiddenProduct} at its own lookup.
 *
 * An id in any form other than hyphenated 8-4-4-4-12 (the database also reads several) is answered
 * as missing to a restricted caller, here and by `refuseHiddenProduct`; a hyphenated id in either
 * case is looked up as the database reads it.
 *
 * Hidden-versus-absent is logged at debug only; nothing in the answer tells them apart.
 */

/** A catalog admin route whose first segment after `/products/` is a path parameter. */
const PRODUCT_PARAM = /^\/api\/v1\/admin\/catalog\/products\/:([A-Za-z_]\w*)(?:\/|$)/;

/**
 * The names a by-id route may give its product parameter — part of the convention: a route under
 * `/products/:<other>` refuses to mount rather than go unguarded.
 */
export const PRODUCT_ID_PARAMS: readonly string[] = ['id', 'productId'];

/**
 * The product parameter's name of a by-id catalog admin route (its first segment after
 * `/products/` is a parameter), or `null` for any other route. Shared with the route-inventory
 * contract test, so the guard and the inventory cannot disagree on what is by-id.
 */
export function productParamOf(url: string): string | null {
  return PRODUCT_PARAM.exec(url)?.[1] ?? null;
}

type HiddenAnswer = (params: Readonly<Record<string, string>>) => HttpError | { readonly body: unknown };

const productNotFound: HiddenAnswer = () => new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
const variantNotFound: HiddenAnswer = (p) =>
  new HttpError(404, ERROR_CODES.NOT_FOUND, `Variant ${p['variantId']} not found under Product ${p['productId']}.`);
const packagingUnitNotFound: HiddenAnswer = (p) =>
  new HttpError(404, ERROR_CODES.PACKAGING_UNIT_NOT_FOUND, `Packaging unit ${p['unitId']} not found under Product ${p['productId']}.`);
const attachmentNotFound: HiddenAnswer = () => new HttpError(404, ERROR_CODES.ATTACHMENT_NOT_FOUND, 'Attachment not found.');
const galleryItemNotFound: HiddenAnswer = () => new HttpError(404, ERROR_CODES.GALLERY_ITEM_NOT_FOUND, 'Gallery item not found.');

/** A route the guard answers. */
interface GuardedRoute {
  /** The product rows its handler reads: `'live'` answers a deleted one as missing, `'any'` does not. */
  readonly deleted: 'live' | 'any';
  /** Its answer for a missing product; `404 PRODUCT_NOT_FOUND` "Product not found." when absent. */
  readonly missing?: HiddenAnswer;
  /** A variant route: its answer for a missing or hidden variant of a product the caller sees. */
  readonly variant?: HiddenAnswer;
}

const LIVE: GuardedRoute = { deleted: 'live' };
const ANY: GuardedRoute = { deleted: 'any' };

const P = '/api/v1/admin/catalog/products';

/** Every catalog admin route that names a product by id — see the module comment. */
export const BY_ID_ROUTES: Readonly<Record<string, GuardedRoute | 'in-handler'>> = {
  // The product itself. The update reads any row but refuses a deleted one at its version bump
  // (`bumpScopeVersion`), so it is live; the duplicate and the attribute-set preview read any row.
  [`GET ${P}/:id`]: LIVE,
  [`PATCH ${P}/:id`]: LIVE,
  [`DELETE ${P}/:id`]: LIVE,
  [`POST ${P}/:id/duplicate`]: ANY,
  [`POST ${P}/:id/archive`]: LIVE,
  [`POST ${P}/:id/restore`]: LIVE,
  [`POST ${P}/:id/attribute-set-preview`]: ANY,
  [`GET ${P}/:id/content`]: LIVE,
  [`GET ${P}/:id/content/:attributeKey`]: LIVE,
  [`GET ${P}/:id/scopes`]: LIVE,
  [`GET ${P}/:id/scope-overview`]: LIVE,
  [`GET ${P}/:id/editor-preference`]: LIVE,
  [`GET ${P}/:id/url-keys`]: LIVE,
  // Sub-resources looked up under the product, which read it without the deleted filter (or not
  // at all): a missing product is a missing sub-resource.
  [`DELETE ${P}/:id/url-redirects/:redirectId`]: {
    deleted: 'any',
    missing: (p) => new HttpError(404, ERROR_CODES.URL_REDIRECT_NOT_FOUND, 'Redirect not found.', { redirectId: p['redirectId'] }),
  },
  [`GET ${P}/:productId/gallery`]: ANY,
  [`POST ${P}/:productId/gallery`]: ANY,
  [`PUT ${P}/:productId/gallery/order`]: ANY,
  [`PUT ${P}/:productId/gallery/:itemId/variants`]: ANY,
  [`PATCH ${P}/:productId/gallery/:itemId`]: { deleted: 'any', missing: galleryItemNotFound },
  [`DELETE ${P}/:productId/gallery/:itemId`]: { deleted: 'any', missing: galleryItemNotFound },
  [`GET ${P}/:productId/attachments`]: ANY,
  [`POST ${P}/:productId/attachments`]: ANY,
  [`PATCH ${P}/:productId/attachments/:attachmentId`]: { deleted: 'any', missing: attachmentNotFound },
  [`DELETE ${P}/:productId/attachments/:attachmentId`]: { deleted: 'any', missing: attachmentNotFound },
  [`GET ${P}/:productId/packaging-units`]: ANY,
  [`POST ${P}/:productId/packaging-units`]: ANY,
  [`PATCH ${P}/:productId/packaging-units/reorder`]: ANY,
  [`PATCH ${P}/:productId/packaging-units/:unitId`]: { deleted: 'any', missing: packagingUnitNotFound },
  [`DELETE ${P}/:productId/packaging-units/:unitId`]: { deleted: 'any', missing: packagingUnitNotFound },
  // Variants: the list and the create read a live parent; an update or delete reads the variant
  // row under it, and answers a hidden or missing variant of a visible parent (RQ-3 A, TM-6) too.
  [`GET ${P}/:productId/variants`]: LIVE,
  [`POST ${P}/:productId/variants`]: LIVE,
  [`PATCH ${P}/:productId/variants/:variantId`]: { deleted: 'any', missing: variantNotFound, variant: variantNotFound },
  [`DELETE ${P}/:productId/variants/:variantId`]: { deleted: 'any', missing: variantNotFound, variant: variantNotFound },
  // Links, grouped items and bundle slots: the parent is read live (`assertGroupedParent`,
  // `assertBundleParent`, the link create); a link delete reads the link row only.
  [`POST ${P}/:id/links`]: LIVE,
  [`DELETE ${P}/:id/links/:linkId`]: {
    deleted: 'any',
    missing: () => new HttpError(404, ERROR_CODES.PRODUCT_LINK_NOT_FOUND, 'Product link not found.'),
  },
  [`GET ${P}/:id/grouped-items`]: LIVE,
  [`POST ${P}/:id/grouped-items`]: LIVE,
  [`PATCH ${P}/:id/grouped-items/:itemId`]: LIVE,
  [`DELETE ${P}/:id/grouped-items/:itemId`]: LIVE,
  [`GET ${P}/:id/bundle-slots`]: LIVE,
  [`POST ${P}/:id/bundle-slots`]: LIVE,
  [`PATCH ${P}/:id/bundle-slots/:slotId`]: LIVE,
  [`DELETE ${P}/:id/bundle-slots/:slotId`]: LIVE,
  [`POST ${P}/:id/bundle-slots/:slotId/options`]: LIVE,
  [`DELETE ${P}/:id/bundle-slots/:slotId/options/:optionId`]: LIVE,
  // Parses its own query (`kind`) and answers a missing product with an empty list.
  [`GET ${P}/:id/links`]: 'in-handler',
  // Parse their own query or body (a malformed one answers 400 before the product is read).
  [`PUT ${P}/:id/content/:attributeKey`]: 'in-handler',
  [`GET ${P}/:id/scoped-values`]: 'in-handler',
  [`PUT ${P}/:id/scoped-values`]: 'in-handler',
  [`POST ${P}/:id/scoped-values/copy`]: 'in-handler',
  [`PATCH ${P}/:id/scopes`]: 'in-handler',
  [`PUT ${P}/:id/editor-preference`]: 'in-handler',
  [`PUT ${P}/:id/url-keys`]: 'in-handler',
  // Parses its `kind`, then refuses the first link id the product does not hold — every one, for a
  // missing product.
  [`PUT ${P}/:id/links/:kind/order`]: 'in-handler',
};

/** What a request's handlers ask about visibility; the scope is resolved once per request. */
export interface CatalogRequestVisibility {
  /** The caller's scope — once per request, never across requests (FR-060). */
  scopeOf(request: FastifyRequest): Promise<AdminProductReadScope>;
  /**
   * For an `'in-handler'` route, asked at its own lookup: whether the product exists (deleted or
   * not) and is hidden from the caller. The handler then answers exactly as it answers a missing
   * product.
   */
  isProductHidden(request: FastifyRequest, productId: string): Promise<boolean>;
  /** Spec 202 (FR-080, FR-082) — which named products are hidden from this request's caller. */
  hiddenFor(request: FastifyRequest): HiddenProducts;
  /** {@link isProductHidden}, answered with `404 PRODUCT_NOT_FOUND` "Product not found." */
  refuseHiddenProduct(request: FastifyRequest, productId: string): Promise<void>;
  /**
   * Spec 202 T085a (FR-043) — the admin product rows with the "no fixed price" marker for this
   * request's caller (`withNoFixedPrice`): one read per page, the rows as they are for a caller
   * that narrows nothing.
   */
  withNoFixedPrice<T extends { readonly id: string }>(
    request: FastifyRequest,
    rows: readonly T[],
  ): Promise<ReadonlyArray<T | (T & { noFixedPrice: true })>>;
}

export function createCatalogRequestVisibility(deps: {
  visibility: CatalogAdminProductVisibility | undefined;
  resolveAdminUserId: ((request: FastifyRequest) => string) | undefined;
  emFactory: () => EntityManager;
}): CatalogRequestVisibility {
  const scopes = new WeakMap<FastifyRequest, Promise<AdminProductReadScope>>();
  const scopeOf = (request: FastifyRequest): Promise<AdminProductReadScope> => {
    const { visibility, resolveAdminUserId } = deps;
    if (!visibility) return Promise.resolve(SYSTEM_PRODUCT_SCOPE);
    // A composition fault: visibility without the caller's identity must never widen to the system.
    if (!resolveAdminUserId) {
      return Promise.reject(new Error('catalog: product visibility is wired but resolveAdminUserId is not; refusing to resolve an admin scope.'));
    }
    let scope = scopes.get(request);
    if (!scope) {
      scope = visibility.scopeFor(resolveAdminUserId(request));
      scopes.set(request, scope);
    }
    return scope;
  };
  const isProductHidden = async (request: FastifyRequest, productId: string): Promise<boolean> => {
    const scope = await scopeOf(request);
    if (!isNarrowed(scope)) return false;
    // Closed: the database also reads forms other than hyphenated 8-4-4-4-12; none is looked up here.
    if (!isUuidShape(productId)) return true;
    // Deleted or not: a handler that reads a deleted row must not reach a hidden one (FR-088).
    return (await productStanding(deps.emFactory(), deps.visibility, scope, productId))?.hidden === true;
  };
  return {
    scopeOf,
    isProductHidden,
    hiddenFor: (request) => async (productIds) =>
      hiddenProductIds(deps.emFactory(), deps.visibility, await scopeOf(request), productIds),
    async refuseHiddenProduct(request, productId) {
      if (await isProductHidden(request, productId)) {
        request.log.debug({ route: request.routeOptions.url }, 'catalog: admin product hidden by visibility rules');
        throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
      }
    },
    async withNoFixedPrice(request, rows) {
      return withNoFixedPrice(deps.visibility, await scopeOf(request), rows);
    },
  };
}

/** Why the guard answers a request, and with what. */
interface Refusal {
  readonly reason: 'hidden' | 'absent';
  readonly answer: HiddenAnswer;
}

/** The guard's answer for a restricted caller, or `null` to let the handler answer. */
async function refusalOf(
  em: EntityManager,
  visibility: CatalogAdminProductVisibility,
  scope: AdminProductReadScope,
  route: GuardedRoute,
  productId: string,
  variantId: string | undefined,
): Promise<Refusal | null> {
  const missing = route.missing ?? productNotFound;
  const product = await productStanding(em, visibility, scope, productId);
  if (!product) return { reason: 'absent', answer: missing };
  if (product.hidden) return { reason: 'hidden', answer: missing };
  if (product.deleted && route.deleted === 'live') return { reason: 'absent', answer: missing };
  if (!route.variant || variantId === undefined) return null;
  // Closed, as for the product: a form other than the canonical one is answered as missing.
  if (!isUuidShape(variantId)) return { reason: 'absent', answer: route.variant };
  const variant = await variantStanding(em, visibility, scope, productId, variantId);
  if (!variant) return { reason: 'absent', answer: route.variant };
  if (variant.hidden) return { reason: 'hidden', answer: route.variant };
  return null;
}

/**
 * Install the guard on the catalog's route context. Every by-id route mounted after it must be on
 * {@link BY_ID_ROUTES}, with or without visibility wiring. Without it (fixtures) the guard answers
 * nothing: every scope is then the system scope.
 */
export function installHiddenProductGuard(
  app: FastifyInstance,
  deps: {
    visibility: CatalogAdminProductVisibility | undefined;
    requestVisibility: CatalogRequestVisibility;
    emFactory: () => EntityManager;
  },
): void {
  app.addHook('onRoute', (route) => {
    const param = productParamOf(route.url);
    if (param === null) return;
    if (!PRODUCT_ID_PARAMS.includes(param)) {
      throw new Error(
        `catalog: ${route.url} names its product parameter ":${param}"; a by-id catalog admin route names it ` +
          `${PRODUCT_ID_PARAMS.map((name) => `":${name}"`).join(' or ')} (hidden-product-guard.ts), so the visibility guard finds it.`,
      );
    }
    for (const method of [route.method].flat()) {
      if (method === 'HEAD' || method === 'OPTIONS') continue;
      const key = `${method} ${route.url}`;
      if (!(key in BY_ID_ROUTES)) {
        throw new Error(
          `catalog: ${key} names a product by id but is not on BY_ID_ROUTES (hidden-product-guard.ts); declare it ` +
            "LIVE (the guard answers; its handler reads live product rows only), ANY (the guard answers; its handler " +
            "reads deleted rows too) or 'in-handler' (it parses its own body or query first and calls refuseHiddenProduct at its lookup).",
        );
      }
    }
  });
  const { visibility } = deps;
  if (!visibility) return;
  app.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    const url = request.routeOptions.url;
    if (!url) return;
    const param = productParamOf(url);
    if (param === null) return;
    const key = `${request.method === 'HEAD' ? 'GET' : request.method} ${url}`;
    // Every by-id route is declared (`onRoute` above); a live-only reading is the closed default.
    const route = BY_ID_ROUTES[key] ?? LIVE;
    if (route === 'in-handler') return;
    const params = (request.params ?? {}) as Record<string, string>;
    const productId = params[param];
    if (productId === undefined) return;
    const scope = await deps.requestVisibility.scopeOf(request);
    if (!isNarrowed(scope)) return;
    // Closed: the database also reads forms other than hyphenated 8-4-4-4-12, so any such id is missing.
    const refusal: Refusal | null = isUuidShape(productId)
      ? await refusalOf(deps.emFactory(), visibility, scope, route, productId, params['variantId'])
      : { reason: 'absent', answer: route.missing ?? productNotFound };
    if (!refusal) return;
    if (refusal.reason === 'hidden') request.log.debug({ route: key }, 'catalog: admin product hidden by visibility rules');
    if (refusal.reason === 'absent') request.log.debug({ route: key }, 'catalog: admin product not found, answered before the handler');
    const out = refusal.answer(params);
    if (out instanceof HttpError) throw out;
    return reply.send(out.body);
  });
}
