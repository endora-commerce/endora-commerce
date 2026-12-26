import type { EntityManager } from '@mikro-orm/postgresql';
import {
  accountMessageLanguage,
  storefrontPagePathFor,
  type CustomerAccountReadPort,
  type OrderEmailLanguagePort,
  type OrderReadPort,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { CustomerEmailResolver } from './return-email-notifier.js';

/**
 * The two facts a return notification needs from outside this module
 * (`specs/110-instance-repository/` T118c).
 *
 * Both were `returnsBridge` members — closures a composition root wrote, once in
 * `backend/src/composition.ts` and once in `backend/test/helpers/test-server.ts`,
 * with the same body in each. They are functions of what they read rather than of
 * a `ModuleContext`, so `backend/index.ts` supplies the real inputs and this file
 * is testable over a stub with nothing composed.
 */

/**
 * Where the authorize / reject e-mail goes.
 *
 * `customer_accounts` publishes the record; this maps it to the one field the
 * notifier needs and answers `null` when no account resolves, which the notifier
 * reports as `no_recipient` rather than treating as sent.
 *
 * **No `catch`, deliberately.** `findById` on a `lazyPort` proxy throws
 * `ModuleDisabledError` when its owner is absent, and reading that as "this buyer
 * has no e-mail address" is the fail-open composition checklist item 7 refuses.
 * `customer_accounts` declares `nonDeactivatable`, so it cannot happen today; the
 * absence of the `catch` is what keeps it fail-closed if that ever changes.
 */
export function createCustomerEmailResolver(
  accounts: Pick<CustomerAccountReadPort, 'findById'>,
): CustomerEmailResolver {
  return async (customerAccountId) => (await accounts.findById(customerAccountId))?.email ?? null;
}

/**
 * The language the shop's own copy of a channel's e-mail is rendered in.
 *
 * A read of the platform's own `SalesChannel` entity through this module's
 * `EntityManager`, which is what both composition roots did and what `orders`
 * does at the identical site — resolving the language for a transactional e-mail
 * (`order-service.ts`, `sendOrderConfirmation`).
 *
 * **Not `salesChannelResolutionPort`**, though the platform contributes it and it
 * carries `defaultLanguage` on its `CachedChannel`. That port is the *cache*, and
 * swapping a direct read for a cached one changes what this answers for a channel
 * written outside the invalidation path — a design decision about channel reads,
 * not a drain's, and T118c moves a value rather than redesigning it. Constitution
 * XII is untouched either way: this resolves no request channel, it reads one
 * attribute of a channel the return case already names.
 *
 * `en-US` for a channel that is not there is the fallback both roots carried.
 */
export function createChannelLanguageResolver(
  emFactory: () => EntityManager,
): (salesChannelId: string) => Promise<string> {
  return async (salesChannelId) =>
    (await emFactory().findOne(SalesChannel, { id: salesChannelId }))?.defaultLanguage ?? 'en-US';
}

/** What the language of the messages about a case is read from. */
export interface CaseLanguageFacts {
  readonly orderId: string | null;
  readonly customerAccountId: string | null;
  readonly salesChannelId: string;
  readonly language?: string | null | undefined;
}

export type CaseLanguageResolver = (rc: CaseLanguageFacts) => Promise<string>;

/**
 * The language of the messages to the person who filed a case (issue #3346): the order's, for a
 * case with an order; without one, the account's preferred language, or a guest's own (the case's
 * `language`), when the case's channel offers it, else the channel's default.
 */
export function createCaseLanguageResolver(deps: {
  readonly emFactory: () => EntityManager;
  readonly orders: Pick<OrderReadPort, 'findById'>;
  readonly orderLanguage: OrderEmailLanguagePort;
  readonly accounts: Pick<CustomerAccountReadPort, 'findById'>;
}): CaseLanguageResolver {
  return async (rc) => {
    const order = rc.orderId ? await deps.orders.findById(rc.orderId) : null;
    if (order) return deps.orderLanguage.languageOf(order);
    const [channel, account] = await Promise.all([
      deps.emFactory().findOne(SalesChannel, { id: rc.salesChannelId }),
      rc.customerAccountId ? deps.accounts.findById(rc.customerAccountId) : Promise.resolve(null),
    ]);
    return accountMessageLanguage(channel, rc.customerAccountId ? account?.preferredLanguage : rc.language);
  };
}

/** A shop's address with the URL prefix of the message's language, so a link opens the page in it. */
export function createLanguageStorefrontAddress(
  emFactory: () => EntityManager,
  address: (salesChannelId: string) => Promise<string>,
): (salesChannelId: string, language: string) => Promise<string> {
  return async (salesChannelId, language) => {
    const [base, channel] = await Promise.all([
      address(salesChannelId),
      emFactory().findOne(SalesChannel, { id: salesChannelId }),
    ]);
    if (base === '') return '';
    const root = storefrontPagePathFor({ path: '/', channel, requestedLanguage: language });
    return `${base.replace(/\/+$/, '')}${root}`.replace(/\/+$/, '');
  };
}
