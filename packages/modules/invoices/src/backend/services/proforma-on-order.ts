import type { EntityManager } from '@mikro-orm/postgresql';
import { z } from 'zod';
import { orderAwaitsTransfer, type OrderReadPort } from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled, SettingNotRegistered, SettingOutOfScopeForChannel } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { INVOICES_SETTING_CODES } from '../../manifest.js';
import { Invoice } from '../entities/invoice.entity.js';
import type { InvoiceEmailDispatcher } from './invoice-email-dispatch.js';
import type { InvoiceService } from './invoice-service.js';
import type { SettingsReader } from './seller-settings.js';

export interface ProformaOnOrderDeps {
  emFactory: () => EntityManager;
  orders: Pick<OrderReadPort, 'findById'>;
  invoices: Pick<InvoiceService, 'issue'>;
  settings: SettingsReader;
  email: Pick<InvoiceEmailDispatcher, 'sendOnIssueEnabled' | 'dispatch'>;
}

/** Issue #3448 — a document's e-mail has left, whoever sent it: {@link ProformaOnOrder} sends no second one. */
export async function markInvoiceEmailed(emFactory: () => EntityManager, id: string): Promise<void> {
  // command-coverage-ignore: bookkeeping about a message that has already been sent.
  await emFactory().fork().nativeUpdate(Invoice, { id }, { emailedAt: new Date() });
}

/**
 * Issue #3448 — the proforma of an order placed with a bank transfer, issued by the shop itself
 * where the order's sales channel asks for it (`invoices.proforma.issue_on_order`, off by default).
 *
 * Two callers, both after the order has committed, so neither can fail it:
 *
 * - the confirmation e-mail, through `orderTransferDetailsPort`, so that the e-mail
 *   and the page after checkout name the proforma;
 * - the placement's outbox row, retried until it succeeds, which issues what the first could not
 *   and sends the proforma's e-mail, once.
 *
 * Each asks for the order's proforma first, and an order can have only one, so a repeat or the two
 * at once issue nothing twice.
 */
export class ProformaOnOrder {
  constructor(private readonly deps: ProformaOnOrderDeps) {}

  /** Issues the order's proforma if the shop does so by itself and there is none yet. */
  async issue(order: { id: string; salesChannelId: string }): Promise<void> {
    if (!(await this.#enabled(order.salesChannelId))) return;
    // Nobody issued it: the audit entry names no buyer and no operator.
    await withSystemScope('invoices: issue the proforma of a placed order', () => this.#issue(order.id));
  }

  /** The placement's outbox handler. What it throws is retried by the outbox. */
  async afterPlacement(order: { id: string; salesChannelId: string }): Promise<void> {
    if (!(await this.#enabled(order.salesChannelId))) return;
    await withSystemScope('invoices: issue and send the proforma of a placed order', async () => {
      // Paid or cancelled in the meantime: there is nothing left to ask the buyer to pay.
      if (!(await this.#issue(order.id))) return;
      const proforma = await this.#proformaOf(order.id);
      // One issued by an operator in the meantime was sent, or not, when they issued it.
      if (!proforma || proforma.issuedBy !== 'system') return;
      if (!(await this.deps.email.sendOnIssueEnabled(order.salesChannelId))) return;
      // Taken up before it is sent: a repeated event, or a process that stopped halfway, finds it taken.
      if (!(await this.#takeUp(proforma.id))) return;
      const result = await this.deps.email.dispatch(proforma.id);
      if (result.sent) return;
      await this.#release(proforma.id);
      // The other reasons are the shop's configuration, and are logged by the dispatcher.
      if (result.reason === 'failed') throw new Error('The e-mail with the proforma was not sent.');
    });
  }

  /** Whether the order still waits for a transfer, so that its proforma is worth sending. */
  async #issue(orderId: string): Promise<boolean> {
    const order = await this.deps.orders.findById(orderId);
    // The payment method decides, by its kind, not that the order is unpaid.
    if (!order || !orderAwaitsTransfer(order)) return false;
    if (await this.#documented(orderId)) return true;
    try {
      await this.deps.invoices.issue(orderId, 'proforma', { issuedBy: 'system' });
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // Another caller issued it in the meantime.
      if (!(await this.#proformaOf(orderId))) throw error;
    }
    return true;
  }

  async #takeUp(id: string): Promise<boolean> {
    // command-coverage-ignore: bookkeeping about a message; the document's issuance is audited.
    return (await this.deps.emFactory().fork().nativeUpdate(Invoice, { id, emailedAt: null }, { emailedAt: new Date() })) > 0;
  }

  async #release(id: string): Promise<void> {
    // command-coverage-ignore: as above, for a message that did not leave.
    await this.deps.emFactory().fork().nativeUpdate(Invoice, { id }, { emailedAt: null });
  }

  #proformaOf(orderId: string): Promise<Invoice | null> {
    return this.deps.emFactory().fork().findOne(Invoice, { orderId, kind: 'proforma', status: 'ready' });
  }

  /** A VAT invoice needs no request for payment after it. */
  async #documented(orderId: string): Promise<boolean> {
    const where = { orderId, $or: [{ kind: 'invoice' as const }, { kind: 'proforma' as const, status: 'ready' as const }] };
    return (await this.deps.emFactory().fork().count(Invoice, where)) > 0;
  }

  async #enabled(salesChannelId: string): Promise<boolean> {
    try {
      return await this.deps.settings.get(INVOICES_SETTING_CODES.PROFORMA_ISSUE_ON_ORDER, salesChannelId, z.boolean());
    } catch (error) {
      if (error instanceof SettingNotRegistered || error instanceof SettingOutOfScopeForChannel) return false;
      throw error;
    }
  }
}
