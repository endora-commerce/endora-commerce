import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NewsletterNotSubscribedNotice } from '../../components/account/NewsletterNotSubscribedNotice';

/**
 * `specs/196-newsletter-consents/` T056, US6-2, FR-019 — a registration whose newsletter consents were
 * partial creates the account without a subscription and lands on `/account?newsletter=not-subscribed`,
 * which tells the customer so, in English and Polish.
 */
describe('the account’s "newsletter subscription was not made" notice (T056)', () => {
  it('says so in English and in Polish', () => {
    const en = renderToString(<NewsletterNotSubscribedNotice locale="en-US" />);
    expect(en).toContain('role="status"');
    expect(en).toContain('newsletter subscription was not made');
    const pl = renderToString(<NewsletterNotSubscribedNotice locale="pl-PL" />);
    expect(pl).toContain('nie zapisaliśmy Cię do newslettera');
  });

  it('is shown by the account page for ?newsletter=not-subscribed', () => {
    const source = readFileSync(resolve(__dirname, '../../app/(account)/account/page.tsx'), 'utf8');
    expect(source).toMatch(/sp\.newsletter === 'not-subscribed'/);
    expect(source).toMatch(/<NewsletterNotSubscribedNotice/);
  });
});
