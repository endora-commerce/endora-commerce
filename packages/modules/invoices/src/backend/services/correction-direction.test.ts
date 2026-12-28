import { describe, expect, it } from 'vitest';
import type { Invoice } from '../entities/invoice.entity.js';
import { NEW_CORRECTION_WORDING, correctionWordingOf, reductionAmountOf } from './correction-direction.js';

/** Issue #3282 — which corrections lower the amount, and which print the reduction wording. */
const row = (over: Partial<Invoice>): Invoice =>
  ({ kind: 'correction', origin: 'platform', total: '71.98', correctionWording: null, ...over }) as Invoice;

describe('correction direction', () => {
  it('reads a correction the platform issued as a reduction, stored positive', () => {
    expect(reductionAmountOf(row({}))).toBe('71.98');
  });

  it('reads an imported correction by its sign', () => {
    expect(reductionAmountOf(row({ origin: 'erp_import', total: '-71.98' }))).toBe('71.98');
    expect(reductionAmountOf(row({ origin: 'erp_import', total: '71.98' }))).toBeNull();
    expect(reductionAmountOf(row({ origin: 'erp_import', total: '0.00' }))).toBeNull();
  });

  it('reads no other document as one', () => {
    expect(reductionAmountOf(row({ kind: 'invoice' }))).toBeNull();
    expect(reductionAmountOf(row({ kind: 'invoice', origin: 'erp_import', total: '-5.00' }))).toBeNull();
  });

  it('prints the wording only where the row was issued with it', () => {
    expect(correctionWordingOf(row({ correctionWording: NEW_CORRECTION_WORDING }))).toBe('reduction');
    expect(correctionWordingOf(row({}))).toBeNull();
    expect(correctionWordingOf(row({ kind: 'invoice' }))).toBeNull();
  });
});
