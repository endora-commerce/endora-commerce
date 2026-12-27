import type { ChannelUrlFacts } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AssetReadPort,
  CustomerAccountReadPort,
  OrderRecord,
  PaidOrderRecipientsPort,
  ReturnCaseCommandPort,
  ReturnRefundReadPort,
  UnfinishedSettlementReadPort,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { LoadAssetImage } from '../pdf-components/embed-logo-images.js';
import type { PayerNotice } from './invoice-email-dispatch.js';
import type { ReturnRefundsLookup } from './invoice-service.js';

/**
 * The three facts an invoice needs from outside this module
 * (`specs/110-instance-repository/` T118c).
 *
 * All three were `invoicesBridge` members — closures a composition root wrote,
 * once in `backend/src/composition.ts` and once in
 * `backend/test/helpers/test-server.ts`, with the same body in each. They are
 * functions of what they read rather than of a `ModuleContext`, so
 * `backend/index.ts` supplies the real inputs and this file is testable over a
 * stub with nothing composed.
 *
 * The other three members of that bridge needed no mapping at all and are not
 * here: the acting admin and the calling customer are the platform's own
 * `adminContextResolver` and `customerContextResolver`, read from the cradle,
 * and the transactional sender is `transactional_emails`' published
 * `transactionalEmailSenderAccessor`.
 */

/**
 * Where the invoice e-mail goes.
 *
 * `customer_accounts` publishes the record; this maps it to the one field the
 * dispatcher needs and answers `null` when no account resolves, which the
 * dispatcher reports as `no_recipient` rather than treating as sent.
 *
 * **No `catch`, deliberately.** `findById` on a `lazyPort` proxy throws
 * `ModuleDisabledError` when its owner is absent, and reading that as "this
 * buyer has no e-mail address" is the fail-open composition checklist item 7
 * refuses. `customer_accounts` declares `nonDeactivatable`, so it cannot happen
 * today; the absence of the `catch` is what keeps it fail-closed if that ever
 * changes.
 */
export function createRecipientEmailResolver(
  accounts: Pick<CustomerAccountReadPort, 'findById'>,
): (order: OrderRecord) => Promise<string | null> {
  return async (order) =>
    (await accounts.findById(order.placedByCustomerAccountId))?.email ?? null;
}

/**
 * Issue #3387 — who at the order's payer the invoice e-mail also goes to, and the page they read
 * the order on. `null` when the buyer pays itself, or `related_payers` is absent (a
 * `degrades-without` dependency of this manifest).
 */
export function createPayerNoticeResolver(
  isPresent: (moduleId: string) => boolean,
  recipients: () => PaidOrderRecipientsPort,
): (order: OrderRecord) => Promise<PayerNotice | null> {
  return async (order) => {
    if (!order.payerOrganizationId || !isPresent('related_payers')) return null;
    const port = recipients();
    return {
      recipients: await port.recipientsOf(order.payerOrganizationId),
      orderPagePath: port.orderPagePath(order.id),
    };
  };
}

/**
 * Feature 167 (OR-14) — a channel's URL-language facts (its languages, default and
 * *prefix the default language* setting), for links to storefront pages. The kernel
 * `SalesChannel` row, read directly and not through the cached `salesChannelResolutionPort`.
 */
export function createChannelUrlFactsResolver(
  emFactory: () => EntityManager,
): (salesChannelId: string | null) => Promise<ChannelUrlFacts | null> {
  return async (salesChannelId) => {
    if (!salesChannelId) return null;
    const channel = await emFactory().findOne(SalesChannel, { id: salesChannelId });
    return channel
      ? {
          languages: channel.languages,
          defaultLanguage: channel.defaultLanguage,
          prefixDefaultLanguage: channel.prefixDefaultLanguage,
        }
      : null;
  };
}

/**
 * The operator's logo, as bytes pdfmake can inline.
 *
 * Two reads on one port, and the order is the point. `findById` is a metadata
 * question and cheap; `openAssetBytes` moves the object. Asking the cheap one
 * first is what keeps an asset that is not an image — a slot an operator can
 * point at anything — from being streamed into this process before it is
 * refused.
 *
 * **What is left here is this module's rule, and nothing about storage.** The
 * root closure it replaces dispatched on `storageBackend`, knew that `legacy`
 * has no `open`, knew that the locator falls back to `storageUrl`, and drained
 * the stream itself; all four are `assets_library`' now, behind
 * `openAssetBytes`. What cannot go there is which MIME types this consumer can
 * use: pdfmake embeds PNG and JPEG and nothing else, which is
 * `embed-logo-images.ts`' rule one layer down and is a fact about a PDF
 * renderer rather than about an asset library.
 *
 * **No `catch`, and that is a change from the closure.** The root wrapped the
 * storage half in one, because a backend that could not stream had to become an
 * invoice without a logo rather than an error. That degrade is in
 * `openAssetBytes`' return type now, where the owner can tell "this asset is
 * not there" from "the bucket did not answer" — so the only throw that could
 * still reach here is `ModuleDisabledError`, which must not be absorbed.
 */
export function createAssetImageLoader(
  assets: Pick<AssetReadPort, 'findById' | 'openAssetBytes'>,
): LoadAssetImage {
  return async (assetId) => {
    const record = await assets.findById(assetId, { liveOnly: true });
    if (!record || !record.mimeType.startsWith('image/')) return null;
    return assets.openAssetBytes(assetId);
  };
}

/**
 * What an invoice reads of the order's settled return cases, from `returns`
 * when it is present — a `degrades-without` dependency of this manifest.
 * With `returns` off nothing can say, so each read answers as for an order
 * with no case and the port is not resolved: every line is invoiced as
 * ordered, as before the module existed.
 *
 * `isPresent` is the effective-state question, `port` the lazy read port and
 * `commands` the lazy return case write port, `unfinished` the lazy read of an
 * unfinished settlement, all supplied by
 * `backend/index.ts`; taking them as functions keeps this testable over a stub
 * with nothing composed.
 */
export function createReturnRefundsLookup(
  isPresent: (moduleId: string) => boolean,
  port: () => ReturnRefundReadPort,
  commands: () => ReturnCaseCommandPort,
  unfinished: () => UnfinishedSettlementReadPort,
): ReturnRefundsLookup {
  return {
    // Issue #428 — what a settled return refunded outside `payments` (a
    // manual transfer, a credit-limit top-up).
    refundsFor: async (orderId) => (isPresent('returns') ? port().listForOrder(orderId) : []),
    // Issue #435 — what of the order came back, so an invoice issued after a
    // return lists only the kept lines.
    returnedQuantitiesFor: async (orderId) => (isPresent('returns') ? port().listReturnedQuantities(orderId) : []),
    // Issue #876 — what of the delivery and the surcharge a consumer's
    // withdrawal refunded, so the invoice charges only what is left.
    refundedChargesFor: async (orderId) =>
      isPresent('returns') ? port().listRefundedCharges(orderId) : { delivery: '0.00', surcharge: '0.00' },
    // Issue #1364 — the complaint money of each order line, which the invoice
    // shows as a price reduction of the goods the buyer keeps.
    priceReductionsFor: async (orderId) => (isPresent('returns') ? port().listPriceReductions(orderId) : []),
    // Issue #2754 — the corrections the order's complaints wait for, issued
    // straight after its first VAT invoice. With `returns` off no case waits.
    issuePendingCorrections: async (orderId) =>
      isPresent('returns') ? commands().issuePendingCorrectiveInvoices(orderId) : { issued: [], failed: [] },
    // Issue #2903 — the return of the order whose settlement was started and
    // not finished, which its first VAT invoice waits for.
    unfinishedSettlementFor: async (orderId) => (isPresent('returns') ? unfinished().findForOrder(orderId) : null),
    returnsTimeZoneFor: async (salesChannelId) => (isPresent('returns') ? unfinished().timeZoneFor(salesChannelId) : 'UTC'),
  };
}
