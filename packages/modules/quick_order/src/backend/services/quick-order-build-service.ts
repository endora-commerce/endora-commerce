import {
  ERROR_CODES,
  quickOrderBuildMaxItems,
  type AdminLineCheckOperator,
  type CartBatchLineOutcome,
  type CartWritePort,
  type OrganizationPermissionPort,
  type QuickOrderBuildReportLine,
  type QuickOrderBuildResponse,
  type QuickOrderTarget,
  type RfqCustomerPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError, effectiveState } from '@endora-commerce/platform/kernel';
import type { QuickOrderProductVisibility } from './admin-product-visibility.js';

/**
 * The module that owns each build target. Its presence is decided before
 * anything else about the request (FR-008, Constitution XVII).
 */
const TARGET_OWNER: Record<QuickOrderTarget, string> = {
  cart: 'carts',
  quote_request: 'quote_requests',
};

/**
 * Context for a quick-order build. `organizationId` may be null for a no-org
 * customer (carts tolerate this; quote requests require an organization).
 */
export interface QuickOrderBuildContext {
  customerAccountId: string;
  organizationId: string | null;
  /** The buyer's role id when the request's actor carries it (research R-15); the port reads the account's otherwise. */
  organizationRoleId?: string | null;
  /**
   * The channel whose basket a `cart` build fills — the request's
   * (`specs/154-sales-channel-access/`): a customer holds one basket per channel.
   */
  salesChannelId: string;
}

export interface QuickOrderBuildLineInput {
  productId: string;
  variantId?: string | null;
  quantity: number;
}

/**
 * Feature 155 — in-process options of a build, never read from a request body.
 *
 * `actor: 'operator'` is set only by the admin route, as a literal (threat
 * F10): a sales representative's build to `quote_request` creates the request
 * with the minimums flagged rather than refused (FR-030, US4 #15). It changes
 * nothing for target `cart` — a basket is judged the same whoever fills it
 * (US4 #1d). `language` names a refused product (the request's
 * `Accept-Language`). `languageTag` (feature 163) is the channel language the
 * request's `Accept-Language` asks for (`requestScopeLanguage`, issue #1011),
 * which a buyer's quote lines' scope language is resolved from
 * (`CreateForCustomerOptions.languageTag`) and resolves to itself, and which a
 * build to the basket's lines are judged in (`CartWritePort.addItems`'
 * `languageTag`, issue #1293).
 */
export type QuickOrderBuildOptions = {
  language?: string | undefined;
  languageTag?: string | undefined;
} & (
  | { actor?: undefined; lineCheck?: undefined }
  | {
      actor: 'operator';
      /**
       * Spec `product-visibility-rules` FR-104 (D19; security review 3a) — whose visibility
       * category the operator's lines are checked against: the administrator the admin route
       * names, `{ kind: 'admin', adminUserId }`. Required with `actor: 'operator'`: never
       * inferred from the actor, and never the system scope by omission. A call without it throws.
       */
      lineCheck: AdminLineCheckOperator;
    }
);

/**
 * QuickOrderBuildService (feature 039, US1). Turns a confirmed set of
 * recognized lines into either a Cart (via {@link CartWritePort}) or a Quote
 * Request (via {@link RfqCustomerPort}) — reusing the owning modules' surfaces
 * rather than a parallel ordering path (FR-031). Pricing is owned by those
 * modules (the buyer's / organization's current price list), never the import
 * file (FR-007).
 *
 * A build to the basket adds every line it can and reports the others by their
 * request `index` (feature 194): a line the buyer may not have reads exactly as
 * an unknown id (`product_not_found`), and nothing about it is disclosed. A
 * module that is off refuses the whole request with `503 MODULE_DISABLED`.
 */
export class QuickOrderBuildService {
  constructor(
    private readonly cartWrite: CartWritePort,
    private readonly rfq: RfqCustomerPort,
    /**
     * `specs/170-organization-roles/` (FR-030, FR-040) — `organizations`'
     * port, resolved lazily by the composition and never captured.
     */
    private readonly permissions: OrganizationPermissionPort,
    /**
     * Feature 194 (FR-008) — the target module's effective presence. The
     * platform's own answer by default; a seam only so a unit test can say it.
     */
    private readonly isPresent: (moduleId: string) => boolean = (moduleId) =>
      effectiveState.isPresent(moduleId),
    /**
     * Spec `product-visibility-rules` FR-104 — the operator's line check, through this module's
     * `degrades-without` shell over `adminProductVisibilityPort`. A service composed without it
     * refuses an administrator's build rather than letting its lines through unchecked.
     */
    private readonly productVisibility?: QuickOrderProductVisibility,
  ) {}

  async build(
    ctx: QuickOrderBuildContext,
    input: { target: QuickOrderTarget; items: QuickOrderBuildLineInput[] },
    options: QuickOrderBuildOptions = {},
  ): Promise<QuickOrderBuildResponse> {
    // Spec `product-visibility-rules` FR-104 (security review 3a) — an operator's build names the
    // administrator its lines are checked for. Its absence is a programming error, raised before
    // anything else is asked, so it can never read as "no check".
    if (options.actor === 'operator' && !options.lineCheck) {
      throw new Error('quick_order: an operator build was made without lineCheck, so its lines cannot be checked.');
    }

    // Feature 194 (FR-008, Constitution XVII) — the target module's presence is
    // decided first, for the buyer and the operator alike. The buyer's create
    // permission below belongs to that module and does not exist while it is
    // off, so asking it first would answer a switched-off module as a missing
    // permission (`403`). This is the same question, and the same error, the
    // target's port gate answers when it is resolved; asking it here only moves
    // it ahead of the permission.
    const owner = TARGET_OWNER[input.target];
    if (!this.isPresent(owner)) throw new ModuleDisabledError(owner);

    // `specs/170-organization-roles/` (FR-030, FR-040; `contracts/storefront-api.md`
    // §5) — a buyer's build needs the target's create permission. The target
    // is in the body, so no route guard can name the code; it is judged here,
    // right after presence, before the request is looked at any further. The operator's
    // on-behalf build is gated by operator permissions only (research R-26):
    // what it produces is judged when the member acts on it.
    if (options.actor !== 'operator') {
      const subject = {
        customerAccountId: ctx.customerAccountId,
        // `''` finds no role, and the port fails closed.
        organizationId: ctx.organizationId ?? '',
        ...(ctx.organizationRoleId !== undefined ? { organizationRoleId: ctx.organizationRoleId } : {}),
      };
      const language = options.language ? { language: options.language } : {};
      if (input.target === 'cart') {
        await this.permissions.assert(subject, 'carts.create', language);
      } else {
        await this.permissions.assert(subject, 'quote_requests.create', language);
      }
    }

    // Feature 155 (FR-038, R20, threat F4) — first, before any line is
    // resolved, evaluated or added, for either target. Not a schema `.max()`,
    // which would answer 400. Issue #943 — the bound is the target's: 200 for
    // the cart, 1,000 for a quote request, which takes the whole list.
    const maximum = quickOrderBuildMaxItems(input.target);
    if (input.items.length > maximum) {
      throw new HttpError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        `At most ${maximum} items can be built at once.`,
        { code: 'too_many_items', maximum },
      );
    }
    if (input.items.length === 0) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'No items to build.');
    }

    // Spec `product-visibility-rules` FR-104 (D19, US5-14, US5-15; threat TM-21) — every line of
    // an operator's build, for both targets, before the target module is asked, so a refusal
    // writes nothing: no basket line and no quote request or business id. `items.<i>` is the
    // request index. A line naming a product or variant that does not exist is not visible
    // either, so a restricted administrator cannot tell it from a hidden one (D1, FR-033). The
    // buyer's build is not checked (FR-097). Not caught: a scope that cannot be read answers 5xx.
    if (options.actor === 'operator') {
      await this.assertLinesInCategory(options.lineCheck, input.items);
    }

    if (input.target === 'cart') {
      return this.buildCart(ctx, input.items, options);
    }
    return this.buildQuoteRequest(ctx, input.items, options);
  }

  private async assertLinesInCategory(
    lineCheck: AdminLineCheckOperator,
    items: readonly QuickOrderBuildLineInput[],
  ): Promise<void> {
    if (lineCheck.kind === 'system') return;
    if (!this.productVisibility) {
      throw new Error(
        'quick_order: the admin product visibility check is not composed, so an administrator’s build lines cannot be checked.',
      );
    }
    await this.productVisibility.assertLinesInCategory(
      lineCheck,
      items.map((item, index) => ({ productId: item.productId, variantId: item.variantId ?? null, path: `items.${index}` })),
    );
  }

  /**
   * Feature 155 (FR-011 (b), R8, R12.2), feature 194 (research R-1, R-2) — one
   * batch in `'report'` mode: every line is resolved and judged with the cart,
   * every line that passes is added, and every other line comes back in
   * `rejected[]` by its request `index`:
   *
   * - `below_minimum` — adding it would leave its product below a minimum;
   * - `product_not_found` — any 404 the basket gave: unknown, not visible to the
   *   buyer, not in the channel's assortment, outside its publication window or
   *   off in the request's language, all one answer (threat F1, Constitution XII);
   * - `refused` — the line resolved and the basket would not write it, with the
   *   API error code (quote-only, unpriced, the line cap, the line bound).
   *
   * A build that adds nothing still answers, with `addedCount: 0` (OQ-1 = A). No
   * `catch` here: a `ModuleDisabledError` (`carts`, `catalog` or pricing off) and
   * any non-API failure are thrown by `carts` itself and refuse the whole request
   * (FR-008; research R-8).
   */
  private async buildCart(
    ctx: QuickOrderBuildContext,
    items: QuickOrderBuildLineInput[],
    options: QuickOrderBuildOptions,
  ): Promise<QuickOrderBuildResponse> {
    const customer = {
      customerAccountId: ctx.customerAccountId,
      organizationId: ctx.organizationId,
      salesChannelId: ctx.salesChannelId,
    };
    const result = await this.cartWrite.addItems(
      { customer },
      items.map((item) => ({
        productId: item.productId,
        ...(item.variantId ? { variantId: item.variantId } : {}),
        quantity: item.quantity,
      })),
      {
        onLineError: 'report',
        ...(options.language ? { language: options.language } : {}),
        // Issue #1293 — the lines are judged in the request's scope language,
        // as `POST /cart/items` judges them.
        ...(options.languageTag ? { languageTag: options.languageTag } : {}),
      },
    );
    const cartId = result.cart.id;
    const rejected = reportOf(items, result.outcomes);
    return {
      target: 'cart',
      cartId,
      checkoutUrl: `/checkout?cartId=${cartId}`,
      addedCount: items.length - rejected.length,
      rejected,
    };
  }

  private async buildQuoteRequest(
    ctx: QuickOrderBuildContext,
    items: QuickOrderBuildLineInput[],
    options: QuickOrderBuildOptions,
  ): Promise<QuickOrderBuildResponse> {
    if (!ctx.organizationId) {
      throw new HttpError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        'A quote request requires an organization.',
      );
    }
    const rfqCtx = {
      customerAccountId: ctx.customerAccountId,
      organizationId: ctx.organizationId,
    };
    const request = {
      items: items.map((item) => ({
        productId: item.productId,
        ...(item.variantId ? { variantId: item.variantId } : {}),
        quantity: item.quantity,
      })),
    };
    // Feature 155 (FR-030, R12.2, threat F10) — only the operator's build
    // warns; a buyer's is judged by the request's own rules (FR-012).
    // Feature 163 — the buyer's lines are asked about at the build's channel.
    const rfq =
      options.actor === 'operator'
        ? await this.rfq.createForCustomer(rfqCtx, request, { minimums: 'warn' })
        : await this.rfq.createForCustomer(rfqCtx, request, {
            salesChannelId: ctx.salesChannelId,
            ...(options.language ? { language: options.language } : {}),
            ...(options.languageTag ? { languageTag: options.languageTag } : {}),
          });
    return {
      target: 'quote_request',
      quoteRequestId: rfq.id,
      quoteRequestBusinessId: rfq.businessId,
    };
  }
}

/**
 * Feature 194 (research R-2) — every outcome that is not `added`, mapped back to
 * the request line it came from, in request order. Each entry is built from the
 * request line, never by spreading the outcome: a `failed` outcome's `message`
 * and `details` are not copied, so a `product_not_found` entry carries the
 * caller's own input and nothing else (FR-003), and a `refused` entry only adds
 * the code.
 */
function reportOf(
  items: readonly QuickOrderBuildLineInput[],
  outcomes: readonly CartBatchLineOutcome[],
): QuickOrderBuildReportLine[] {
  const report: QuickOrderBuildReportLine[] = [];
  for (const outcome of outcomes) {
    if (outcome.status === 'added') continue;
    const item = items[outcome.index];
    if (item === undefined) continue;
    const base = {
      index: outcome.index,
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
    };
    if (outcome.status === 'below_minimum') {
      report.push({
        ...base,
        productName: outcome.productName,
        reason: 'below_minimum',
        kind: outcome.kind,
        minimum: outcome.minimum,
        ...(outcome.packagingUnitName !== undefined ? { packagingUnitName: outcome.packagingUnitName } : {}),
      });
    } else if (outcome.error.status === 404) {
      report.push({ ...base, reason: 'product_not_found' });
    } else {
      report.push({ ...base, reason: 'refused', code: outcome.error.code });
    }
  }
  return report.sort((a, b) => a.index - b.index);
}
