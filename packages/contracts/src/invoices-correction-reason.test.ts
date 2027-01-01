import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  CORRECTION_CAUSES,
  CORRECTION_REASON_MAX_LENGTH,
  correctionCauseSchema,
  invoiceCorrectedEventSchema,
  invoiceDetailSchema,
  type CorrectionCause,
  type InvoiceCorrectedEvent,
  type InvoiceRecord,
} from './invoices.js';

/**
 * Issue #2820 — a corrective invoice states its reason as one document-level
 * text of at most 256 characters, and what caused it. Both are optional
 * additions to the read port's record, the `invoice.corrected.v1` payload and
 * the invoice detail: a payload or a record built before them is still valid.
 */
describe('correction reason and cause (#2820)', () => {
  it('names four causes', () => {
    expect(CORRECTION_CAUSES).toEqual(['return', 'complaint', 'refused_parcel', 'mixed']);
    expectTypeOf<CorrectionCause>().toEqualTypeOf<'return' | 'complaint' | 'refused_parcel' | 'mixed'>();
    expect(correctionCauseSchema.safeParse('price_change').success).toBe(false);
  });

  it('adds both to the read port record, optionally', () => {
    expectTypeOf<InvoiceRecord['correctionReason']>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<InvoiceRecord['correctionCause']>().toEqualTypeOf<CorrectionCause | null | undefined>();
  });

  it('adds both to the invoice.corrected.v1 payload, optionally, and keeps a payload without them valid', () => {
    expectTypeOf<InvoiceCorrectedEvent['correctionReason']>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<InvoiceCorrectedEvent['correctionCause']>().toEqualTypeOf<CorrectionCause | null | undefined>();
    const before = {
      invoiceId: '00000000-0000-4000-8000-000000000001',
      originalInvoiceId: '00000000-0000-4000-8000-000000000002',
      orderId: '00000000-0000-4000-8000-000000000003',
      salesChannelId: null,
    };
    expect(invoiceCorrectedEventSchema.safeParse(before).success).toBe(true);
    const after = { ...before, correctionReason: 'Zwrot towaru (zwrot RMA-1 z dnia 2026-12-11)', correctionCause: 'return' };
    expect(invoiceCorrectedEventSchema.parse(after)).toEqual(after);
    expect(invoiceCorrectedEventSchema.safeParse({ ...before, correctionReason: null, correctionCause: null }).success).toBe(true);
  });

  it('caps the reason at 256 characters', () => {
    expect(CORRECTION_REASON_MAX_LENGTH).toBe(256);
    const base = {
      invoiceId: '00000000-0000-4000-8000-000000000001',
      originalInvoiceId: null,
      orderId: '00000000-0000-4000-8000-000000000003',
      salesChannelId: null,
    };
    expect(invoiceCorrectedEventSchema.safeParse({ ...base, correctionReason: 'x'.repeat(256) }).success).toBe(true);
    expect(invoiceCorrectedEventSchema.safeParse({ ...base, correctionReason: 'x'.repeat(257) }).success).toBe(false);
  });

  it('adds both to the invoice detail, optionally', () => {
    expect(invoiceDetailSchema.shape.correctionReason.safeParse(undefined).success).toBe(true);
    expect(invoiceDetailSchema.shape.correctionCause.safeParse('mixed').success).toBe(true);
  });
});
