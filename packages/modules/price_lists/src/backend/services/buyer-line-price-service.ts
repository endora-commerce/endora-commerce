import {
  ERROR_CODES,
  type BuyerLinePriceAnswer,
  type BuyerLinePricePort,
  type BuyerLinePriceQuery,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type CustomerAccountReadPort,
  type OrganizationDetailsPort,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { NoSystemDefaultChannel } from '@endora-commerce/platform/kernel';
import type { PriceSource } from '@endora-commerce/contracts';
import type { PricingServiceContract } from './pricing-service.interface.js';
import type { BookExplanation } from './book-resolver.js';
import { effectiveCustomerGroupId } from './customer-group-rule.js';

/**
 * How many products one read asks for. Each chunk is one product read (an `IN`
 * list of at most this many ids), so a 200-line cart conversion is a few
 * bounded queries rather than one unbounded list (threat model T11). The lines
 * are then priced in one batched call for the whole query (issue #943), so the
 * pricing context is resolved once, not once per chunk.
 */
export const BUYER_LINE_PRICE_CHUNK_SIZE = 100;

/** The two fields the engine reads off a channel. */
export interface BuyerPriceChannel {
  id: string;
  defaultCurrency: string;
}

/**
 * The channel lookups the service needs. `SalesChannel` is a kernel entity this
 * module already reads; the narrow seam keeps the service free of an
 * `EntityManager`, so its rules are unit-testable.
 */
export interface BuyerPriceChannelLookup {
  /** Only ever called with a well-formed uuid. */
  findById(id: string): Promise<BuyerPriceChannel | null>;
  findSystemDefault(): Promise<BuyerPriceChannel | null>;
}

export interface BuyerLinePriceServiceDeps {
  pricingService: Pick<PricingServiceContract, 'resolveLinePrices'>;
  catalogProductRead: Pick<CatalogProductReadPort, 'findByIds'>;
  customerAccountRead: Pick<CustomerAccountReadPort, 'findById'>;
  organizationDetails: Pick<OrganizationDetailsPort, 'findById'>;
  salesChannels: BuyerPriceChannelLookup;
}

/** One answer plus whether its product exists — the probe needs the second half for its 404. */
export interface BuyerLinePriceDetailedAnswer extends BuyerLinePriceAnswer {
  productFound: boolean;
  /**
   * Feature 148 / FR-020 — the price matrix entry that priced the line, or
   * `null`. The admin probe's explanation only: `resolveForBuyer` strips it, so
   * the published `BuyerLinePriceAnswer` is not widened (D-77).
   */
  matrixEntryId: string | null;
  /** Feature 160 — the tier that priced the line, the buyer price a charged sale undercut, and why (FR-020). */
  source?: PriceSource | undefined;
  compareAt?: string | null | undefined;
  explanation?: BookExplanation | undefined;
}

/**
 * One message for a malformed and an unknown channel id alike, and neither
 * echoes the id: the answer must not tell a caller which ids exist (T8).
 */
function unknownChannel(): HttpError {
  return new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'Unknown sales channel.');
}

/**
 * The net unit price a buyer would pay for each line, on a given channel, now
 * (`specs/146-quote-request-pricing-history/research.md` R2).
 *
 * This is the body the admin resolved-price probe used to run inline, lifted
 * out so the probe and `buyerLinePricePort` are one implementation: a quote's
 * "price at request" (written by the server at submission) and its "current
 * price" (read by the admin screen through the probe) are the same question
 * asked at two moments. Customer group precedence is unchanged from the probe —
 * the account's own group, else its organization's.
 *
 * **No authority check.** The HTTP probe, which serves arbitrary admin input,
 * scopes the organization before it calls this; the port's one caller passes
 * the owner of a quote request it already authorised. What it does check is
 * consistency: an account named with an organization it does not belong to is
 * refused `400 VALIDATION_FAILED`, the probe's own answer for that mismatch.
 */
export class BuyerLinePriceService implements BuyerLinePricePort {
  constructor(private readonly deps: BuyerLinePriceServiceDeps) {}

  async resolveForBuyer(query: BuyerLinePriceQuery): Promise<BuyerLinePriceAnswer[]> {
    const detailed = await this.resolveDetailed(query);
    return detailed.map(({ key, price }) => ({ key, price }));
  }

  /** `explain` — the explainer route: every ranked runner-up per line, resolved past the answer cache. */
  async resolveDetailed(
    query: BuyerLinePriceQuery,
    options: { explain?: boolean } = {},
  ): Promise<BuyerLinePriceDetailedAnswer[]> {
    // The channel first: an unknown one is refused before anything is read.
    const salesChannel = await this.#channel(query.salesChannelId);
    if (query.lines.length === 0) return [];

    const customer = query.buyer.customerAccountId
      ? await this.deps.customerAccountRead.findById(query.buyer.customerAccountId)
      : null;
    // An account and an organization named together must be one pair: the
    // organization's lists would otherwise price the account's customer group
    // on another tenant's terms. The probe refuses the same mismatch before it
    // calls this (`authorizeBuyer`); here it holds for the port's callers too
    // (security review W2).
    if (
      customer &&
      query.buyer.organizationId !== null &&
      customer.organizationId !== query.buyer.organizationId
    ) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        'The customer account is not a member of the organization.',
      );
    }
    const organizationId = query.buyer.organizationId ?? customer?.organizationId ?? null;
    const organization = organizationId
      ? await this.deps.organizationDetails.findById(organizationId)
      : null;
    // The one rule (D-287 P0): the account's own group, else its organization's.
    const customerGroupId = effectiveCustomerGroupId({ customer, organization });
    const currencyCode = query.currencyCode?.toUpperCase() ?? salesChannel.defaultCurrency;

    // Threat model T11 — the products are read in bounded chunks, each one `IN` list.
    const byId = new Map<string, CatalogProductRecord>();
    for (let start = 0; start < query.lines.length; start += BUYER_LINE_PRICE_CHUNK_SIZE) {
      const chunk = query.lines.slice(start, start + BUYER_LINE_PRICE_CHUNK_SIZE);
      const products = await this.deps.catalogProductRead.findByIds([...new Set(chunk.map((line) => line.productId))]);
      for (const product of products) byId.set(product.id, product);
    }
    // D-287 P0 — one batched resolution, not one `resolveLinePrice` per line (about seven
    // statements each). Issue #943 — and one for the whole query, not one per chunk: each call
    // resolves the pricing context again (the channel's offer, the precedence, the buyer's books,
    // the display mode), about a dozen statements, which a 1,000-line quote paid ten times. Keys
    // are positional so two lines that share a caller key cannot overwrite each other's answer.
    const priced = await this.deps.pricingService.resolveLinePrices({
      lines: query.lines.flatMap((line, index) => {
        const product = byId.get(line.productId);
        return product
          ? [
              {
                key: String(index),
                product,
                variantId: line.variantId ?? null,
                quantity: Math.max(1, line.quantity || 1),
              },
            ]
          : [];
      }),
      context: {
        organization: organization ?? null,
        customerGroupId,
        salesChannel,
        currencyCode,
      },
      ...(options.explain ? { explain: true } : {}),
    });
    const answers: BuyerLinePriceDetailedAnswer[] = [];
    for (const [index, line] of query.lines.entries()) {
      if (!byId.has(line.productId)) {
        answers.push({ key: line.key, price: null, productFound: false, matrixEntryId: null });
        continue;
      }
      const resolved = priced.get(String(index)) ?? null;
      answers.push({
        key: line.key,
        price: resolved
          ? {
              amount: resolved.amount,
              currency: resolved.currency,
              isSale: resolved.isSale,
              priceListId: resolved.priceListId,
            }
          : null,
        productFound: true,
        matrixEntryId: resolved?.matrixEntryId ?? null,
        ...(resolved?.source !== undefined ? { source: resolved.source } : {}),
        ...(resolved?.compareAt !== undefined ? { compareAt: resolved.compareAt } : {}),
        ...(resolved?.explanation !== undefined ? { explanation: resolved.explanation } : {}),
      });
    }
    return answers;
  }

  async #channel(salesChannelId: string | null): Promise<BuyerPriceChannel> {
    if (salesChannelId === null) {
      const fallback = await this.deps.salesChannels.findSystemDefault();
      // Issue #636 (#86): not the caller's error and nothing a buyer can fix —
      // the boot reconciler guarantees a default channel — so the platform's
      // one spelling of that state (D-48), a 500 like the resolver's own.
      if (!fallback) throw new NoSystemDefaultChannel();
      return fallback;
    }
    // Shape first: a malformed id would reach Postgres as a failed `uuid` cast.
    if (!isUuidShape(salesChannelId)) throw unknownChannel();
    const channel = await this.deps.salesChannels.findById(salesChannelId);
    if (!channel) throw unknownChannel();
    return channel;
  }
}
