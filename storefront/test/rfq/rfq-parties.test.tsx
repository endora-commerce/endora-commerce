import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { QuoteRequestParties } from '@endora-commerce/contracts';
import { RfqParties } from '../../components/rfq/RfqParties';
import { describeRfqDiff } from '../../lib/quote-requests/describe-diff';
import { quoteRequestActorRoleLabel, quoteRequestEventLabel } from '../../lib/account/labels';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * `specs/199-quote-request-parties/` T049 (FR-007, FR-023) — the buyer's quote page names the payer
 * (once the reply carries it), the branch and the contact person, the payer once when it is the
 * branch, nothing internal, and every price with its currency. Asserted from the server markup.
 */

const ADDRESS = { recipientName: 'Acc', street: 'Main 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' };
const BRANCH = '00000000-0000-4000-8000-000000000010';
const ROOT = '00000000-0000-4000-8000-000000000011';

function parties(overrides: Partial<QuoteRequestParties> = {}): Pick<QuoteRequestParties, 'branch' | 'payer' | 'contact'> {
  return {
    branch: { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', address: ADDRESS, deleted: false },
    payer: { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222', address: null, kind: 'root', deleted: false },
    contact: { customerAccountId: ROOT, name: 'Anna Nowak', email: 'anna@example.test', organizationId: BRANCH, role: 'head_office', status: 'blocked' },
    ...overrides,
  };
}

const render = (p: ReturnType<typeof parties> | undefined, locale = 'en-US'): string =>
  renderToString(<RfqParties parties={p} locale={locale} />);

describe('RfqParties', () => {
  it('names the payer, the branch and the contact, with tax IDs and the branch address', () => {
    const html = render(parties());
    const t = tForLocale('en-US');
    for (const text of [
      t('account.quoteRequest.parties.payer'),
      'Head Office SA',
      'Tax ID 2222222222',
      t('account.quoteRequest.parties.branch'),
      'Branch North',
      'Main 1, 80-001 Gdańsk, PL',
      t('account.quoteRequest.parties.contact'),
      'Anna Nowak',
      'anna@example.test',
    ]) {
      expect(html).toContain(text);
    }
    expect(html.indexOf('Head Office SA')).toBeLessThan(html.indexOf('Branch North'));
  });

  it('shows nothing internal: no payer kind, no contact role or standing', () => {
    const html = render(parties());
    expect(html).not.toMatch(/\broot\b|head_office|blocked|Blocked|Head office/);
  });

  it('shows no payer while the reply carries none (not fixed yet, or empty)', () => {
    const t = tForLocale('en-US');
    for (const payer of [undefined, null]) {
      const html = render(parties({ payer }));
      expect(html).not.toContain(`>${t('account.quoteRequest.parties.payer')}<`);
      expect(html).not.toContain(t('account.quoteRequest.parties.branchAndPayer'));
      expect(html).toContain('Branch North');
    }
  });

  it('shows the payer once, with the branch, when they are the same Organization (FR-002)', () => {
    const html = render(
      parties({ payer: { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', address: ADDRESS, kind: 'self', deleted: false } }),
    );
    expect(html).toContain(tForLocale('en-US')('account.quoteRequest.parties.branchAndPayer'));
    expect(html.split('Branch North')).toHaveLength(2);
  });

  it('renders nothing for an older reply without parties, and Polish labels for a Polish page', () => {
    expect(render(undefined)).toBe('');
    const html = render(parties(), 'pl-PL');
    expect(html).toContain('Płatnik');
    expect(html).toContain('Nabywca');
    expect(html).toContain('NIP 2222222222');
  });

  // Owner manual test 2026-12-04, item 6: the block was headed "Customer" (pl: "Klient").
  it('is headed as the quote parties, for a screen reader, in the page language', () => {
    expect(render(parties())).toMatch(/<h2[^>]*id="rfq-parties-heading"[^>]*>Quote parties<\/h2>/);
    expect(render(parties(), 'pl-PL')).toMatch(/<h2[^>]*id="rfq-parties-heading"[^>]*>Strony oferty<\/h2>/);
  });

  it('escapes names as text', () => {
    const html = render(parties({ branch: { organizationId: BRANCH, name: '<img src=x onerror=alert(1)>', taxId: null, address: null, deleted: false } }));
    expect(html).not.toContain('<img');
  });
});

// The unit prices and the header are asserted on the rendered page in `rfq-detail-page.test.tsx`.
describe('the comparison and the history name the currency and the contact change (FR-023)', () => {
  it('the comparison with the last revision seen names the currency of its prices', () => {
    const text = describeRfqDiff(
      { kind: 'line_agreed_unit_price', productId: 'p', productName: 'Bolt', before: 1.5, after: 1.25 },
      'en-US',
      'EUR',
    );
    // Owner manual test 2026-12-04, item 7: the money formatter the totals use, not "1.50 EUR".
    expect(text).toBe('Bolt: price 1,50\u00a0€ → 1,25\u00a0€');
    expect(text).not.toContain('1.50 EUR');
  });

  // Owner manual test 2026-12-04, item 8: the stored actor labels are English data; the page says
  // the ones the platform writes in its own language, and any other (an operator's role name) as stored.
  it('says the actor labels the platform writes in the page language, and any other as stored', () => {
    const pl = tForLocale('pl-PL');
    expect(quoteRequestActorRoleLabel(pl, 'Platform administrator')).toBe('Administrator platformy');
    expect(quoteRequestActorRoleLabel(pl, 'Sales representative')).toBe('Opiekun handlowy');
    expect(quoteRequestActorRoleLabel(pl, 'Customer')).toBe('Klient');
    expect(quoteRequestActorRoleLabel(pl, 'System')).toBe('System');
    expect(quoteRequestActorRoleLabel(pl, 'Administrator')).toBe('Administrator');
    expect(quoteRequestActorRoleLabel(tForLocale('en-US'), 'Customer')).toBe('Customer');
    expect(quoteRequestActorRoleLabel(pl, 'Kierownik zakupów')).toBe('Kierownik zakupów');
  });

  it('a PLN price in the comparison reads as the totals do: 88,00 zł', () => {
    const text = describeRfqDiff(
      { kind: 'line_agreed_unit_price', productId: 'p', productName: 'Wiertarka', before: null, after: 88 },
      'pl-PL',
      'PLN',
    );
    expect(text).toContain('88,00\u00a0zł');
    expect(text).not.toContain('88.00 PLN');
  });

  it('keeps the "contact person changed" history label', () => {
    expect(quoteRequestEventLabel(tForLocale('en-US'), 'parties-changed')).toBe('Contact person changed');
  });
});
