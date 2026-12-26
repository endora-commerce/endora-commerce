import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderRecord, OrderTransferDetails, OrderTransferDetailsPort } from '@endora-commerce/contracts';
import { Invoice } from '../entities/invoice.entity.js';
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
  ) {}

  async forOrder(order: Pick<OrderRecord, 'id' | 'businessId' | 'salesChannelId'>): Promise<OrderTransferDetails> {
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
