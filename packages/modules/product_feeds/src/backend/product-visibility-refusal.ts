import type { FastifyReply, FastifyRequest } from 'fastify';
import { ERROR_CODES, PRODUCT_VISIBILITY_RESTRICTED_REASON } from '@endora-commerce/contracts';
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
 * settings. Every other feed action is unchanged: edit and generate hand no file to the caller, and
 * the delivery connection test delivers no product data.
 */

/** The five refusals, by their `details.code`; each selects an `_i18n` `FORBIDDEN` token. */
export const PRODUCT_FEED_REFUSAL_CODES = [
  'product_visibility_restricted_product_feed_create',
  'product_visibility_restricted_product_feed_duplicate',
  'product_visibility_restricted_product_feed_token_rotate',
  'product_visibility_restricted_product_feed_download',
  'product_visibility_restricted_product_feed_delivery_update',
] as const;

export type ProductFeedRefusalCode = (typeof PRODUCT_FEED_REFUSAL_CODES)[number];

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
};

/** The action each refusal reports on the module's log. */
const ACTIONS: Readonly<Record<ProductFeedRefusalCode, string>> = {
  product_visibility_restricted_product_feed_create: 'product_feed.create',
  product_visibility_restricted_product_feed_duplicate: 'product_feed.duplicate',
  product_visibility_restricted_product_feed_token_rotate: 'product_feed.token_rotate',
  product_visibility_restricted_product_feed_download: 'product_feed.download',
  product_visibility_restricted_product_feed_delivery_update: 'product_feed.delivery_update',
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

/** Builds the pre-handler for one of the five codes; a sixth code does not compile. */
export type RefuseRestrictedProductFeedAction = (code: ProductFeedRefusalCode) => ProductFeedRefusalPreHandler;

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
    deps.log.warn(
      { adminUserId, action: ACTIONS[code], reason: PRODUCT_VISIBILITY_RESTRICTED_REASON },
      `${ACTIONS[code]} refused: the administrator has restricted product visibility`,
    );
    throw new HttpError(403, ERROR_CODES.FORBIDDEN, SENTENCES[code], {
      reason: PRODUCT_VISIBILITY_RESTRICTED_REASON,
      code,
    });
  };
}

/** The acting administrator's view of the product feed reads (spec 202 FR-105 – FR-107). */
export interface ProductFeedViewer {
  /** FR-105 — `'masked'` for a restricted administrator: no working link, nothing decrypted. */
  linkViewFor(request: FastifyRequest): Promise<FeedLinkView>;
  /** FR-109 (D31) — `'withheld'` for a restricted administrator: the recorded counts are `null`. */
  countsViewFor(request: FastifyRequest): Promise<FeedCountsView>;
  /** FR-105 and FR-109 together, from one restriction read: the routes that answer a feed. */
  feedViewFor(request: FastifyRequest): Promise<{ link: FeedLinkView; counts: FeedCountsView }>;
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
 *   ask `feedViewFor`, which answers the link and the counts from one read.
 * - Each call asks the restriction once, for the administrator `requireAdmin` admitted, and caches
 *   nothing between calls (FR-060). A route asks first in its handler, before any read or write.
 * - TM-22, TM-3 (4) — a failure is **not caught**: it rejects the request (a 5xx), and never reads as
 *   unrestricted, which would hand out the live link or the hidden products.
 */
export function createProductFeedViewer(deps: {
  restriction: ProductFeedActorRestriction;
  resolveAdminUserId: (request: FastifyRequest) => string;
}): ProductFeedViewer {
  return {
    async linkViewFor(request) {
      return (await deps.restriction.isRestricted(deps.resolveAdminUserId(request))) ? 'masked' : 'live';
    },
    async countsViewFor(request) {
      return (await deps.restriction.isRestricted(deps.resolveAdminUserId(request))) ? 'withheld' : 'shown';
    },
    async feedViewFor(request) {
      const restricted = await deps.restriction.isRestricted(deps.resolveAdminUserId(request));
      return restricted ? { link: 'masked', counts: 'withheld' } : { link: 'live', counts: 'shown' };
    },
    async narrowerFor(request) {
      return deps.restriction.narrowerFor(deps.resolveAdminUserId(request));
    },
  };
}
