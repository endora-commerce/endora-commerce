import { describe, expect, it } from 'vitest';
import { acknowledgementPlainText } from './acknowledgement-text.js';

/**
 * Issue #905 — when the acknowledgement cannot go out, the operator is
 * offered its text to send or print: the wording of the e-mail as it comes with the platform, in the
 * statement's language, with the statement's content and the time it was received.
 */
const VARIABLES = {
  consumerName: 'Ewa Nowak',
  orderNumber: 'ORD-1042',
  submittedAt: '13 lis 2026, 10:30 CET',
  wholeOrder: '',
  partOfOrder: 'yes',
  withdrawnItems: '2 × Widget',
  refundAccountRejected: '',
  goodsExpected: 'yes',
  notIncludedItems: '',
  confirmationEmail: 'ewa@example.test',
  caseReference: 'RMA-7',
  caseUrl: '',
  shopContact: 'help@shop.example',
};

describe('the text of an acknowledgement, for the shop to send itself', () => {
  it('is the Polish wording for a Polish statement, with what was stated and when it was received', () => {
    const out = acknowledgementPlainText('pl-PL', VARIABLES);
    expect(out.language).toBe('pl-PL');
    expect(out.subject).toBe('Otrzymaliśmy Twoje oświadczenie o odstąpieniu od umowy (zamówienie ORD-1042)');
    expect(out.text).toContain('Twoje oświadczenie o odstąpieniu od umowy otrzymaliśmy 13 lis 2026, 10:30 CET.');
    expect(out.text).toContain('Odstępujesz od umowy w części: 2 × Widget');
    expect(out.text).toContain('Imię i nazwisko: Ewa Nowak');
    expect(out.text).toContain('Kontakt: help@shop.example');
    expect(out.text).not.toContain('{{');
    expect(out.text, 'a condition that does not hold leaves no empty line').not.toMatch(/\n\s*\n\s*\n/);
    expect(out.text).not.toContain('Na stronie sprawy');
  });

  it('is the English wording for any other language', () => {
    for (const language of ['en-US', 'en', 'de-DE']) {
      const out = acknowledgementPlainText(language, { ...VARIABLES, wholeOrder: 'yes', partOfOrder: '' });
      expect(out.language).toBe('en-US');
      expect(out.text.split('\n')[0]).toBe('We received your withdrawal from the contract');
      expect(out.text).toContain('You withdraw from the whole order: 2 × Widget');
      expect(out.text).not.toContain('part of the order');
    }
  });

  // Issue #905 — an order that was never shipped: no goods are waited for, so the refund is not either.
  it('says the refund may wait for the goods only when goods are expected back', () => {
    const waits = { 'en-US': 'We may wait with the refund until the goods', 'pl-PL': 'Możemy wstrzymać się ze zwrotem do chwili otrzymania towaru' } as const;
    const within = { 'en-US': 'We refund your payment within 14 days of receiving the statement.', 'pl-PL': 'Płatność zwrócimy w ciągu 14 dni od otrzymania oświadczenia.' } as const;
    for (const language of ['en-US', 'pl-PL'] as const) {
      expect(acknowledgementPlainText(language, VARIABLES).text).toContain(waits[language]);
      const none = acknowledgementPlainText(language, { ...VARIABLES, goodsExpected: '' }).text;
      expect(none).toContain(within[language]);
      expect(none).not.toContain(waits[language]);
      expect(none).not.toContain('{{');
    }
  });
});
