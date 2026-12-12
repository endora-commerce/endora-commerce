import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import {
  codeLabel,
  quoteRequestActorRoleLabel,
  quoteRequestEventLabel,
  quoteRequestStatusLabel,
  richText,
} from '../../../lib/account/labels';
import { tForLocale } from '../../../lib/i18n/messages';

/** Issue #85 — the account area's catalogue helpers. */
describe('codeLabel', () => {
  it('labels a known code in the page language', () => {
    expect(codeLabel(tForLocale('en-US'), 'account.paymentStatus', 'paid')).toBe('Paid');
    expect(codeLabel(tForLocale('pl-PL'), 'account.paymentStatus', 'paid')).toBe('Opłacona');
  });

  it('shows a code the catalogue does not know as itself, never as a key', () => {
    expect(codeLabel(tForLocale('pl-PL'), 'account.paymentStatus', 'chargeback')).toBe('chargeback');
  });
});

describe('quote-request labels', () => {
  it('labels the API statuses and events, and passes an unknown one through', () => {
    const pl = tForLocale('pl-PL');
    expect(quoteRequestStatusLabel(pl, 'Created from admin')).toBe('Od opiekuna');
    expect(quoteRequestStatusLabel(tForLocale('en-US'), 'Canceled')).toBe('Cancelled');
    expect(quoteRequestStatusLabel(pl, 'Archived')).toBe('Archived');
    expect(quoteRequestEventLabel(pl, 're-submitted')).toBe('Złożono ponownie');
    expect(quoteRequestEventLabel(pl, 'merged')).toBe('merged');
  });

  it('labels the actor roles the platform records, and passes an operator-named role through (issue #2000)', () => {
    const pl = tForLocale('pl-PL');
    const en = tForLocale('en-US');
    expect(quoteRequestActorRoleLabel(pl, 'Platform administrator')).toBe('Administrator platformy');
    expect(quoteRequestActorRoleLabel(pl, 'Sales representative')).toBe('Opiekun handlowy');
    expect(quoteRequestActorRoleLabel(pl, 'Customer')).toBe('Klient');
    expect(quoteRequestActorRoleLabel(pl, 'System')).toBe('System');
    expect(quoteRequestActorRoleLabel(pl, 'Administrator')).toBe('Administrator');
    expect(quoteRequestActorRoleLabel(en, 'Sales representative')).toBe('Sales representative');
    expect(quoteRequestActorRoleLabel(pl, 'Key account lead')).toBe('Key account lead');
  });

  it('labels the share of a quote an operator prepared — the first entry of its history (specs/192, FR-012)', () => {
    expect(quoteRequestEventLabel(tForLocale('en-US'), 'shared')).toBe('Quote prepared for you');
    expect(quoteRequestEventLabel(tForLocale('pl-PL'), 'shared')).toBe('Przygotowano dla Ciebie ofertę');
    // `specs/199-quote-request-parties/` (hole 5) — a contact change, without names.
    expect(quoteRequestEventLabel(tForLocale('en-US'), 'parties-changed')).toBe('Contact person changed');
    expect(quoteRequestEventLabel(tForLocale('pl-PL'), 'parties-changed')).toBe('Zmieniono osobę kontaktową');
  });
});

describe('richText', () => {
  it('places markup where the sentence puts it, and inserts values verbatim', () => {
    const html = renderToString(<p>{richText('Order {number} has been received.', { number: <strong>{'{x} $&'}</strong> })}</p>);
    expect(html).toBe('<p>Order <strong>{x} $&amp;</strong> has been received.</p>');
  });

  it('leaves a placeholder with no value as written', () => {
    expect(renderToString(<p>{richText('Hello {name}', {})}</p>)).toBe('<p>Hello <!-- -->{name}</p>');
  });
});
