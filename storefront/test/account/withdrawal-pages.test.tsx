import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import type { WithdrawalAvailability } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';
import { encodeWithdrawalDraft, type WithdrawalDraft } from '../../lib/returns/withdrawal';

/** Issue #905 — the pages of the withdrawal function: the form, its review, the receipt. */
const reads = vi.hoisted(() => ({ availability: vi.fn(), getMyReturn: vi.fn() }));
let session: string | null;
let cookie: string | undefined;
let locale: string;
vi.mock('../../lib/api/returns', () => ({ getWithdrawalAvailability: reads.availability, getMyReturn: reads.getMyReturn }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => session }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => (cookie ? { value: cookie } : undefined) }), headers: async () => new Headers() }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock('../../lib/i18n/localized-link', () => ({
  LocalizedLink: ({ children, ...rest }: { children: ReactNode }) => <a {...rest}>{children}</a>,
  LocalizedForm: ({ children, ...rest }: { children: ReactNode }) => <form {...rest}>{children}</form>,
}));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale, ctx: { locale } }) }));

const shop = vi.hoisted(() => ({ getShopInfo: vi.fn() }));
vi.mock('../../lib/api/shop', () => shop);

const ORDER = '0f0e0d0c-0b0a-4908-8706-050403020100';
const CASE = '7c3d0e22-2222-4222-8222-222222222222';
const ITEM = '00000001-1111-4111-8111-111111111111';
const OTHER = '00000002-1111-4111-8111-111111111111';
const KEY = '9b2d3c4e-5f60-4718-8a9b-0c1d2e3f4a5b';
const lineOf = (orderItemId: string, name: string, left: number) => ({
  orderItemId, productId: ORDER, name, purchasedQty: 2, remainingReturnableQty: left, paidUnitAmount: 10, currency: 'PLN', returnable: true,
});
const AVAILABLE: WithdrawalAvailability = {
  available: true,
  periodStartsAt: '2999-01-01T00:00:00.000Z',
  periodEndsAt: '2999-01-15T22:59:59.999Z',
  shopPeriodEndsAt: null,
  availableUntil: '2999-01-22T22:59:59.999Z',
  timeZone: 'Europe/Warsaw',
  prefill: { consumerName: 'Ewa Nowak', confirmationEmail: 'ewa@example.com', orderNumber: 'ZAM-7' },
  refundDetails: 'none',
  lines: [lineOf(ITEM, 'Drill', 2), lineOf(OTHER, 'Bits', 1)],
};
const DRAFT: WithdrawalDraft = {
  submissionId: KEY, consumerName: 'Ewa Nowak', confirmationEmail: 'ewa@example.com', scope: 'lines',
  lines: [{ orderItemId: ITEM, quantity: 1 }], accountNumber: '', transferConsent: false, errors: [],
};
const available = (over: Partial<WithdrawalAvailability> = {}) => reads.availability.mockResolvedValue({ ...AVAILABLE, ...over });
const drafted = (over: Partial<WithdrawalDraft> = {}) => { cookie = encodeWithdrawalDraft({ ...DRAFT, ...over })!; };
const text = (html: string) => html.replaceAll('<!-- -->', '');
const params = Promise.resolve({ id: ORDER });

const form = async () => text(renderToString(await (await import('../../app/(account)/orders/[id]/withdraw/page')).default({ params })));
const review = async () => text(renderToString(await (await import('../../app/(account)/orders/[id]/withdraw/review/page')).default({ params })));
const received = async () =>
  text(renderToString(await (await import('../../app/(account)/orders/[id]/withdraw/received/page')).default({ params, searchParams: Promise.resolve({ case: CASE }) })));

beforeEach(() => {
  shop.getShopInfo.mockReset().mockResolvedValue({ supportEmail: 'help@shop.example', contactEmail: 'office@shop.example', phone: '+48 22 000 00 00' });
  session = 'sess-1';
  cookie = undefined;
  locale = 'en-US';
  available();
  reads.getMyReturn.mockReset();
});

describe('the form', () => {
  it('starts with what the shop knows, the whole order, and says until when', async () => {
    const html = await form();
    expect(html).toContain('ZAM-7');
    expect(html).toContain('You have until January 15, 2999, counted from the day we completed the order. If you received the goods later, you have longer: contact us.');
    expect(html).toContain('value="Ewa Nowak"');
    expect(html).toMatch(/value="whole_order"[^>]*checked|checked[^>]*value="whole_order"/);
    expect(html).toContain(`action="/orders/${ORDER}/withdraw/submit"`);
    expect(html).not.toContain('accountNumber');
  });

  it('asks for the order in the language of the page (#905)', async () => {
    locale = 'pl-PL';
    await form();
    expect(reads.availability).toHaveBeenLastCalledWith('sess-1', ORDER, expect.objectContaining({ locale: 'pl-PL' }));
  });

  it('asks for the account and an unticked consent where the payment may not go back, both optional', async () => {
    available({ refundDetails: 'account_and_consent' });
    const html = await form();
    expect(html).toContain('name="accountNumber"');
    const consent = /<input[^>]*name="transferConsent"[^>]*>/.exec(html)![0];
    expect(consent).not.toContain('checked');
    expect(consent).not.toContain('required');
    available({ refundDetails: 'account' });
    expect(await form()).not.toContain('transferConsent');
  });

  it('does not say that money comes back when nothing was paid, and still takes an optional account (#905)', async () => {
    const neutral = 'The shop has not recorded a payment for this order yet.';
    const neutralPl = 'Sklep nie odnotował jeszcze płatności za to zamówienie.';
    for (const refundDetails of ['account', 'account_and_consent'] as const) {
      available({ refundDetails, nothingPaid: true });
      locale = 'en-US';
      const html = await form();
      expect(html).toContain(neutral);
      expect(html).toContain('name="accountNumber"');
      expect(html).not.toContain('You paid by bank transfer');
      expect(html).not.toContain('return your money');
      locale = 'pl-PL';
      const pl = await form();
      expect(pl).toContain(neutralPl);
      expect(pl).not.toContain('Płatność była przelewem');
      expect(pl).not.toContain('mają wrócić pieniądze');
    }
    // Otherwise the form says what it said before.
    locale = 'en-US';
    for (const nothingPaid of [false, undefined]) {
      available({ refundDetails: 'account', ...(nothingPaid === undefined ? {} : { nothingPaid }) });
      const html = await form();
      expect(html).toContain('You paid by bank transfer. Give the account the refund should go to.');
      expect(html).not.toContain(neutral);
    }
    available({ refundDetails: 'account_and_consent' });
    expect(await form()).toContain('The shop may not be able to return your money the way you paid.');
    locale = 'pl-PL';
    available({ refundDetails: 'account' });
    expect(await form()).toContain('Płatność była przelewem. Podaj konto, na które mają wrócić pieniądze.');
  });

  it('can be used before the period has started and in the days of grace, and says so', async () => {
    available({ periodStartsAt: null, periodEndsAt: null, availableUntil: null });
    expect(await form()).toContain('You can withdraw now.');
    available({ periodEndsAt: '2020-01-15T22:59:59.999Z' });
    const html = await form();
    expect(html).toContain('The 14 days, counted from the day we completed the order, ended on January 15, 2020. If you received the goods later, you have longer.');
    expect(html).toContain('Check and confirm');
    // The shop's own longer period still runs: nobody is late in it.
    available({ periodEndsAt: '2020-01-15T22:59:59.999Z', shopPeriodEndsAt: '2999-01-31T22:59:59.999Z' });
    const inShopPeriod = await form();
    expect(inShopPeriod).toContain('without giving a reason until January 31, 2999');
    expect(inShopPeriod).not.toMatch(/ended on|in time/);
  });

  it('names what is in an open complaint and what was refunded after one, and sends to the shop (#905)', async () => {
    const line = (over: object) => ({ productId: ORDER, purchasedQty: 2, remainingReturnableQty: 1, paidUnitAmount: 10, currency: 'PLN', returnable: true, ...over });
    available({
      lines: [
        line({ orderItemId: ORDER, name: 'Drill', underComplaintQty: 1 }),
        line({ orderItemId: OTHER, name: 'Lamp', remainingReturnableQty: 0, refundedQty: 2 }),
      ] as never,
    });
    const html = await form();
    expect(html).toContain('Drill — in a complaint that is not settled yet (1). To withdraw from it, contact the shop.');
    expect(html).toContain('Lamp — already refunded after a complaint');
    expect(html).not.toContain('The whole order');
    available({ available: false, reason: 'nothing_to_withdraw', lines: [line({ orderItemId: ORDER, name: 'Drill', remainingReturnableQty: 0, underComplaintQty: 2 })] as never });
    const none = await form();
    expect(none).toContain('is in a complaint that is not settled yet: Drill.');
    expect(none).toContain('mailto:help@shop.example');
  });

  it.each([
    ['not_consumer', 'This form is for orders placed by private customers', '/returns/new?orderId='],
    ['period_ended', 'We accepted withdrawals from this order until January 22, 2999, counted from the day we completed it. If you received the goods later, contact us.', '/returns/new?orderId='],
    ['order_cancelled', 'This order is cancelled', `/orders/${ORDER}`],
    ['nothing_to_withdraw', 'nothing left to withdraw from', 'href="/returns"'],
  ] as const)('says why it is not offered (%s) and where to go', async (reason, sentence, href) => {
    available({ available: false, reason });
    const html = await form();
    expect(html).toContain(sentence);
    expect(html).toContain(href);
    expect(html).not.toContain('<form');
  });

  it('does not tell a colleague’s order from one that does not exist', async () => {
    reads.availability.mockRejectedValue(new StorefrontApiError(404, 'NOT_FOUND', 'x'));
    expect(await form()).toContain('We cannot find this order on your account.');
  });

  it('leads a visitor through signing in and back to itself', async () => {
    session = null;
    await expect(form()).rejects.toThrow(`redirect:/login?next=${encodeURIComponent(`/orders/${ORDER}/withdraw`)}`);
  });

  it('gives the answers back beside what to correct', async () => {
    drafted({ confirmationEmail: 'ewa', errors: ['confirmationEmail'] });
    const html = await form();
    expect(html).toContain('href="#confirmationEmail"');
    expect(html).toMatch(/<input[^>]*id="confirmationEmail"[^>]*aria-invalid="true"/);
    expect(html).toContain('value="ewa"');
    expect(html).toMatch(/<div id="withdraw-errors" tabindex="-1"/i);
    drafted({ lines: [], errors: ['lines'] });
    expect(await form()).toMatch(/<fieldset id="lines"[^>]*aria-describedby="lines-error"/);
  });
});

describe('what the backend refused', () => {
  it.each([['changed', 'You sent something else before'], ['customer_only', 'Only the customer can send this statement.']])('says so on the form: %s', async (code, sentence) => {
    drafted({ errors: [code] });
    expect(await form()).toContain(sentence);
  });

  it('does not say on the form that nothing was sent when an answer was lost', async () => {
    drafted({ errors: ['failed'] });
    const html = await form();
    expect(html).toContain('We do not know whether your last confirmation arrived.');
    expect(html).not.toContain('Nothing was sent');
  });

  it('has nothing to correct on the form after too many confirmations', async () => {
    drafted({ errors: ['rate_limited:5'] });
    const html = await form();
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('Nothing was sent');
  });
});

describe('the review', () => {
  it('shows the statement and posts exactly what it shows', async () => {
    drafted();
    const html = await review();
    expect(html).toContain('Drill × 1');
    expect(html).not.toContain('Bits');
    expect(html).toContain('Confirm withdrawal');
    for (const [name, value] of [['step', 'confirm'], ['submissionId', KEY], ['scope', 'lines'], [`qty_${ITEM}`, '1']]) {
      expect(html).toContain(`<input type="hidden" name="${name}" value="${value}"/>`);
    }
  });

  it('says that a wrong account number will not be saved, and still lets it be confirmed', async () => {
    drafted({ accountNumber: '12 3456' });
    const html = await review();
    expect(html).toContain('This account number does not look right.');
    expect(html).toContain('Confirm withdrawal');
    drafted({ accountNumber: '61 1090 1014 0000 0712 1981 2874' });
    expect(await review()).not.toContain('does not look right');
  });

  it('stays after a lost answer even when nothing is left: the same id is sent again', async () => {
    drafted({ errors: ['failed'] });
    available({ available: false, reason: 'nothing_to_withdraw', lines: [lineOf(ITEM, 'Drill', 0)] });
    const html = await review();
    expect(html).toContain('it will be counted only once');
    expect(html).toContain(`name="include_${ITEM}"`);
  });

  it('says when to try again after too many confirmations', async () => {
    drafted({ errors: ['rate_limited:12'] });
    const html = await review();
    expect(html).toContain('Try again in 12 min.');
    expect(html).not.toContain('it will be counted only once');
  });

  it('says who pays for sending the goods back, and nothing while the shop states nothing (#3896)', async () => {
    drafted();
    available({ returnCostBearer: 'shop' });
    expect(await review()).toContain('The shop pays for sending the goods back.');
    available({ returnCostBearer: 'customer' });
    locale = 'pl-PL';
    expect(await review()).toContain('Koszt odesłania towaru pokrywasz Ty.');
    locale = 'en-US';
    available();
    expect(await review()).not.toMatch(/for sending the goods back/);
  });

  it('goes back to the form with nothing to review', async () => {
    await expect(review()).rejects.toThrow(`redirect:/orders/${ORDER}/withdraw`);
  });
});

describe('the receipt', () => {
  const statement = {
    id: KEY, returnCaseId: CASE, orderId: ORDER, channel: 'withdrawal_function', submittedAt: '2026-12-27T23:30:00.000Z',
    consumerName: 'Ewa Nowak', confirmationEmail: 'ewa@example.com', orderNumber: 'ZAM-7', scope: 'lines',
    lines: [{ orderItemId: ITEM, productName: 'Drill', quantity: 1 }],
    notIncludedLines: [{ orderItemId: OTHER, productName: 'Gift card', quantity: 1 }], withinStatutoryPeriod: true, periodEndsAt: null, acknowledgementSentAt: null,
  };

  it('gives the server’s date and time in the shop’s zone, the statement and the way to the case', async () => {
    reads.getMyReturn.mockResolvedValue({ id: CASE, reference: 'RMA-1', withdrawalStatement: statement, refundAccount: { accountNumberMasked: null, accountNumberRejected: true, consent: null } });
    const html = await received();
    expect(html).toMatch(/December 28, 2026 at 12:30\s?AM GMT\+1/);
    for (const part of ['RMA-1', 'ZAM-7', 'Drill × 1', 'Gift card × 1', 'ewa@example.com', 'was not saved', `href="/returns/${CASE}"`]) expect(html).toContain(part);
  });

  it('says the confirmation was sent, on every visit (#905)', async () => {
    reads.getMyReturn.mockResolvedValue({ id: CASE, reference: 'RMA-1', withdrawalStatement: statement, refundAccount: null });
    const html = await received();
    expect(html).toContain('We sent the confirmation to ewa@example.com.');
    expect(html).not.toMatch(/on its way/i);
    const { tForLocale } = await import('../../lib/i18n/messages');
    const pl = tForLocale('pl-PL');
    expect([pl('account.withdraw.received.email'), pl('account.withdraw.received.noEmail')]).toEqual([
      'Potwierdzenie wysłaliśmy na adres {email}.',
      'Potwierdzenie wysłaliśmy na Twój adres e-mail.',
    ]);
    expect(tForLocale('en-US')('account.withdraw.received.noEmail')).toBe('We sent the confirmation to your e-mail address.');
  });

  it('says who pays for sending the goods back as the case stated it, and never the address (#3896)', async () => {
    const address = { name: 'Returns desk', street: 'Magazynowa 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' };
    reads.getMyReturn.mockResolvedValue({ id: CASE, reference: 'RMA-1', withdrawalStatement: statement, refundAccount: null, returnShipping: { address, costBearer: 'customer' } });
    const html = await received();
    expect(html).toContain('You pay for sending the goods back.');
    expect(html).not.toContain('Magazynowa 1');
    reads.getMyReturn.mockResolvedValue({ id: CASE, reference: 'RMA-1', withdrawalStatement: statement, refundAccount: null });
    expect(await received()).not.toMatch(/for sending the goods back/);
  });

  it('is not shown for a case of another order', async () => {
    reads.getMyReturn.mockResolvedValue({ id: CASE, reference: 'RMA-1', withdrawalStatement: { ...statement, orderId: CASE } });
    await expect(received()).rejects.toThrow(`redirect:/orders/${ORDER}/withdraw`);
  });
});

describe('the labels the law asks for', () => {
  it('are these, in both languages', async () => {
    const { tForLocale } = await import('../../lib/i18n/messages');
    expect(['en-US', 'pl-PL'].map((l) => [tForLocale(l)('account.withdraw.here'), tForLocale(l)('account.withdraw.confirm')])).toEqual([
      ['Withdraw from contract here', 'Confirm withdrawal'],
      ['Odstąp od umowy tutaj', 'Potwierdź odstąpienie od umowy'],
    ]);
  });
});

describe('an order the form is not for', () => {
  it('says how to reach the shop, and nothing where the shop gave no contact', async () => {
    available({ available: false, reason: 'not_consumer' });
    const shown = await form();
    expect(shown).toContain('href="mailto:help@shop.example"');
    expect(shown).toContain('href="tel:+48220000000"');
    shop.getShopInfo.mockResolvedValue({ supportEmail: '', contactEmail: '', phone: '' });
    expect(await form()).not.toMatch(/mailto:|tel:/);
  });

  it('asks for no contact on another refusal', async () => {
    available({ available: false, reason: 'order_cancelled' });
    expect(await form()).not.toMatch(/mailto:|tel:/);
    expect(shop.getShopInfo).not.toHaveBeenCalled();
  });
});
