import { describe, expect, it } from 'vitest';
import type { Invoice } from '../entities/invoice.entity.js';
import { toInvoiceRecord } from './invoice-read-port.js';

/**
 * Issue #2819 — `returns` makes a correction mandatory only after a VAT invoice
 * the platform issued: one imported from an ERP is corrected where it was
 * issued. The published record says which it is.
 */
describe('toInvoiceRecord', () => {
  const row = (origin: Invoice['origin']): Invoice =>
    ({
      id: 'inv-1',
      orderId: 'order-1',
      kind: 'invoice',
      number: 'FV/1',
      issuedAt: new Date('2026-12-01T10:00:00Z'),
      currency: 'PLN',
      total: '12.30',
      paidTotal: '0.00',
      status: 'ready',
      origin,
      createdAt: new Date('2026-12-01T10:00:00Z'),
      updatedAt: new Date('2026-12-01T10:00:00Z'),
    }) as Invoice;

  it('carries the origin of the document', () => {
    expect(toInvoiceRecord(row('platform')).origin).toBe('platform');
    expect(toInvoiceRecord(row('erp_import')).origin).toBe('erp_import');
  });
});
