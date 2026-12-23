import { describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEW_MODERATION_MODES,
  PRODUCT_REVIEW_REJECTION_REASONS,
  PRODUCT_REVIEW_VERIFICATION_RULE,
} from '@endora-commerce/contracts';
import { tForLocale } from '../../lib/i18n/messages';
import { reviews } from '../../lib/i18n/messages/reviews';
import { verificationStatement } from '../../lib/reviews/verification-statement';

/**
 * `specs/215-product-reviews/` T068a — the built-in verification statements (FR-091, SC-009). The two
 * whole texts are the ones approved in `contracts/storefront-rendering.md` §6, quoted.
 */
const MANUAL = {
  'en-US': "Reviews are written by customers signed in to their account in this shop. A review marked 'Verified purchase' comes from a customer whose order of this product in our shop we have confirmed. An order counts once it is paid, or from placement when it was placed on deferred payment terms (trade credit settled by a later invoice); an order awaiting payment or whose payment failed does not count. An order placed by the customer's company counts when the customer's role lets them see the company's orders. An order does not count if it was cancelled, refunded in full, or if the product was returned in full. A complaint settled with money while the customer kept the product, or a partial return, does not remove the mark. Reviews marked 'Not verified' come from customers for whom we found no such order. Reviews marked 'Imported, not verified' come from our previous shop; 'Verified purchase (previous shop)' means that shop confirmed the purchase. Every review is read by our staff before it is published. We publish positive and negative reviews alike and reject a review only for a listed reason (spam, offensive content, off-topic, personal data, not about the product, or another reason we record), never because of its rating.",
  'pl-PL': "Opinie wystawiają klienci zalogowani na swoje konto w naszym sklepie. Opinia oznaczona „Zweryfikowany zakup” pochodzi od klienta, którego zamówienie tego produktu w naszym sklepie potwierdziliśmy. Zamówienie jest brane pod uwagę po opłaceniu albo od złożenia, jeśli złożono je z odroczonym terminem płatności (kredyt kupiecki rozliczany późniejszą fakturą); zamówienie oczekujące na płatność albo z nieudaną płatnością nie jest brane pod uwagę. Zamówienie złożone przez firmę klienta jest brane pod uwagę, gdy rola klienta pozwala mu widzieć zamówienia firmy. Zamówienie nie jest brane pod uwagę, jeśli zostało anulowane, w całości zwrócono za nie pieniądze albo produkt zwrócono w całości. Reklamacja rozpatrzona zwrotem pieniędzy, gdy klient zatrzymał produkt, ani częściowy zwrot nie odbierają oznaczenia. Opinie oznaczone „Niezweryfikowana” pochodzą od klientów, dla których nie znaleźliśmy takiego zamówienia. Opinie oznaczone „Zaimportowana, niezweryfikowana” pochodzą z naszego poprzedniego sklepu; „Zweryfikowany zakup (poprzedni sklep)” oznacza, że zakup potwierdził tamten sklep. Każdą opinię przed publikacją czyta nasz zespół. Publikujemy opinie pozytywne i negatywne i odrzucamy opinię wyłącznie z podanego powodu (spam, treści obraźliwe, nie na temat, dane osobowe, nie dotyczy produktu albo inny powód, który odnotowujemy), nigdy z powodu wystawionej oceny.",
} as const;
const VERIFIED_BUYERS = {
  'en-US': "Only customers who bought this product in our shop can review it: we check every review written in this shop against our orders.",
  'pl-PL': "Opinię może wystawić wyłącznie klient, który kupił ten produkt w naszym sklepie: każdą opinię napisaną w tym sklepie sprawdzamy w naszych zamówieniach.",
} as const;
const LOCALES = ['en-US', 'pl-PL'] as const;
const { excludes, keeps } = PRODUCT_REVIEW_VERIFICATION_RULE;

describe.each(LOCALES)('the built-in statement in %s', (locale) => {
  const t = tForLocale(locale);
  const catalogue = reviews[locale] as Readonly<Record<string, string>>;
  const count = (text: string, part: string): number => text.split(part).length - 1;

  it('reads as approved', () => {
    expect(verificationStatement(t, { policy: 'signed_in', mode: 'manual' })).toBe(MANUAL[locale]);
    const buyers = verificationStatement(t, { policy: 'verified_buyers', mode: 'manual' });
    expect(buyers.startsWith(`${VERIFIED_BUYERS[locale]} `)).toBe(true);
    expect(MANUAL[locale].endsWith(buyers.slice(VERIFIED_BUYERS[locale].length))).toBe(true);
  });

  it('has a clause for each term of the shared rule and for each reason, and no other', () => {
    const keys = (prefix: string): string[] =>
      Object.keys(catalogue).filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)).sort();
    expect(keys('reviews.statement.rule.excludes.')).toEqual([...excludes].sort());
    expect(keys('reviews.statement.rule.keeps.')).toEqual([...keeps].sort());
    expect(keys('reviews.statement.moderation.')).toEqual([...PRODUCT_REVIEW_MODERATION_MODES].sort());
    expect(keys('reviews.statement.reason.')).toEqual([...PRODUCT_REVIEW_REJECTION_REASONS].sort());
  });

  it.each(['signed_in', 'verified_buyers'] as const)('%s: says each clause once, and only its own moderation', (policy) => {
    for (const mode of PRODUCT_REVIEW_MODERATION_MODES) {
      const text = verificationStatement(t, { policy, mode });
      for (const term of excludes) expect(count(text, catalogue[`reviews.statement.rule.excludes.${term}`]!), term).toBe(1);
      for (const term of keeps) expect(count(text, catalogue[`reviews.statement.rule.keeps.${term}`]!), term).toBe(1);
      expect(count(text, catalogue['reviews.statement.notVerified']!)).toBe(1);
      for (const other of PRODUCT_REVIEW_MODERATION_MODES) {
        expect(count(text, catalogue[`reviews.statement.moderation.${other}`]!), other).toBe(other === mode ? 1 : 0);
      }
      const reasons = text.slice(text.lastIndexOf('(') + 1, text.lastIndexOf(')'));
      for (const reason of PRODUCT_REVIEW_REJECTION_REASONS) {
        expect(count(reasons, catalogue[`reviews.statement.reason.${reason}`]!), reason).toBe(1);
      }
      expect(text).not.toMatch(/[{}]|reviews\./);
    }
  });
});
