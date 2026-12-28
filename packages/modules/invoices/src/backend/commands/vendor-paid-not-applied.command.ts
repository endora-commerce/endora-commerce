import { LockMode } from '@mikro-orm/core';
import type { Command } from '@endora-commerce/platform/commands';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { Invoice } from '../entities/invoice.entity.js';
import { INVOICE_OBJECT_TYPE } from './invoice-issue.commands.js';

export const INVOICE_VENDOR_PAID_NOT_APPLIED_ACTION = 'invoice.vendor_paid_not_applied';

/**
 * `invoice.vendor_paid_not_applied` (issue #3306) — the accounting vendor
 * reported a correction that lowers the amount as paid. Nothing on the document
 * changes: such a message is no proof of a refund, and the refund is recorded by
 * `payments` and `returns`. The entry is there for the operator to see that the
 * message arrived. No state before, because there is no write.
 *
 * One entry per document: the vendor may send the message again. The invoice row is
 * locked first, so two messages at the same time leave one entry too.
 */
export function makeVendorPaidNotAppliedCommand(
  invoice: Pick<Invoice, 'id' | 'number' | 'kind' | 'orderId' | 'originalInvoiceId'>,
): Command<void> {
  return {
    action: INVOICE_VENDOR_PAID_NOT_APPLIED_ACTION,
    objectType: INVOICE_OBJECT_TYPE,
    objectId: invoice.id,
    run: async ({ em }) => {
      await em.findOne(Invoice, { id: invoice.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      const recorded = await em.count(AuditLogEntry, {
        objectType: INVOICE_OBJECT_TYPE,
        objectId: invoice.id,
        action: INVOICE_VENDOR_PAID_NOT_APPLIED_ACTION,
      });
      if (recorded > 0) return { result: undefined, skipAudit: true };
      return {
        result: undefined,
        before: null,
        after: {
          number: invoice.number,
          kind: invoice.kind,
          orderId: invoice.orderId ?? null,
          originalInvoiceId: invoice.originalInvoiceId ?? null,
        },
      };
    },
  };
}
