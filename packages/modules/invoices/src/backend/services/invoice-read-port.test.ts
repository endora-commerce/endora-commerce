import { describe, expect, it } from 'vitest';
import { Invoice } from '../entities/invoice.entity.js';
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

/**
 * Issue #2820 — the read port carries a correction's reason and cause, and a
 * correction issued before 0.117.0, which stored neither, reads `null` for both.
 */
describe('toInvoiceRecord — correction reason and cause (#2820)', () => {
  const invoice = (extra: Partial<Invoice> = {}): Invoice =>
    Object.assign(new Invoice(), {
      kind: 'correction',
      number: 'KOR/1/2026',
      currency: 'PLN',
      total: '12.32',
      originalInvoiceId: '00000000-0000-4000-8000-000000000001',
      ...extra,
    });

  it('carries both', () => {
    const record = toInvoiceRecord(
      invoice({ correctionReason: 'Zwrot towaru (zwrot RMA-1 z dnia 2026-12-11)', correctionCause: 'return' }),
    );
    expect(record.correctionReason).toBe('Zwrot towaru (zwrot RMA-1 z dnia 2026-12-11)');
    expect(record.correctionCause).toBe('return');
  });

  it('reads null for a correction that stored neither', () => {
    const record = toInvoiceRecord(invoice());
    expect(record.correctionReason).toBeNull();
    expect(record.correctionCause).toBeNull();
  });
});
