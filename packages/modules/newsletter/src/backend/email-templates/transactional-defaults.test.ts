import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import { manifest } from '../../manifest.js';
import {
  formatKeptUntil,
  NEWSLETTER_CONFIRMATION_EMAIL_CODE,
  NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT,
  NEWSLETTER_ERASURE_NOTICE_EMAIL_CODE,
  NEWSLETTER_ERASURE_NOTICE_EMAIL_DEFAULT,
} from './transactional-defaults.js';

const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

describe('newsletter_confirmation', () => {
  it('is declared by the module, under the name its English bundle gives', () => {
    const declared = manifest.transactionalEmails?.find((email) => email.code === NEWSLETTER_CONFIRMATION_EMAIL_CODE);
    expect(declared?.name).toBe(bundle('en')['transactionalEmails.newsletter_confirmation.name']);
    expect(bundle('pl')['transactionalEmails.newsletter_confirmation.name']).not.toBe(declared?.name);
  });

  it('cannot be switched off, and says why in English and in Polish', () => {
    const { reason } = NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT.nonDeactivatable;
    expect(bundle('en')['transactionalEmails.newsletter_confirmation.reason']).toBe(reason);
    expect(bundle('pl')['transactionalEmails.newsletter_confirmation.reason']).not.toBe(reason);
  });

  it('has a subject and the confirmation link in both languages', () => {
    const { defaultSubject, defaultContent } = NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT;
    const languages = defaultContent['languages'] as Record<string, unknown>;
    for (const language of ['en-US', 'pl-PL']) {
      expect(defaultSubject[language]).toEqual(expect.any(String));
      expect(JSON.stringify(languages[language])).toContain('{{var confirmUrl}}');
    }
  });
});

/**
 * Issue #3755 — the notice an erased subscriber's address gets once, owned by this module: off the list, no
 * marketing e-mail follows, and — when a proof was kept — until when it is kept and who sees it.
 */
describe('newsletter_erasure_notice', () => {
  const { defaultSubject, defaultContent } = NEWSLETTER_ERASURE_NOTICE_EMAIL_DEFAULT;
  const tree = (language: string): PuckDataTree =>
    (defaultContent['languages'] as Record<string, PuckDataTree>)[language]!;
  /** The body as the sender writes it: rendered, then its directives filled in. */
  const render = (language: string, keptUntil: string): { text: string; html: string } => ({
    text: renderDirectives(renderEmailText(tree(language)), { keptUntil }),
    html: renderDirectives(renderEmailHtml(tree(language)), { keptUntil }, { escape: true }),
  });

  it('is declared by the module, cannot be switched off, and is named and justified in both bundles', () => {
    const declared = manifest.transactionalEmails?.find((email) => email.code === NEWSLETTER_ERASURE_NOTICE_EMAIL_CODE);
    expect(declared?.name).toBe(bundle('en')['transactionalEmails.newsletter_erasure_notice.name']);
    expect(declared?.variables?.map((variable) => variable.key)).toEqual(['keptUntil']);
    expect(bundle('pl')['transactionalEmails.newsletter_erasure_notice.name']).toEqual(expect.any(String));
    expect(bundle('pl')['transactionalEmails.newsletter_erasure_notice.name']).not.toBe(declared?.name);
    const { reason } = NEWSLETTER_ERASURE_NOTICE_EMAIL_DEFAULT.nonDeactivatable;
    expect(bundle('en')['transactionalEmails.newsletter_erasure_notice.reason']).toBe(reason);
    expect(bundle('pl')['transactionalEmails.newsletter_erasure_notice.reason']).toEqual(expect.any(String));
    expect(bundle('pl')['transactionalEmails.newsletter_erasure_notice.reason']).not.toBe(reason);
  });

  it('says in English that the address is off the list, and until when the proof is kept and who sees it', () => {
    expect(defaultSubject['en-US']).toEqual(expect.any(String));
    const { text, html } = render('en-US', '1 January 2034');
    expect(text).toContain('removed from our newsletter list');
    expect(text).toContain('no more marketing e-mails');
    expect(text).toContain('separate archive until 1 January 2034');
    expect(text).toContain('Only authorised staff');
    expect(html).toContain('separate archive until 1 January 2034');
    expect(text).not.toContain('{{');
  });

  it('says the same in Polish', () => {
    expect(defaultSubject['pl-PL']).toEqual(expect.any(String));
    const { text, html } = render('pl-PL', '1 stycznia 2034');
    expect(text).toContain('usunięty z listy');
    expect(text).toContain('e-maili marketingowych');
    expect(text).toContain('w osobnym archiwum do 1 stycznia 2034');
    expect(text).toContain('upoważnieni pracownicy');
    expect(html).toContain('w osobnym archiwum do 1 stycznia 2034');
    expect(text).not.toContain('{{');
  });

  it('leaves the archive sentence out, in both languages, when no proof was kept', () => {
    for (const language of ['en-US', 'pl-PL']) {
      const { text, html } = render(language, '');
      expect(text).not.toMatch(/archive|archiwum/);
      expect(html).not.toMatch(/archive|archiwum/);
      expect(text).toMatch(/newsletter/);
      expect(text).not.toContain('{{');
    }
  });

  it('carries no link and no marketing: a heading and a text between the shop’s header and footer', () => {
    for (const language of ['en-US', 'pl-PL']) {
      const content = (tree(language) as unknown as { content: Array<{ type: string }> }).content.map((node) => node.type);
      expect(content).not.toContain('transactional_emails.EmailButton');
      expect(content.filter((type) => type === 'transactional_emails.EmailText')).toHaveLength(1);
    }
  });

  it('writes the date in the subscriber’s language, as a date only, and as a neutral date for none', () => {
    const at = new Date('2034-01-01T12:00:00Z');
    expect(formatKeptUntil(at, 'en-US')).toBe('January 1, 2034');
    expect(formatKeptUntil(at, 'pl-PL')).toBe('1 stycznia 2034');
    expect(formatKeptUntil(at, null)).toBe('2034-01-01');
    expect(formatKeptUntil(at, 'not a language!')).toBe('2034-01-01');
  });
});
