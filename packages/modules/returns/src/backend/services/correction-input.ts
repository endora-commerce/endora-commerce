import { compareDecimals } from '@endora-commerce/contracts';
import type { CorrectiveInvoiceInput } from '@endora-commerce/contracts';
import { calendarDay } from '../domain/withdrawal-period.js';

/** The case a correction is asked for. */
export interface CorrectionInputCase {
  id: string;
  kind: 'return' | 'complaint';
  orderId: string;
  currency: string;
  rmaNumber?: string | null;
}

/** One line of the case, at the amount the settlement approved. */
export interface CorrectionInputLine {
  orderItemId: string;
  productName: string;
  quantity: number;
  /** The approved amount, gross. */
  amount: number;
  /** The order-level discount the line carries back, as `returnedLineDiscount` gives it. Ignored for a complaint. */
  discount: string;
}

/**
 * The correction a settled case asks for (issues #417, #885, #876), built in
 * one place (issue #2754): the settlement of a case after the order's first
 * VAT invoice, and the correction issued straight after that invoice for a
 * complaint settled before it, ask for the same document.
 *
 * A complaint settled with money is a price reduction of goods the buyer
 * keeps (issue #885, product-owner ruling of 2026-11-07): it credits no
 * quantity and carries no discount, because the discount stays with the kept
 * goods, and its label names the case and the date the reduction was agreed
 * (`agreedAt`, the day the case was settled, as a calendar day in the shop's
 * `returns.time_zone`: a complaint settled at 00:30 on the 1st in Warsaw was
 * agreed on the 1st, not on the last day of the month before). A return credits the goods
 * with the order-level discount they carry back, and the charges a consumer's
 * completing withdrawal refunds.
 *
 * One correction per return case, however often it is asked for: the case id
 * is the idempotency key (D-91). Not per order: a second partial return
 * against the same order is a different case and gets its own document.
 */
export function buildCorrectionInput(input: {
  rc: CorrectionInputCase;
  lines: readonly CorrectionInputLine[];
  total: number;
  deliveryRefund: string;
  surchargeRefund: string;
  agreedAt: Date;
  /** The shop's `returns.time_zone` for the case's sales channel. */
  timeZone: string;
}): CorrectiveInvoiceInput {
  const priceReduction = input.rc.kind === 'complaint';
  const delivery = compareDecimals(input.deliveryRefund, 0) > 0;
  const surcharge = compareDecimals(input.surchargeRefund, 0) > 0;
  return {
    orderId: input.rc.orderId,
    lines: input.lines.map((l) => {
      // The order item is what ties this credit to the invoice line it
      // corrects, so the correction can mirror that line's VAT rate.
      const line = { orderItemId: l.orderItemId, productName: l.productName, quantity: l.quantity, amount: l.amount };
      if (priceReduction) return { ...line, basis: 'price_reduction' as const };
      return {
        ...line,
        basis: 'returned_goods' as const,
        // The order-level discount the returned goods carry back (issue #417).
        ...(compareDecimals(l.discount, 0) > 0 ? { discount: Number(l.discount) } : {}),
      };
    }),
    total: input.total,
    currency: input.rc.currency,
    idempotencyKey: input.rc.id,
    // The case and the date a price-reduction line names (issues #885, #2754).
    ...(priceReduction && input.rc.rmaNumber ? { caseReference: input.rc.rmaNumber } : {}),
    ...(priceReduction ? { reductionAgreedOn: isoDay(input.agreedAt, input.timeZone) } : {}),
    // Issue #876 — the charges a consumer's completing withdrawal refunds,
    // credited on the invoice's delivery and surcharge lines.
    ...(delivery || surcharge
      ? {
          charges: {
            ...(delivery ? { delivery: Number(input.deliveryRefund) } : {}),
            ...(surcharge ? { surcharge: Number(input.surchargeRefund) } : {}),
          },
        }
      : {}),
  };
}

/** `YYYY-MM-DD` of the calendar day `at` falls on in `timeZone`. */
function isoDay(at: Date, timeZone: string): string {
  const d = calendarDay(at, timeZone);
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  return `${pad(d.year, 4)}-${pad(d.month, 2)}-${pad(d.day, 2)}`;
}
