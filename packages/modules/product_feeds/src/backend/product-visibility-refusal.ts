import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  PRODUCT_VISIBILITY_RESTRICTED_REASON,
  productSelectionRuleSchema,
  type ProductSelectionRule,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { FeedCountsView, FeedLinkView } from './services/feed-dto.js';

/**
 * `specs/202-product-visibility-rules/` D27 (FR-087, P2; threat model TM-22) — the product feed
 * actions a restricted administrator is refused.
 *
 * A feed's file holds every product of its selection, prices included, whatever the caller's
 * product visibility. So while `product_visibility_rules` is present and on, an administrator whose
 * role is mapped to a visibility category, or fail-closed, may not create or duplicate a feed (both
 * hand back a token and a public URL), rotate its token, download its files or save its delivery
 * settings. The delivery connection test delivers no product data and is not refused.
 *
 * D32 (FR-110, 2026-12-14) adds two: generate, and an edit that changes what the file selects or
 * prices. A restricted administrator who controls a selection and can run it learns about hidden
 * products from any run outcome (the counts, the status, the publication, the delivery). Every
 * other edit (name, slug, schedule, enabled) stays allowed.
 */

/** The seven refusals, by their `details.code`; each selects an `_i18n` `FORBIDDEN` token. */
export const PRODUCT_FEED_REFUSAL_CODES = [
  'product_visibility_restricted_product_feed_create',
  'product_visibility_restricted_product_feed_duplicate',
  'product_visibility_restricted_product_feed_token_rotate',
  'product_visibility_restricted_product_feed_download',
  'product_visibility_restricted_product_feed_delivery_update',
  'product_visibility_restricted_product_feed_generate',
  'product_visibility_restricted_product_feed_selection_update',
] as const;

export type ProductFeedRefusalCode = (typeof PRODUCT_FEED_REFUSAL_CODES)[number];

/**
 * The refusals decided from the administrator alone. The selection update also compares the body
 * with the stored feed, so it has a pre-handler of its own (`createProductFeedSelectionRefusal`).
 */
export type ProductFeedActionRefusalCode = Exclude<
  ProductFeedRefusalCode,
  'product_visibility_restricted_product_feed_selection_update'
>;

/**
 * FR-087's English sentences, verbatim. The envelope replaces them with the translation of
 * `errors.FORBIDDEN.<code>` in the administrator's language; none names a category, a condition or
 * a product, nor says whether the role is mapped or fail-closed.
 */
const SENTENCES: Readonly<Record<ProductFeedRefusalCode, string>> = {
  product_visibility_restricted_product_feed_create:
    'Your role has limited product visibility, so it cannot create product feeds. Ask an administrator with full product visibility.',
  product_visibility_restricted_product_feed_duplicate:
    'Your role has limited product visibility, so it cannot duplicate product feeds. Ask an administrator with full product visibility.',
  product_visibility_restricted_product_feed_token_rotate:
    "Your role has limited product visibility, so it cannot replace a product feed's link. Ask an administrator with full product visibility.",
  product_visibility_restricted_product_feed_download:
    'Your role has limited product visibility, so it cannot download product feed files. Ask an administrator with full product visibility.',
  product_visibility_restricted_product_feed_delivery_update:
    "Your role has limited product visibility, so it cannot save a product feed's delivery settings. Ask an administrator with full product visibility.",
  product_visibility_restricted_product_feed_generate:
    'Your role has limited product visibility, so it cannot generate product feeds. Ask an administrator with full product visibility.',
  product_visibility_restricted_product_feed_selection_update:
    'Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility.',
};

/** The action each refusal reports on the module's log. */
const ACTIONS: Readonly<Record<ProductFeedRefusalCode, string>> = {
  product_visibility_restricted_product_feed_create: 'product_feed.create',
  product_visibility_restricted_product_feed_duplicate: 'product_feed.duplicate',
  product_visibility_restricted_product_feed_token_rotate: 'product_feed.token_rotate',
  product_visibility_restricted_product_feed_download: 'product_feed.download',
  product_visibility_restricted_product_feed_delivery_update: 'product_feed.delivery_update',
  product_visibility_restricted_product_feed_generate: 'product_feed.generate',
  product_visibility_restricted_product_feed_selection_update: 'product_feed.selection_update',
};

/**
 * Whether an administrator's product visibility is restricted: their role is mapped to a
 * category, or fail-closed.
 *
 * The composition answers it from `product_visibility_rules` through the `degrades-without` shell:
 * with that module absent, disabled or switched off nobody is restricted. Read per request, never
 * cached (FR-060: a mapping change applies on the next request). A failure is not caught.
 */
export interface ProductFeedActorRestriction {
  isRestricted(adminUserId: string): Promise<boolean>;
  /**
   * Spec 202 FR-106 / FR-107 (D29, D30) — what the administrator's product visibility lets through,
   * bound to the scope resolved now: `null` when the scope narrows nothing (`system`, `unrestricted`;
   * the module absent, disabled or off), so an unrestricted read is today's, byte for byte. Read per
   * request, never cached (FR-060); a failure is not caught.
   */
  narrowerFor(adminUserId: string): Promise<ProductFeedVisibilityNarrower | null>;
}

/**
 * The ids among those asked that the administrator may see, in the database's spelling of each id
 * (`adminProductVisibilityPort.filterVisible`): compare through a catalog record's id, never through
 * the spelling a request used.
 */
export interface ProductFeedVisibilityNarrower {
  visible(ids: {
    productIds?: readonly string[];
    variantIds?: readonly string[];
  }): Promise<{ productIds: ReadonlySet<string>; variantIds: ReadonlySet<string> }>;
}

/** A Fastify pre-handler refusing a restricted administrator one product feed action. */
export type ProductFeedRefusalPreHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/** Builds the pre-handler for one of the six codes decided from the administrator alone. */
export type RefuseRestrictedProductFeedAction = (code: ProductFeedActionRefusalCode) => ProductFeedRefusalPreHandler;

/**
 * The pre-handler factory. Place what it returns **second** in a route's `preHandler` array, right
 * after `requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION)` (which stays first: it is the marked admin
 * guard `buildServer` looks for, and the actor is an administrator only once it has passed).
 *
 * - FR-087 — a restricted administrator is answered `403 FORBIDDEN` with `details` exactly
 *   `{ reason: 'product_visibility_restricted', code }` and the code's sentence; one `warn` line
 *   names the administrator, the action and the reason, and nothing about the feed, the run or a
 *   category. Nothing is written or audited.
 * - P2 — it reads nothing but the acting administrator: no params, no body, no feed, no run. So it
 *   precedes every lookup and the body parse of the six routes, and the answer is the same whether
 *   the feed or the run exists and whether the body is valid.
 * - TM-22 — the restriction read is **not caught**. A failure rejects the request (a 5xx), and
 *   never reads as unrestricted, which would hand out the file.
 */
export function createProductFeedRefusal(deps: {
  restriction: Pick<ProductFeedActorRestriction, 'isRestricted'>;
  resolveAdminUserId: (request: FastifyRequest) => string;
  log: Pick<PlatformLogger, 'warn'>;
}): RefuseRestrictedProductFeedAction {
  return (code) => async (request) => {
    const adminUserId = deps.resolveAdminUserId(request);
    if (!(await deps.restriction.isRestricted(adminUserId))) return;
    throw refusal(deps.log, adminUserId, code);
  };
}

/** Logs the one `warn` line and builds the `403`: the administrator, the action, the reason. */
function refusal(log: Pick<PlatformLogger, 'warn'>, adminUserId: string, code: ProductFeedRefusalCode): HttpError {
  log.warn(
    { adminUserId, action: ACTIONS[code], reason: PRODUCT_VISIBILITY_RESTRICTED_REASON },
    `${ACTIONS[code]} refused: the administrator has restricted product visibility`,
  );
  return new HttpError(403, ERROR_CODES.FORBIDDEN, SENTENCES[code], {
    reason: PRODUCT_VISIBILITY_RESTRICTED_REASON,
    code,
  });
}

/**
 * Spec 202 D32 (FR-110) — the fields of `PATCH /api/v1/admin/product-feeds/:id` that decide which
 * products the file holds or which prices it carries. The rule and the channel choose the products;
 * the price book, the currency, the presentation and the tax country choose the prices, and a product
 * without a price (or a gross price without a tax rate) is skipped; the language picks texts and
 * links, and an empty required field or a link that cannot be built skips the product; the template
 * decides the fields, and a field the product cannot fill skips it. The update body's other keys —
 * `name`, `slug`, `schedule`, `enabled` — change none of that; a unit test pins the split against the
 * schema, so a new key fails until it is classified.
 */
export const PRODUCT_FEED_SELECTION_FIELDS = [
  'selectionRule',
  'salesChannelId',
  'priceListId',
  'currencyCode',
  'pricePresentation',
  'taxCountry',
  'languageCode',
  'feedTemplateId',
] as const;

export type ProductFeedSelectionField = (typeof PRODUCT_FEED_SELECTION_FIELDS)[number];

/** A feed's stored selection fields, as `ProductFeedService.findSelection` reads them. */
export interface StoredFeedSelection {
  selectionRule: ProductSelectionRule;
  salesChannelId: string;
  priceListId: string | null;
  currencyCode: string;
  pricePresentation: string;
  taxCountry: string | null;
  languageCode: string;
  feedTemplateId: string;
}

/** A value that cannot equal any stored one: what an unparsable body value compares as. */
const UNPARSABLE = Symbol('unparsable');

/** Sorted keys, so two spellings of one rule compare equal. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

function canonicalRule(value: unknown): string | typeof UNPARSABLE {
  const parsed = productSelectionRuleSchema.safeParse(value);
  return parsed.success ? canonicalJson(parsed.data) : UNPARSABLE;
}

/**
 * The normalisation `toPartialWriteValues` applies on the write (`product-feed.service.ts`), so a
 * value the write would store unchanged compares equal: currency and tax country upper-cased, an
 * empty tax country as none, ids without regard to case, the rule as parsed.
 */
function normalised(field: ProductFeedSelectionField, value: unknown): unknown {
  switch (field) {
    case 'selectionRule':
      return canonicalRule(value);
    case 'currencyCode':
      return typeof value === 'string' ? value.toUpperCase() : UNPARSABLE;
    case 'taxCountry':
      if (value === null || value === '') return null;
      return typeof value === 'string' ? value.toUpperCase() : UNPARSABLE;
    case 'priceListId':
      if (value === null) return null;
      return typeof value === 'string' ? value.toLowerCase() : UNPARSABLE;
    case 'salesChannelId':
    case 'feedTemplateId':
      return typeof value === 'string' ? value.toLowerCase() : UNPARSABLE;
    case 'pricePresentation':
    case 'languageCode':
      return typeof value === 'string' ? value : UNPARSABLE;
  }
}

/**
 * Spec 202 D32 (FR-110) — the selection fields a `PATCH` body changes: those it carries with a value
 * other than the stored one, after the write's normalisation. A value that does not parse is a
 * change. A body that is not an object carries no field (the route answers it `400` as today).
 */
export function changedSelectionFields(body: unknown, stored: StoredFeedSelection): ProductFeedSelectionField[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  const sent = body as Record<string, unknown>;
  return PRODUCT_FEED_SELECTION_FIELDS.filter((field) => {
    if (!Object.hasOwn(sent, field) || sent[field] === undefined) return false;
    const next = normalised(field, sent[field]);
    return next === UNPARSABLE || next !== normalised(field, stored[field]);
  });
}

/** A feed row's selection fields, in the shape `changedSelectionFields` compares a body with. */
export function storedSelectionOf(feed: {
  selectionRule: ProductSelectionRule;
  salesChannelId: string;
  priceListId?: string | null | undefined;
  currencyCode: string;
  pricePresentation: string;
  taxCountry?: string | null | undefined;
  languageCode: string;
  feedTemplateId: string;
}): StoredFeedSelection {
  return {
    selectionRule: feed.selectionRule,
    salesChannelId: feed.salesChannelId,
    priceListId: feed.priceListId ?? null,
    currencyCode: feed.currencyCode,
    pricePresentation: feed.pricePresentation,
    taxCountry: feed.taxCountry ?? null,
    languageCode: feed.languageCode,
    feedTemplateId: feed.feedTemplateId,
  };
}

/**
 * Spec 202 D32 (FR-110, TM-22; maintainer ruling 2026-12-15) — the authoritative selection check,
 * made **inside the write**. The pre-handler compares the body with the feed it read before the
 * transaction; another administrator's edit can commit between that read and the write, after which
 * a body re-sending the old value is unchanged against the pre-handler's read but changed against
 * the row. So the update command loads the row under a row lock (`SELECT … FOR UPDATE`) and hands it
 * here: a change against **that** row is the same `403` as the pre-handler's — same code, `details`,
 * sentence and one `warn` line — thrown inside the transaction, so nothing is written, audited or
 * emitted.
 */
export interface ProductFeedSelectionWriteGuard {
  /** Throws the refusal when `sent` changes a selection field against `stored`. */
  refuseChange(sent: unknown, stored: StoredFeedSelection): void;
}

/** The guard for one restricted administrator, built per request from the restriction read. */
export function createProductFeedSelectionWriteGuard(deps: {
  adminUserId: string;
  log: Pick<PlatformLogger, 'warn'>;
}): ProductFeedSelectionWriteGuard {
  return {
    refuseChange(sent, stored) {
      if (changedSelectionFields(sent, stored).length === 0) return;
      throw refusal(deps.log, deps.adminUserId, 'product_visibility_restricted_product_feed_selection_update');
    },
  };
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Spec 202 D32 (FR-110, TM-22) — the pre-handler of `PATCH /api/v1/admin/product-feeds/:id`, placed
 * **second**, right after `requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION)`.
 *
 * 1. It reads the acting administrator's restriction; unrestricted (or the module absent, disabled
 *    or off) ⇒ it returns and reads nothing more, so the route is today's (SC-003).
 * 2. A body that carries no selection field ⇒ it returns: a rename, a schedule or enabled change.
 * 3. It reads the feed's stored selection fields. A malformed id or a missing feed ⇒ it returns and
 *    the route answers `400` / `404`, as it does for every writer.
 * 4. A changed field ⇒ `403 FORBIDDEN`, `details` exactly `{ reason, code }`, the code's sentence and
 *    one `warn` line (the administrator, the action, the reason; no field, no feed). Nothing is
 *    written: the whole request is refused, the allowed fields of the same body included.
 *
 * Unlike the other refusals it reads the feed, because the decision is a comparison with it. What it
 * discloses — whether the sent value is the stored one — the edit's own answer already returns to
 * anyone allowed to edit. No read is caught: a failure is a `5xx`, never a pass.
 *
 * It is the early answer, not the authoritative one: its read precedes the transaction, so the
 * update command re-checks the row it locks (`ProductFeedSelectionWriteGuard`, maintainer ruling
 * 2026-12-15).
 */
export function createProductFeedSelectionRefusal(deps: {
  restriction: Pick<ProductFeedActorRestriction, 'isRestricted'>;
  resolveAdminUserId: (request: FastifyRequest) => string;
  log: Pick<PlatformLogger, 'warn'>;
  storedSelection: (feedId: string) => Promise<StoredFeedSelection | null>;
}): ProductFeedRefusalPreHandler {
  const code = 'product_visibility_restricted_product_feed_selection_update' as const;
  return async (request) => {
    const adminUserId = deps.resolveAdminUserId(request);
    if (!(await deps.restriction.isRestricted(adminUserId))) return;
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return;
    if (!PRODUCT_FEED_SELECTION_FIELDS.some((field) => Object.hasOwn(body, field))) return;
    const feedId = (request.params as { id?: unknown } | undefined)?.id;
    if (typeof feedId !== 'string' || !UUID_SHAPE.test(feedId)) return;
    const stored = await deps.storedSelection(feedId);
    if (!stored) return;
    if (changedSelectionFields(body, stored).length === 0) return;
    throw refusal(deps.log, adminUserId, code);
  };
}

/** The acting administrator's view of the product feed reads (spec 202 FR-105 – FR-107). */
export interface ProductFeedViewer {
  /** FR-105 — `'masked'` for a restricted administrator: no working link, nothing decrypted. */
  linkViewFor(request: FastifyRequest): Promise<FeedLinkView>;
  /** FR-109 (D31) — `'withheld'` for a restricted administrator: the recorded counts are `null`. */
  countsViewFor(request: FastifyRequest): Promise<FeedCountsView>;
  /**
   * FR-105 and FR-109 together, from one restriction read: the routes that answer a feed. D32
   * (FR-110) — the same read decides `selectionWrite`: the in-write guard for a restricted
   * administrator, `null` for everyone else (the update is then today's, SC-003).
   */
  feedViewFor(request: FastifyRequest): Promise<{
    link: FeedLinkView;
    counts: FeedCountsView;
    selectionWrite: ProductFeedSelectionWriteGuard | null;
  }>;
  /** FR-106 / FR-107 — the narrower of the previews and the run issues; `null` narrows nothing. */
  narrowerFor(request: FastifyRequest): Promise<ProductFeedVisibilityNarrower | null>;
}

/**
 * Spec 202 D28 – D30 (FR-105 – FR-107, TM-22) — the per-request answers the feed reads need about the
 * acting administrator, from the same restriction as the refusals (T142).
 *
 * - FR-105 — every token view asks `linkViewFor`: a restricted administrator (mapped to a category,
 *   or fail-closed) gets the masked link; nothing is revoked, the link keeps serving.
 * - FR-106 / FR-107 — both previews, the issue list and the issue export ask `narrowerFor`.
 * - FR-109 (D31) — the runs list and the run detail ask `countsViewFor`; the routes that answer a feed
 *   ask `feedViewFor`, which answers the link and the counts from one read — and, for `PATCH` (D32,
 *   FR-110), the in-write selection guard `update` re-checks the locked row with.
 * - Each call asks the restriction once, for the administrator `requireAdmin` admitted, and caches
 *   nothing between calls (FR-060). A route asks first in its handler, before any read or write.
 * - TM-22, TM-3 (4) — a failure is **not caught**: it rejects the request (a 5xx), and never reads as
 *   unrestricted, which would hand out the live link or the hidden products.
 */
export function createProductFeedViewer(deps: {
  restriction: ProductFeedActorRestriction;
  resolveAdminUserId: (request: FastifyRequest) => string;
  log: Pick<PlatformLogger, 'warn'>;
}): ProductFeedViewer {
  return {
    async linkViewFor(request) {
      return (await deps.restriction.isRestricted(deps.resolveAdminUserId(request))) ? 'masked' : 'live';
    },
    async countsViewFor(request) {
      return (await deps.restriction.isRestricted(deps.resolveAdminUserId(request))) ? 'withheld' : 'shown';
    },
    async feedViewFor(request) {
      const adminUserId = deps.resolveAdminUserId(request);
      const restricted = await deps.restriction.isRestricted(adminUserId);
      return restricted
        ? {
            link: 'masked',
            counts: 'withheld',
            selectionWrite: createProductFeedSelectionWriteGuard({ adminUserId, log: deps.log }),
          }
        : { link: 'live', counts: 'shown', selectionWrite: null };
    },
    async narrowerFor(request) {
      return deps.restriction.narrowerFor(deps.resolveAdminUserId(request));
    },
  };
}
