import type { EntityManager } from '@mikro-orm/postgresql';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { OrderRecord, OrderTransferDetails, OrderTransferDetailsPort } from '@endora-commerce/contracts';
import { Invoice } from '../entities/invoice.entity.js';
import type { ProformaOnOrder } from './proforma-on-order.js';
import type { SellerSettingsResolver } from './seller-settings.js';

/**
 * How an order placed with a bank transfer is paid (issues #3291, #3302): the ready proforma, else
 * the seller's account of the order's sales channel, else the shop sends the details. Who may see
 * it is the caller's to decide: the buyer's route, and `orders`' confirmation e-mail over the port.
 */
export class OrderTransferDetailsService implements OrderTransferDetailsPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly sellerSettings: Pick<SellerSettingsResolver, 'resolveBankAccount'>,
    private readonly proformaOnOrder?: Pick<ProformaOnOrder, 'issue'>,
    private readonly log: (message: string, context: Record<string, unknown>) => void = (message, context) =>
      console.warn(message, context),
  ) {}

  /**
   * Issue #3448 — with `placed`, where the shop issues the proforma by itself, it is issued before
   * the buyer is told how to pay. A failure is logged and leaves the answer without a proforma; the
   * placement's outbox row tries again.
   */
  async #issueOnPlacement(order: Pick<OrderRecord, 'id' | 'salesChannelId'>): Promise<void> {
    try {
      await this.proformaOnOrder?.issue(order);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.log('[invoices] the proforma of a placed order was not issued yet', {
        orderId: order.id,
        error: error instanceof Error ? error.message : error,
      });
    }
  }

  async forOrder(
    order: Pick<OrderRecord, 'id' | 'businessId' | 'salesChannelId'>,
    options: { readonly placed?: boolean } = {},
  ): Promise<OrderTransferDetails> {
    if (options.placed) await this.#issueOnPlacement(order);
    const proforma = await this.emFactory().findOne(
      Invoice,
      { orderId: order.id, kind: 'proforma', status: 'ready' },
      { orderBy: { issuedAt: 'desc' } },
    );
    if (proforma) return { kind: 'proforma', number: proforma.number };
    const account = await this.sellerSettings.resolveBankAccount(order.salesChannelId);
    return account ? { kind: 'account', ...account, title: order.businessId } : { kind: 'sent_by_shop' };
  }
}
