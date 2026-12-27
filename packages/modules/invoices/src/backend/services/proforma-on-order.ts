import type { EntityManager } from '@mikro-orm/postgresql';
import { z } from 'zod';
import {
  compareDecimals,
  orderAwaitsTransfer,
  type OrderReadPort,
  type OrderRecord,
  type ProformaMissingData,
  type SettingNoticeProvider,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled, SalesChannel, SettingNotRegistered, SettingOutOfScopeForChannel } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { INVOICES_SETTING_CODES } from '../../manifest.js';
import { Invoice } from '../entities/invoice.entity.js';
import type { InvoiceEmailDispatcher } from './invoice-email-dispatch.js';
import type { InvoiceService } from './invoice-service.js';
import { channelName } from './numbering-configuration.js';
import type { SellerSettingsResolver, SettingsReader } from './seller-settings.js';

export interface ProformaOnOrderDeps {
  emFactory: () => EntityManager;
  orders: Pick<OrderReadPort, 'findById'>;
  invoices: Pick<InvoiceService, 'issue'>;
  settings: SettingsReader;
  seller: Pick<SellerSettingsResolver, 'missingForProforma'>;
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
 *
 * Without the seller's data or account none is issued and none is tried again: the buyer reads how to
 * pay as with the setting off, and the operator what is missing, on the order and beside the setting.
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
      // None to issue, or paid or cancelled in the meantime: there is nothing to ask the buyer to pay.
      if (!(await this.#issue(order.id))) return;
      const proforma = await this.#proformaOf(order.id);
      // One issued by an operator in the meantime was sent, or not, when they issued it.
      if (!proforma || proforma.issuedBy !== 'system' || proforma.emailedAt) return;
      if (!(await this.deps.email.sendOnIssueEnabled(order.salesChannelId))) return;
      // The dispatcher records `emailedAt` once it has sent: an e-mail that did not leave is tried again.
      const result = await this.deps.email.dispatch(proforma.id);
      // The other reasons are the shop's configuration, and are logged by the dispatcher.
      if (!result.sent && result.reason === 'failed') throw new Error('The e-mail with the proforma was not sent.');
    });
  }

  /** What the order's proforma lacks, for the operator; empty when nothing, or none is to be issued. */
  async missingFor(order: OrderRecord): Promise<ProformaMissingData[]> {
    if (!asksForTransfer(order) || !(await this.#enabled(order.salesChannelId))) return [];
    if (await this.#documented(order.id)) return [];
    return this.deps.seller.missingForProforma(order.salesChannelId);
  }

  /** The active sales channels, named in the reader's language, for the notice beside the setting. */
  async channels(language?: string): Promise<Array<{ id: string; name: string }>> {
    const active = await this.deps.emFactory().fork().find(SalesChannel, { active: true }, { orderBy: { code: 'asc' } });
    return active.map((channel) => ({ id: channel.id, name: channelName(channel, language) }));
  }

  /** What a sales channel with the setting on lacks. */
  async missingIn(salesChannelId: string): Promise<ProformaMissingData[]> {
    return (await this.#enabled(salesChannelId)) ? this.deps.seller.missingForProforma(salesChannelId) : [];
  }

  /** Whether the order waits for a transfer and has its proforma, so that it is worth sending. */
  async #issue(orderId: string): Promise<boolean> {
    const order = await this.deps.orders.findById(orderId);
    if (!order || !asksForTransfer(order)) return false;
    if (await this.#documented(orderId)) return true;
    if ((await this.deps.seller.missingForProforma(order.salesChannelId)).length > 0) return false;
    try {
      await this.deps.invoices.issue(orderId, 'proforma', { issuedBy: 'system' });
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // Another caller issued it in the meantime.
      if (!(await this.#proformaOf(orderId))) throw error;
    }
    return true;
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

/**
 * The payment method decides, by its kind, not that the order is unpaid. An order a discount paid
 * for in full, with nothing to pay for the delivery, asks for no transfer.
 */
function asksForTransfer(order: OrderRecord): boolean {
  return orderAwaitsTransfer(order) && compareDecimals(order.total, 0) > 0;
}

/** Says beside the setting that a sales channel it is on for issues nothing, and what is missing. */
export function createProformaOnOrderNotice(deps: {
  /** The active channels, named in the reader's language. */
  readonly channels: (language?: string) => Promise<ReadonlyArray<{ readonly id: string; readonly name: string }>>;
  readonly missingIn: (salesChannelId: string) => Promise<readonly ProformaMissingData[]>;
}): SettingNoticeProvider {
  const what: Record<ProformaMissingData, string> = {
    tax_id: 'VAT number is missing or not valid',
    company_data: 'company data is incomplete',
    bank_account: 'bank account is missing',
  };
  return {
    contributorModuleId: 'invoices',
    codes: [INVOICES_SETTING_CODES.PROFORMA_ISSUE_ON_ORDER],
    async notice({ language }) {
      for (const { id, name } of await deps.channels(language)) {
        const [missing] = await deps.missingIn(id);
        if (!missing) continue;
        return {
          code: `${missing}_missing`,
          message: `No proforma is issued on the sales channel ${name}: the seller's ${what[missing]}.`,
          params: { channel: name },
        };
      }
      return null;
    },
  };
}
