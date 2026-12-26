import { describe, expect, it } from 'vitest';
import { buildInvoiceLines, readModelVatSummary } from './invoice-line-builder.js';

describe('buildInvoiceLines — VAT summary & reconciliation', () => {
  it('computes gross from net per line and reconciles totals (single rate)', () => {
    const r = buildInvoiceLines([
      { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: 900, taxRate: 0.23, netValue: 900 },
      { name: 'B', unit: 'h', quantity: 26.5, unitNetPrice: 170, taxRate: 0.23, netValue: 4505 },
    ]);
    expect(r.netTotal).toBe('5405.00');
    expect(r.taxTotal).toBe('1243.15');
    expect(r.grossTotal).toBe('6648.15');
    // per-rate reconciliation: net + vat = gross
    for (const row of r.vatSummary) {
      expect(row.netTotal + row.vatAmount).toBeCloseTo(row.grossTotal, 2);
    }
    // Σ gross of rows = grand total
    const sumGross = r.vatSummary.reduce((s, x) => s + x.grossTotal, 0);
    expect(sumGross).toBeCloseTo(Number(r.grossTotal), 2);
  });

  it('groups multiple VAT rates into separate summary rows', () => {
    const r = buildInvoiceLines([
      { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: 100, taxRate: 0.23, netValue: 100 },
      { name: 'B', unit: 'szt.', quantity: 1, unitNetPrice: 100, taxRate: 0.08, netValue: 100 },
      { name: 'C', unit: 'szt.', quantity: 1, unitNetPrice: 50, taxRate: 0.23, netValue: 50 },
    ]);
    expect(r.vatSummary).toHaveLength(2);
    const r23 = r.vatSummary.find((x) => x.taxRate === 0.23);
    expect(r23?.netTotal).toBe(150);
    expect(r23?.vatAmount).toBeCloseTo(34.5, 2);
    expect(r.grossTotal).toBe('292.50');
  });

  it('assigns 1-based ordinals and snapshots line values', () => {
    const r = buildInvoiceLines([
      { name: 'X', unit: 'szt.', quantity: 2, unitNetPrice: 10, taxRate: 0.23, netValue: 20 },
    ]);
    expect(r.lines[0]?.ordinal).toBe(1);
    expect(r.lines[0]?.grossValue).toBeCloseTo(24.6, 2);
  });
});

/**
 * Issue #417 — a line's gross is `net × (1 + rate)` rounded half-up on the
 * exact decimal product (`specs/pricing/worked-examples.md` §10.17). The
 * builder rounded the double: 29.50 × 1.23 is 36.28499… in binary, so the
 * invoice read 36.28 where the order's buyer was charged 36.29.
 */
describe('buildInvoiceLines — exact decimal amounts (#417)', () => {
  it('gives 29.50 net at 23 % the gross 36.29, not the binary 36.28 (G1)', () => {
    const r = buildInvoiceLines([
      { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: 29.5, taxRate: 0.23, netValue: 29.5 },
    ]);
    expect(r.lines[0]?.grossValue).toBe(36.29);
    expect(r.vatSummary[0]?.vatAmount).toBe(6.79);
  });

  it('rounds a lone line gross half-up on the exact product (G1, G4 at 23 %, G2 at 5 %)', () => {
    const one = (net: string, rate: string) =>
      buildInvoiceLines([{ name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: net, taxRate: rate, netValue: net }]).lines[0]!.stored
        .grossValue;
    expect([one('29.50', '0.2300'), one('16.50', '0.2300'), one('4.30', '0.0500')]).toEqual(['36.29', '20.30', '4.52']);
  });

  it('takes two lines at one rate together: 29.50 + 16.50 at 23 % is 46.00 net, 10.58 VAT', () => {
    const r = buildInvoiceLines([
      { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: '29.50', taxRate: '0.2300', netValue: '29.50' },
      { name: 'B', unit: 'szt.', quantity: 1, unitNetPrice: '16.50', taxRate: '0.2300', netValue: '16.50' },
    ]);
    expect([r.netTotal, r.taxTotal, r.grossTotal]).toEqual(['46.00', '10.58', '56.58']);
    // Each line shows its own rounding (owner ruling of 2026-10-24): 36.29 and 20.30, 56.59 beside 56.58.
    expect(r.lines.map((l) => l.stored.grossValue)).toEqual(['36.29', '20.30']);
  });

  it('takes VAT per rate on each rate’s nets (V1)', () => {
    const r = buildInvoiceLines([
      { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: '29.50', taxRate: '0.2300', netValue: '29.50' },
      { name: 'B', unit: 'szt.', quantity: 1, unitNetPrice: '4.30', taxRate: '0.0500', netValue: '4.30' },
      { name: 'C', unit: 'szt.', quantity: 1, unitNetPrice: '10.00', taxRate: '0.0800', netValue: '10.00' },
    ]);
    expect(r.vatSummary).toEqual([
      { taxRate: 0.05, netTotal: 4.3, vatAmount: 0.22, grossTotal: 4.52 },
      { taxRate: 0.08, netTotal: 10, vatAmount: 0.8, grossTotal: 10.8 },
      { taxRate: 0.23, netTotal: 29.5, vatAmount: 6.79, grossTotal: 36.29 },
    ]);
    expect([r.netTotal, r.taxTotal, r.grossTotal]).toEqual(['43.80', '7.81', '51.61']);
  });

  it('sums many lines without a binary residue', () => {
    const r = buildInvoiceLines(
      Array.from({ length: 10 }, (_, i) => ({
        name: `L${i}`,
        unit: 'szt.',
        quantity: 1,
        unitNetPrice: '0.10',
        taxRate: '0',
        netValue: '0.10',
      })),
    );
    expect(r.netTotal).toBe('1.00');
    expect(r.grossTotal).toBe('1.00');
  });

  it('carries a negative discount line at 0 %', () => {
    const r = buildInvoiceLines([
      { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: '29.50', taxRate: '0.23', netValue: '29.50' },
      { name: 'Rabat', unit: 'usł.', quantity: 1, unitNetPrice: '-5.00', taxRate: 0, netValue: '-5.00' },
    ]);
    expect(r.grossTotal).toBe('31.29');
    expect(r.lines[1]?.stored).toEqual({ unitNetPrice: '-5.0000', taxRate: '0.0000', discountNet: '0.00', netValue: '-5.00', grossValue: '-5.00' });
  });
});

/**
 * Owner rulings of 2026-10-24 (issue #417): VAT per rate on the sum of the nets
 * at that rate, rounded once; gross = net + VAT. A line's gross is its own
 * rounding, informational, and may not add up to the total. The builder used to
 * round each line's gross and take a rate's VAT as Σ gross − Σ net.
 */
describe('buildInvoiceLines — VAT per rate on the sum of the nets (owner ruling)', () => {
  it('takes three 0.02 lines at 23 % to 0.01 VAT, not the per-line 0.00', () => {
    const line = { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: '0.02', taxRate: '0.2300', netValue: '0.02' };
    const r = buildInvoiceLines([line, line, line]);
    expect(r.vatSummary).toEqual([{ taxRate: 0.23, netTotal: 0.06, vatAmount: 0.01, grossTotal: 0.07 }]);
    expect([r.netTotal, r.taxTotal, r.grossTotal]).toEqual(['0.06', '0.01', '0.07']);
    // Each line its own 0.0246 → 0.02; the lines add up to 0.06 beside a 0.07 total.
    expect(r.lines.map((l) => l.stored.grossValue)).toEqual(['0.02', '0.02', '0.02']);
  });

  it('shows each line its own gross, which may not add up to the total (owner ruling)', () => {
    const r = buildInvoiceLines([
      { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: '9.05', taxRate: '0.08', netValue: '9.05' },
      { name: 'B', unit: 'szt.', quantity: 1, unitNetPrice: '9.05', taxRate: '0.08', netValue: '9.05' },
      { name: 'C', unit: 'szt.', quantity: 1, unitNetPrice: '9.05', taxRate: '0.08', netValue: '9.05' },
    ]);
    expect(r.grossTotal).toBe('29.32');
    expect(r.lines.map((l) => l.stored.grossValue)).toEqual(['9.77', '9.77', '9.77']);
  });
});

describe('readModelVatSummary — decided by the stored summary, not guessed (review of PR #423)', () => {
  it('shows the per-rate summary an invoice was issued with, whatever its line grosses add up to', () => {
    // Three 0.02 lines at 23 %: each line shows its own 0.02, the rate's VAT is 0.01.
    const line = { taxRate: '0.2300', netValue: '0.02', grossValue: '0.02' };
    const stored = [{ taxRate: '0.2300', netTotal: '0.06', vatAmount: '0.01', grossTotal: '0.07' }];
    expect(readModelVatSummary([line, line, line], stored)).toEqual([
      { taxRate: 0.23, netTotal: 0.06, vatAmount: 0.01, grossTotal: 0.07 },
    ]);
  });

  it('shows an invoice issued before the per-rate method from its stored lines, as it was issued', () => {
    const line = { taxRate: '0.2300', netValue: '0.02', grossValue: '0.02' };
    expect(readModelVatSummary([line, line, line], null)).toEqual([
      { taxRate: 0.23, netTotal: 0.06, vatAmount: 0, grossTotal: 0.06 },
    ]);
  });
});

/**
 * Issue #904 (Phase A) — a line says what it is (`invoice_lines.line_kind`).
 * Once a charge can sit at 23 % beside the goods, "no `orderItemId`" no longer
 * tells a charge from a goods line at the same rate; the kind is written for
 * every new line, 0 % charges included, and is `null` only where nobody said.
 */
describe('buildInvoiceLines — line kinds (#904)', () => {
  it('carries each raw line’s kind, and null where none was given', () => {
    const r = buildInvoiceLines([
      { name: 'A', unit: 'szt.', quantity: 1, unitNetPrice: 100, taxRate: 0.23, netValue: 100, orderItemId: 'i1', lineKind: 'goods' },
      { name: 'Dostawa', unit: 'usł.', quantity: 1, unitNetPrice: 15.99, taxRate: 0, netValue: 15.99, lineKind: 'delivery' },
      { name: 'Opłata', unit: 'usł.', quantity: 1, unitNetPrice: 2.5, taxRate: 0, netValue: 2.5, lineKind: 'payment_surcharge' },
      { name: 'Rabat', unit: 'usł.', quantity: 1, unitNetPrice: -5, taxRate: 0, netValue: -5, lineKind: 'discount' },
      { name: 'X', unit: 'szt.', quantity: 1, unitNetPrice: 1, taxRate: 0.23, netValue: 1 },
    ]);
    expect(r.lines.map((l) => l.lineKind)).toEqual(['goods', 'delivery', 'payment_surcharge', 'discount', null]);
  });
});

describe('a rate with only the delivery and the surcharge left (#3406)', () => {
  const charge = (net: string, chargedGross: string, lineKind: 'delivery' | 'payment_surcharge') => ({
    name: lineKind, unit: 'usl', quantity: 1, unitNetPrice: net, taxRate: '0.23', netValue: net, chargedGross, lineKind,
  });

  it('keeps on each line what was charged, so a correction can credit all of it', () => {
    // 2.04 net rounds to 2.51 on its own, 2.03 to 2.50: the other way round from what was charged.
    const built = buildInvoiceLines([charge('2.04', '2.50', 'delivery'), charge('2.03', '2.51', 'payment_surcharge')]);
    expect(built.lines.map((l) => l.stored.grossValue)).toEqual(['2.50', '2.51']);
    expect(built.grossTotal).toBe('5.01');
  });

  it('leaves a charge beside paid goods its own rounding', () => {
    const goods = { name: 'a', unit: 'szt', quantity: 1, unitNetPrice: '10.00', taxRate: '0.23', netValue: '10.00', orderItemId: 'a' };
    const built = buildInvoiceLines([goods, charge('2.04', '2.50', 'delivery')]);
    expect(built.lines[1]!.stored.grossValue).toBe('2.51');
  });

  it('counts the VAT from the gross, 5.27 as 4.28 net and 0.99, beside another rate that counts from the net', () => {
    const goods = { name: 'a', unit: 'szt', quantity: 1, unitNetPrice: '20.00', taxRate: '0.05', netValue: '20.00', orderItemId: 'a' };
    const free = { name: 'b', unit: 'szt', quantity: 1, unitNetPrice: '9.00', taxRate: '0.23', netValue: '0.00', orderItemId: 'b' };
    const built = buildInvoiceLines([goods, free, charge('4.28', '5.27', 'delivery')]);
    expect(built.storedVatSummary).toEqual([
      { taxRate: '0.05', netTotal: '20.00', vatAmount: '1.00', grossTotal: '21.00' },
      { taxRate: '0.23', netTotal: '4.28', vatAmount: '0.99', grossTotal: '5.27' },
    ]);
    expect([built.netTotal, built.taxTotal, built.grossTotal]).toEqual(['24.28', '1.99', '26.27']);
    // What a reader is handed is what was stored; the net times the rate would be 0.98.
    expect(readModelVatSummary([], built.storedVatSummary)).toEqual(built.vatSummary);
  });

  it('counts the whole rate from the net as soon as a paid product stands there', () => {
    const goods = { name: 'a', unit: 'szt', quantity: 1, unitNetPrice: '0.01', taxRate: '0.23', netValue: '0.01', orderItemId: 'a' };
    const [row] = buildInvoiceLines([goods, charge('4.28', '5.27', 'delivery')]).storedVatSummary;
    expect(row).toEqual({ taxRate: '0.23', netTotal: '4.29', vatAmount: '0.99', grossTotal: '5.28' });
    // 4.27 net: 0.98 by the net, whatever was charged for the delivery.
    const [other] = buildInvoiceLines([{ ...goods }, charge('4.26', '5.25', 'delivery')]).storedVatSummary;
    expect(other).toMatchObject({ netTotal: '4.27', vatAmount: '0.98' });
  });

  it('counts an amount withheld on a return from the net, alone or beside the delivery', () => {
    const withheld = { name: 'r', unit: 'usl', quantity: 1, unitNetPrice: '4.28', taxRate: '0.23', netValue: '4.28', lineKind: 'retained' as const };
    expect(buildInvoiceLines([withheld]).storedVatSummary[0]).toMatchObject({ netTotal: '4.28', vatAmount: '0.98', grossTotal: '5.26' });
    const both = buildInvoiceLines([{ ...withheld, netValue: '0.82', unitNetPrice: '0.82' }, charge('4.28', '5.27', 'delivery')]);
    expect(both.storedVatSummary[0]).toMatchObject({ netTotal: '5.10', vatAmount: '1.17', grossTotal: '6.27' });
  });

  it('shows a document already issued as it was stored', () => {
    const stored = [{ taxRate: '0.23', netTotal: '4.28', vatAmount: '0.98', grossTotal: '5.26' }];
    const line = { taxRate: '0.2300', netValue: '4.28', grossValue: '5.26' };
    expect(readModelVatSummary([line], stored)).toEqual([{ taxRate: 0.23, netTotal: 4.28, vatAmount: 0.98, grossTotal: 5.26 }]);
  });
});
