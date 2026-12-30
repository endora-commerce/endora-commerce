import { formatEmailMoney } from '@endora-commerce/contracts';
import type {
  CustomerAccountReadPort,
  OrderAmountDueReadPort,
  OrderEmailLanguagePort,
  OrderReadPort,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { moneySum } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { paidOrderRecipients } from './paid-order-recipients.js';
import type {
  RELATED_PAYER_ORDER_CANCELLED_EMAIL_CODE,
  RELATED_PAYER_ORDER_PLACED_EMAIL_CODE,
} from '../email-templates/payer-order-defaults.js';

/** The payer's two e-mails (RP-17 b) — no other order event is announced to the payer. */
export type PayerOrderEmailCode =
  | typeof RELATED_PAYER_ORDER_PLACED_EMAIL_CODE
  | typeof RELATED_PAYER_ORDER_CANCELLED_EMAIL_CODE;

export interface PayerOrderEmailDeps {
  /** `transactional_emails`' late-bound sender; `undefined` until announced. */
  readonly sender: () => TransactionalEmailSender | undefined;
  readonly orders: Pick<OrderReadPort, 'findById'>;
  /** What returns lowered the amount to pay to (issue #3765). */
  readonly amountDue: OrderAmountDueReadPort;
  /** Whether the buyer's link to this payer asks for the payer to be told (A-4). */
  readonly notifiesPayer: (buyerOrganizationId: string, payerOrganizationId: string) => Promise<boolean>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'listByOrganization'>;
  readonly organizations: Pick<OrganizationDetailsPort, 'findById'>;
  readonly permissions: Pick<OrganizationPermissionPort, 'rolesHolding'>;
  /** The language of the messages about an order, the buyer's as the payer's (issue #3346). */
  readonly emailLanguage: OrderEmailLanguagePort;
  /** The absolute address of a storefront page of a store, in a language (issue #3372). */
  readonly storefrontPage: (salesChannelId: string, path: string, language: string) => Promise<string>;
  readonly log: (message: string, context: Record<string, unknown>) => void;
}

/**
 * `specs/182-related-payers/` FR-074, RP-17 (b, d) — on an order billed to a payer whose link
 * has `notify_payer_on_orders` on, placed or cancelled, one `code` e-mail per active member of
 * the payer whose role holds *View orders we pay for*, in the order's language.
 *
 * Fire-and-forget and audible, as the cart-approval e-mails: the order stands whatever
 * happens here, so a message that does not go out is logged and never raised.
 */
export async function sendPayerOrderEmails(
  deps: PayerOrderEmailDeps,
  orderId: string,
  code: PayerOrderEmailCode,
): Promise<void> {
  const order = await deps.orders.findById(orderId);
  const payerId = order?.payerOrganizationId ?? null;
  if (!order || !payerId) return;
  if (!(await deps.notifiesPayer(order.organizationId, payerId))) return;

  const [recipients, buyer, payer, language, amountDue] = await Promise.all([
    paidOrderRecipients(deps, payerId),
    deps.organizations.findById(order.organizationId),
    deps.organizations.findById(payerId),
    deps.emailLanguage.languageOf(order),
    deps.amountDue.findByOrderId(order.id),
  ]);
  const context = { orderId, code };
  if (recipients.length === 0) return deps.log('[related_payers] the payer order e-mail was not sent', { ...context, reason: 'no_recipient' });
  const variables = {
    buyer: { name: buyer?.name ?? '' },
    payer: { name: payer?.name ?? '' },
    order: {
      number: order.businessId,
      total: formatEmailMoney(order.total, order.currency, language),
      ...(amountDue ? { amountDue: formatEmailMoney(moneySum([amountDue.due]), order.currency, language) } : {}),
      url: await deps.storefrontPage(order.salesChannelId, `/paid-orders/${encodeURIComponent(order.id)}`, language),
    },
  };

  for (const recipient of recipients) {
    const sender = deps.sender();
    if (!sender) return deps.log('[related_payers] the payer order e-mail was not sent', { ...context, reason: 'no_sender' });
    try {
      const outcome = await sender.send({
        code,
        salesChannelId: order.salesChannelId,
        language,
        to: recipient.email,
        messageId: `${code}:${orderId}:${recipient.id}`,
        variables,
        meta: { kind: code, orderId },
      });
      if (outcome.status !== 'sent') {
        deps.log('[related_payers] the payer order e-mail was not sent', { ...context, recipientId: recipient.id, reason: outcome.status });
      }
    } catch (error) {
      deps.log('[related_payers] the payer order e-mail was not sent', {
        ...context,
        recipientId: recipient.id,
        reason: error instanceof ModuleDisabledError ? 'module_disabled' : 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
