import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import { NewsletterConsentList } from '../../components/newsletter/NewsletterConsentList';

/**
 * `specs/196-newsletter-consents/` FR-019 — the newsletter's consents as checkboxes. A consent the
 * browser requires carries the same visible `*` as every other required field, hidden from
 * assistive technology (the input's `required` already says it), WCAG 3.3.2. Where the newsletter
 * is optional to the form (`required: 'data'`, registration), no marker suggests the form needs it.
 */

function definition(code: string, required: boolean, words: string): PublicNewsletterConsent {
  return {
    code,
    type: 'marketing',
    required,
    position: 0,
    text: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] },
    language: 'en-US',
  };
}

const CONSENTS = [definition('newsletter_marketing', true, 'Send me the newsletter'), definition('partner_offers', false, 'And partner offers')];

function html(required: 'browser' | 'data'): string {
  return renderToString(<NewsletterConsentList consents={CONSENTS} name="consents" required={required} idPrefix="c" />);
}

/** The markup of the consent's label, from its input to the label's end. */
function labelOf(markup: string, code: string): string {
  const start = markup.indexOf(`value="${code}"`);
  expect(start).toBeGreaterThan(-1);
  return markup.slice(start, markup.indexOf('</label>', start));
}

const MARKER = '<span aria-hidden="true"> *</span>';

describe('NewsletterConsentList required marker', () => {
  it('marks a browser-required consent with a visible, aria-hidden asterisk, and an optional one with none', () => {
    const markup = html('browser');
    expect(labelOf(markup, 'newsletter_marketing')).toContain(MARKER);
    expect(labelOf(markup, 'partner_offers')).not.toContain('*');
  });

  it('shows no marker where the newsletter is optional to the form', () => {
    expect(html('data')).not.toContain('*');
  });
});
