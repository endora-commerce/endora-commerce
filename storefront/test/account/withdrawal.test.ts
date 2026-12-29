import { describe, expect, it } from 'vitest';
import type { WithdrawalAvailability } from '@endora-commerce/contracts';
import {
  chosenLines,
  decodeWithdrawalDraft,
  encodeWithdrawalDraft,
  isPastStatutoryPeriod,
  runningShopPeriod,
  withdrawalDate,
  withdrawalDraftOf,
  withdrawalEntry,
  withdrawalRequestOf,
} from '../../lib/returns/withdrawal';

/** Issue #905 — the pure half of the withdrawal pages. */
const ORDER = '0f0e0d0c-0b0a-4908-8706-050403020100';
const KEY = '9b2d3c4e-5f60-4718-8a9b-0c1d2e3f4a5b';
const id = (n: number): string => `${n.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`;
const line = (n: number, left = 2, returnable = true): WithdrawalAvailability['lines'][number] => ({
  orderItemId: id(n), productId: id(1000 + n), name: `Product ${n}`, purchasedQty: 2,
  remainingReturnableQty: left, paidUnitAmount: 10, currency: 'PLN', returnable,
});
const formOf = (fields: Record<string, string>): FormData => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
};
const BASE = { consumerName: ' Ewa Żółć ', confirmationEmail: 'ewa@example.com' };

describe('withdrawalEntry', () => {
  it.each([
    [`/orders/${ORDER}/withdraw`, `/orders/${ORDER}/withdraw`],
    [`/orders/${ORDER}/withdraw/review`, `/orders/${ORDER}/withdraw`],
    ['/withdraw', '/withdraw'],
    [`/orders/${ORDER}`, null],
    ['/orders/nonsense/withdraw', null],
    [null, null],
  ])('%s → %s', (pathname, expected) => expect(withdrawalEntry(pathname)).toBe(expected));
});

describe('withdrawalDraftOf and withdrawalRequestOf', () => {
  it('reads the whole order without its lines', () => {
    const read = withdrawalRequestOf(withdrawalDraftOf(formOf({ ...BASE, [`include_${id(1)}`]: 'on' }), KEY));
    expect(read).toEqual({
      body: { submissionId: KEY, consumerName: 'Ewa Żółć', confirmationEmail: 'ewa@example.com', scope: 'whole_order', confirm: true },
    });
  });

  it('reads the ticked lines, each quantity a whole number from 1 up', () => {
    const draft = withdrawalDraftOf(
      formOf({ ...BASE, scope: 'lines', [`include_${id(1)}`]: 'on', [`qty_${id(1)}`]: '2.7', [`include_${id(2)}`]: 'on', [`qty_${id(2)}`]: 'x', [`qty_${id(3)}`]: '1' }),
      KEY,
    );
    expect(draft.lines).toEqual([{ orderItemId: id(1), quantity: 2 }, { orderItemId: id(2), quantity: 1 }]);
  });

  it('names the fields that hold it back', () => {
    expect(withdrawalRequestOf(withdrawalDraftOf(formOf({ consumerName: ' ', confirmationEmail: 'x', scope: 'whole_order' }), KEY))).toEqual({
      errors: ['consumerName', 'confirmationEmail'],
    });
    expect(withdrawalRequestOf(withdrawalDraftOf(formOf({ ...BASE, scope: 'lines' }), KEY))).toEqual({ errors: ['lines'] });
  });

  it('never refuses for the account number, however wrong, and sends the consent only when ticked', () => {
    const long = withdrawalRequestOf(withdrawalDraftOf(formOf({ ...BASE, accountNumber: '9'.repeat(5000) }), KEY));
    expect('body' in long && long.body.refund?.accountNumber?.startsWith('999')).toBe(true);
    expect('body' in long && long.body.refund).not.toHaveProperty('transferConsent');
    const ticked = withdrawalRequestOf(withdrawalDraftOf(formOf({ ...BASE, transferConsent: 'on' }), KEY));
    expect('body' in ticked && ticked.body.refund).toEqual({ transferConsent: true });
  });
});

describe('the draft cookie', () => {
  const availability = { lines: Array.from({ length: 200 }, (_, n) => line(n)) };
  const draft = (count: number) => ({
    ...withdrawalDraftOf(formOf({ ...BASE, scope: 'lines' }), KEY),
    lines: availability.lines.slice(0, count).map((l) => ({ orderItemId: l.orderItemId, quantity: 2 })),
    errors: ['failed'],
  });

  it('brings the answers back', () => {
    expect(decodeWithdrawalDraft(encodeWithdrawalDraft(draft(150))!, availability)).toEqual(draft(150));
  });

  it('says when it does not fit instead of dropping products', () => {
    const wide = { ...draft(200), consumerName: 'Ż'.repeat(200), confirmationEmail: `${'a'.repeat(300)}@example.com` };
    expect(encodeWithdrawalDraft(wide)).toBeNull();
  });

  describe('of an order of 1,000 lines (issue #943)', () => {
    const large = { lines: Array.from({ length: 1001 }, (_, n) => line(n, 3)) };
    const many = {
      ...draft(0),
      lines: large.lines.slice(0, 1000).map((l, n) => ({ orderItemId: l.orderItemId, quantity: n === 7 ? 999_999 : 1 + (n % 3) })),
    };

    it('does not fit by the ids of the lines, and fits by their place in the order', () => {
      expect(encodeWithdrawalDraft(many)).toBeNull();
      const raw = encodeWithdrawalDraft(many, large);
      expect(raw!.length).toBeLessThanOrEqual(3700);
      expect(decodeWithdrawalDraft(raw!, large)).toEqual(many);
    });

    it('brings no line back once the lines of the order are other ones', () => {
      const raw = encodeWithdrawalDraft(many, large)!;
      const changed = { lines: [line(5000, 3), ...large.lines.slice(1)] };
      expect(decodeWithdrawalDraft(raw, changed)).toEqual({ ...many, lines: [] });
    });

    it('still says when even that does not fit', () => {
      const huge = { ...many, lines: many.lines.map((l) => ({ ...l, quantity: 999_999 })) };
      expect(encodeWithdrawalDraft(huge, large)).toBeNull();
    });
  });

  it('is nothing when it cannot be read', () => {
    for (const raw of [undefined, '', 'x', '%%%.1']) expect(decodeWithdrawalDraft(raw, availability)).toBeNull();
  });
});

describe('what is withdrawn from', () => {
  const availability = { lines: [line(1), line(2, 0), line(3, 2, false), line(4, 1)] };
  const draft = withdrawalDraftOf(formOf(BASE), KEY);

  it('is every line still open, for the whole order', () => {
    expect(chosenLines(draft, availability).map((c) => [c.line.name, c.quantity])).toEqual([['Product 1', 2], ['Product 4', 1]]);
  });

  it('is no more than is left, and no closed line', () => {
    const lines = [1, 2, 3, 4].map((n) => ({ orderItemId: id(n), quantity: 9 }));
    expect(chosenLines({ ...draft, scope: 'lines', lines }, availability).map((c) => c.quantity)).toEqual([2, 1]);
  });
});

describe('dates', () => {
  it('are shown in the zone the shop counts in', () => {
    expect(withdrawalDate('2026-12-27T23:30:00.000Z', 'en-US', 'Europe/Warsaw')).toBe('December 28, 2026');
  });
  it('tell the days of grace from the period', () => {
    const now = new Date('2026-12-27T12:00:00Z');
    expect(isPastStatutoryPeriod({ periodEndsAt: '2026-12-26T22:59:59.999Z' }, now)).toBe(true);
    expect(isPastStatutoryPeriod({ periodEndsAt: '2026-12-28T22:59:59.999Z' }, now)).toBe(false);
    expect(isPastStatutoryPeriod({ periodEndsAt: null }, now)).toBe(false);
  });

  it('calls nobody late while the shop\u2019s own longer period runs', () => {
    const now = new Date('2026-12-27T00:00:00Z');
    const ended = '2026-12-26T22:59:59.999Z';
    const longer = '2027-01-11T22:59:59.999Z';
    expect(runningShopPeriod({ periodEndsAt: ended, shopPeriodEndsAt: longer }, now)).toBe(longer);
    expect(runningShopPeriod({ periodEndsAt: ended, shopPeriodEndsAt: null }, now)).toBeNull();
    expect(runningShopPeriod({ periodEndsAt: '2026-12-20T22:59:59.999Z', shopPeriodEndsAt: ended }, now)).toBeNull();
    // The statutory period still runs: its end is the one to show.
    expect(runningShopPeriod({ periodEndsAt: '2026-12-28T22:59:59.999Z', shopPeriodEndsAt: longer }, now)).toBeNull();
  });
});
