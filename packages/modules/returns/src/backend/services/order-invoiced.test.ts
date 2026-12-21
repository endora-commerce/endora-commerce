import { describe, expect, it, vi } from 'vitest';
import type { InvoiceRecord } from '@endora-commerce/contracts';
import { createAwaitingFirstInvoiceReader, createFirstInvoiceIssuedReader } from './order-invoiced.js';

const of = (...kinds: Array<InvoiceRecord['kind']>): InvoiceRecord[] =>
  kinds.map((kind, i) => ({ id: `inv-${i}`, kind }) as InvoiceRecord);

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
 * Issue #2787 (coordinator's ruling) — a refused parcel settled after the first
 * VAT invoice the platform issued must have its correction. With `invoices` off
 * nothing can say, so it is not mandatory and the operator's choice stands.
 */
describe('createFirstInvoiceIssuedReader', () => {
  it('answers false while the order has no VAT invoice, a proforma notwithstanding', async () => {
    const read = createFirstInvoiceIssuedReader({ isPresent: () => true, invoices: { listForOrder: async () => of('proforma') } });
    await expect(read('order-1')).resolves.toBe(false);
  });

  it('answers true once the platform issued the order\'s VAT invoice', async () => {
    const read = createFirstInvoiceIssuedReader({ isPresent: () => true, invoices: { listForOrder: async () => of('proforma', 'invoice') } });
    await expect(read('order-1')).resolves.toBe(true);
  });

  it('answers false, and never asks, while invoices is off', async () => {
    const listForOrder = vi.fn(async () => of('invoice'));
    const read = createFirstInvoiceIssuedReader({ isPresent: () => false, invoices: { listForOrder } });
    await expect(read('order-1')).resolves.toBe(false);
    expect(listForOrder).not.toHaveBeenCalled();
  });
});
