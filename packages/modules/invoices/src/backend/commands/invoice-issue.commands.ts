import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type { Invoice } from '../entities/invoice.entity.js';

/**
 * The issuance Commands (issue #2474, Constitution XIII). Issuing an invoice
 * or a proforma runs `invoice.issued`; issuing a correction runs
 * `invoice.corrected`. The Command Bus records the write's one audit entry, with
 * the actor it derives from the ambient TenantContext — the operator who issued
 * the document, settled the return or moved the order to the auto-issue
 * status, or nobody under a system scope — in the transaction the document,
 * its lines and its number are written in.
 *
 * The action names, the object and the recorded state are the ones the
 * services wrote by hand before. An `Invoice` is `@TransitivelyScoped` under
 * its Organization, so the state holds names only
 * (`specs/conventions/audit-state.md` §6, `INVOICES_AUDIT_KEYS`): numbers,
 * codes, ids and counts, never an amount or anything about the buyer.
 */
export const INVOICE_ISSUED_ACTION = 'invoice.issued';
export const INVOICE_CORRECTED_ACTION = 'invoice.corrected';
export const INVOICE_OBJECT_TYPE = 'invoice';

/**
 * Writes the document and its lines on the Command's transaction and answers
 * the document. The services own the computation and the number draw; the
 * Command owns the transaction and the entry.
 */
export type InvoiceDocumentWrite = (em: EntityManager) => Promise<Invoice>;

/** Refuses a write that created a document under another id than the one recorded. */
function expectRecordedId(invoice: Invoice, invoiceId: string): void {
  if (invoice.id !== invoiceId) {
    throw new Error('invoices: the document was written under another id than the one its audit entry names.');
  }
}

export interface IssueInvoiceCommandInput {
  /** The id the invoice is created with, so the entry names it before it exists. */
  readonly invoiceId: string;
  readonly orderId: string;
  readonly salesChannelId: string | null;
  /** The number of the `pending` proforma this one takes over (issue #3448); absent for a new document. */
  readonly takenOverNumber?: string | undefined;
}

/** `invoice.issued` — an invoice or a proforma for an order, its lines and its number. */
export function makeIssueInvoiceCommand(input: IssueInvoiceCommandInput, write: InvoiceDocumentWrite): Command<Invoice> {
  return {
    action: INVOICE_ISSUED_ACTION,
    objectType: INVOICE_OBJECT_TYPE,
    objectId: input.invoiceId,
    run: async ({ em }) => {
      const invoice = await write(em);
      expectRecordedId(invoice, input.invoiceId);
      return {
        result: invoice,
        before: input.takenOverNumber === undefined ? null : { number: input.takenOverNumber, kind: invoice.kind, orderId: input.orderId },
        after: {
          number: invoice.number,
          kind: invoice.kind,
          orderId: input.orderId,
          salesChannelId: input.salesChannelId,
          // No amount (#470, D-288): the invoice is the Organization's, and the
          // audit log is read without its reach. The total is on the invoice.
        },
      };
    },
  };
}

export interface CorrectInvoiceCommandInput {
  /** The id the correction is created with, so the entry names it before it exists. */
  readonly invoiceId: string;
  readonly orderId: string;
  readonly originalInvoiceId: string;
  /** How many of the corrected lines reduce a price (issue #885). */
  readonly priceReductionLines: number;
  /** The kinds of charges credited (issue #876), sorted; empty when none. */
  readonly chargeKinds: readonly string[];
}

/** `invoice.corrected` — a corrective invoice against an issued one, its lines and its number. */
export function makeCorrectInvoiceCommand(input: CorrectInvoiceCommandInput, write: InvoiceDocumentWrite): Command<Invoice> {
  return {
    action: INVOICE_CORRECTED_ACTION,
    objectType: INVOICE_OBJECT_TYPE,
    objectId: input.invoiceId,
    run: async ({ em }) => {
      const invoice = await write(em);
      expectRecordedId(invoice, input.invoiceId);
      return {
        result: invoice,
        before: null,
        after: {
          number: invoice.number,
          orderId: input.orderId,
          originalInvoiceId: input.originalInvoiceId,
          // Counts and kinds, never amounts (#470, D-288): what was credited is
          // on the corrective invoice itself.
          priceReductionLines: input.priceReductionLines,
          ...(input.chargeKinds.length > 0 ? { chargeKinds: [...input.chargeKinds] } : {}),
        },
      };
    },
  };
}
