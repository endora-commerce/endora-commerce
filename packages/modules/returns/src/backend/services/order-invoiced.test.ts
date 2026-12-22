import { describe, expect, it, vi } from 'vitest';
import type { InvoiceRecord } from '@endora-commerce/contracts';
import { createAwaitingFirstInvoiceReader, createVatInvoiceIssuerReader } from './order-invoiced.js';

const of = (...kinds: Array<InvoiceRecord['kind']>): InvoiceRecord[] =>
  kinds.map((kind, i) => ({ id: `inv-${i}`, kind, origin: 'platform' }) as InvoiceRecord);
/** A sale document imported from an ERP connector (feature 119). */
const imported = (kind: InvoiceRecord['kind']): InvoiceRecord => ({ id: `erp-${kind}`, kind, origin: 'erp_import' }) as InvoiceRecord;

/**
 * Review of #2756, point 5 — a complaint settled with money before the order's
 * first VAT invoice must have its correction. Whether the order still waits for
 * that invoice is `invoices`' answer; with `invoices` off nothing can say, so
 * the correction is not mandatory and the operator's choice stands.
 */
describe('createAwaitingFirstInvoiceReader', () => {
  it('waits while the order has no VAT invoice, a proforma or a correction notwithstanding', async () => {
    const read = createAwaitingFirstInvoiceReader({ isPresent: () => true, invoices: { listForOrder: async () => of('proforma') } });
    await expect(read('order-1')).resolves.toBe(true);
  });

  it('no longer waits once the order has its VAT invoice', async () => {
    const read = createAwaitingFirstInvoiceReader({
      isPresent: () => true,
      invoices: { listForOrder: async () => of('proforma', 'invoice', 'correction') },
    });
    await expect(read('order-1')).resolves.toBe(false);
  });

  it('never waits, and never asks, while invoices is off', async () => {
    const listForOrder = vi.fn(async () => of());
    const read = createAwaitingFirstInvoiceReader({ isPresent: () => false, invoices: { listForOrder } });
    await expect(read('order-1')).resolves.toBe(false);
    expect(listForOrder).not.toHaveBeenCalled();
  });
});

/**
 * Issues #2787, #2819 (owner's ruling, 2026-12-22) — once the platform issued
 * the order's VAT invoice, every settlement that lowers its value must have its
 * correction. A VAT invoice issued elsewhere — an ERP import, or anything while
 * `invoices` is off, when nothing can say — leaves the operator's choice, and
 * the correction is issued where that invoice was.
 */
describe('createVatInvoiceIssuerReader', () => {
  it('answers null while the order has no VAT invoice, a proforma notwithstanding', async () => {
    const read = createVatInvoiceIssuerReader({ isPresent: () => true, invoices: { listForOrder: async () => of('proforma') } });
    await expect(read('order-1')).resolves.toBeNull();
  });

  it('answers platform once the platform issued the order\'s VAT invoice', async () => {
    const read = createVatInvoiceIssuerReader({ isPresent: () => true, invoices: { listForOrder: async () => of('proforma', 'invoice') } });
    await expect(read('order-1')).resolves.toBe('platform');
  });

  it('answers elsewhere for a VAT invoice imported from an ERP, and platform when the platform issued one too', async () => {
    const erpOnly = createVatInvoiceIssuerReader({ isPresent: () => true, invoices: { listForOrder: async () => [...of('proforma'), imported('invoice')] } });
    await expect(erpOnly('order-1')).resolves.toBe('elsewhere');
    const both = createVatInvoiceIssuerReader({ isPresent: () => true, invoices: { listForOrder: async () => [imported('invoice'), ...of('invoice')] } });
    await expect(both('order-1')).resolves.toBe('platform');
  });

  it('answers elsewhere, and never asks, while invoices is off', async () => {
    const listForOrder = vi.fn(async () => of('invoice'));
    const read = createVatInvoiceIssuerReader({ isPresent: () => false, invoices: { listForOrder } });
    await expect(read('order-1')).resolves.toBe('elsewhere');
    expect(listForOrder).not.toHaveBeenCalled();
  });
});
