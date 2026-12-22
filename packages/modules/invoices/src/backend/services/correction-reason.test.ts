import { describe, expect, it } from 'vitest';
import type { CorrectiveInvoiceInput } from '@endora-commerce/contracts';
import { correctionCauseOf, joinCorrectionReasons, reasonWithoutProduct, PRODUCT_SLOT } from './correction-reason.js';

/**
 * Issue #2820 — a correction's document-level reason is its line reasons
 * without the product: one case gives its own, several are joined with "; "
 * and cut on a whole-case boundary with "…" so the text never exceeds 256
 * characters, the length a structured e-invoice carries it in.
 */
describe('reasonWithoutProduct (#2820)', () => {
  it('drops the product the line template ends with', () => {
    expect(reasonWithoutProduct(`Zwrot towaru (zwrot RMA-1 z dnia 2026-12-11): ${PRODUCT_SLOT}`)).toBe(
      'Zwrot towaru (zwrot RMA-1 z dnia 2026-12-11)',
    );
    expect(reasonWithoutProduct(`Uznana reklamacja (RMA-1 uzgodniona 2026-12-10) – obniżka ceny: ${PRODUCT_SLOT}`)).toBe(
      'Uznana reklamacja (RMA-1 uzgodniona 2026-12-10) – obniżka ceny',
    );
  });

  it('drops a product a translation placed elsewhere', () => {
    expect(reasonWithoutProduct(`${PRODUCT_SLOT} — returned (return RMA-1)`)).toBe('— returned (return RMA-1)');
  });
});

describe('joinCorrectionReasons (#2820)', () => {
  it('is null with nothing to name', () => {
    expect(joinCorrectionReasons([])).toBeNull();
    expect(joinCorrectionReasons(['', '  '])).toBeNull();
  });

  it('gives one case its own reason, once however many lines state it', () => {
    expect(joinCorrectionReasons(['Zwrot towaru (zwrot RMA-1 z dnia 2026-12-11)', 'Zwrot towaru (zwrot RMA-1 z dnia 2026-12-11)'])).toBe(
      'Zwrot towaru (zwrot RMA-1 z dnia 2026-12-11)',
    );
  });

  it('joins several with "; "', () => {
    expect(joinCorrectionReasons(['A (1)', 'B (2)', 'A (1)', 'C (3)'])).toBe('A (1); B (2); C (3)');
  });

  it('cuts on a whole-case boundary with "…", never above 256 characters', () => {
    const cases = Array.from({ length: 8 }, (_, i) => `Zwrot towaru (zwrot RMA-2026-000${i} z dnia 2026-12-1${i}; potrącono 2,00 PLN brutto)`);
    const reason = joinCorrectionReasons(cases)!;
    expect(reason.length).toBeLessThanOrEqual(256);
    expect(reason.endsWith('; …')).toBe(true);
    const kept = reason.slice(0, -'; …'.length).split('; ');
    // Every kept case is whole, in order, and as many as fit.
    expect(kept.length).toBeGreaterThan(0);
    expect(reason.slice(0, -'; …'.length)).toBe(cases.slice(0, kept.length / 2).join('; '));
    expect(`${cases.slice(0, kept.length / 2 + 1).join('; ')}; …`.length).toBeGreaterThan(256);
  });

  it('keeps a joined text of exactly 256 characters whole', () => {
    const a = 'a'.repeat(127);
    const b = 'b'.repeat(127);
    expect(joinCorrectionReasons([a, b])).toBe(`${a}; ${b}`);
    expect(joinCorrectionReasons([a, b])!.length).toBe(256);
  });

  it('keeps a first reason that fits whole, even when another one follows', () => {
    for (const length of [254, 255, 256]) {
      expect(joinCorrectionReasons(['a'.repeat(length), 'b'])).toBe('a'.repeat(length));
    }
  });

  it('shortens a reason that has shorter forms before dropping anything, keeping what each form keeps', () => {
    const complaints = Array.from({ length: 6 }, (_, i) => `RMA-2026-00${10 + i} uzgodniona 2026-12-0${i + 1}`);
    const form = (k: number) =>
      `Zwrot towaru po reklamacji (reklamacja ${k === complaints.length ? complaints.join(', ') : [...complaints.slice(0, k), '…'].join(', ')}; zwrot RMA-2026-0099 z dnia 2026-12-11)`;
    const forms = Array.from({ length: complaints.length + 1 }, (_, i) => form(complaints.length - i));
    expect(forms[0]!.length).toBeGreaterThan(256);
    const reason = joinCorrectionReasons([forms, 'Zwrot towaru (zwrot RMA-2026-0099 z dnia 2026-12-11)'])!;
    expect(reason.length).toBeLessThanOrEqual(256);
    // The return and its day are always kept; complaints go first, then whole reasons.
    expect(reason).toContain('zwrot RMA-2026-0099 z dnia 2026-12-11)');
    expect(reason).toContain(', …;');
    expect(reason.startsWith('Zwrot towaru po reklamacji (reklamacja RMA-2026-0010 uzgodniona 2026-12-01')).toBe(true);
    expect(forms).toContain(reason.split('; Zwrot towaru (')[0]);
  });

  it('cuts a single case longer than 256 characters inside it, with "…"', () => {
    const reason = joinCorrectionReasons(['x'.repeat(300), 'y'])!;
    expect(reason).toBe(`${'x'.repeat(255)}…`);
  });
});

describe('correctionCauseOf (#2820)', () => {
  const base: CorrectiveInvoiceInput = { orderId: 'o', lines: [], total: 0, currency: 'PLN' };
  const returned = { orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 1, basis: 'returned_goods' as const };
  const reduced = { ...returned, basis: 'price_reduction' as const };

  it('names a return, a complaint and a refused parcel', () => {
    expect(correctionCauseOf({ ...base, lines: [returned] })).toBe('return');
    const { basis: _omitted, ...unstated } = returned;
    expect(correctionCauseOf({ ...base, lines: [unstated] })).toBe('return');
    expect(correctionCauseOf({ ...base, lines: [], charges: { delivery: 10 } })).toBe('return');
    expect(correctionCauseOf({ ...base, lines: [reduced] })).toBe('complaint');
    expect(correctionCauseOf({ ...base, lines: [returned], deliveryRefused: true })).toBe('refused_parcel');
  });

  it('names a correction of more than one cause mixed', () => {
    expect(correctionCauseOf({ ...base, lines: [returned, reduced] })).toBe('mixed');
    expect(correctionCauseOf({ ...base, lines: [{ ...returned, includedComplaints: [{ agreedOn: '2026-12-01' }] }] })).toBe('mixed');
    expect(correctionCauseOf({ ...base, lines: [returned, reduced], deliveryRefused: true })).toBe('mixed');
  });
});
