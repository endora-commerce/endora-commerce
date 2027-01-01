import { describe, expect, it } from 'vitest';

import coreEn from '../../../modules/_i18n/i18n/en.json' with { type: 'json' };
import corePl from '../../../modules/_i18n/i18n/pl.json' with { type: 'json' };

import { renderDirectives } from '../directives/directive-engine.js';
import type { PuckDataTree } from '../schema/envelope.js';
import { renderEmailHtml } from '../render/render-email-html.js';
import { renderEmailText } from '../render/render-email-text.js';
import { defaultFooterTree } from './default-footer.js';
import { defaultHeaderTree } from './default-header.js';
import { LAYOUT_TEXT_KEYS, type EmailLayoutTexts } from './layout-texts.js';
import { NEWSLETTER_LAYOUT_TEXT_KEYS, newsletterLayoutTexts } from './newsletter-footer.js';

/** Issue #3076 — the shared layout speaks the e-mail's language, and says nothing for a logo it cannot name. */
const ENGLISH = 'This is an automatic message from our store.';
const POLISH = 'To automatyczna wiadomość z naszego sklepu.';

const both = (tree: PuckDataTree, language?: string, layoutTexts?: EmailLayoutTexts): string[] => {
  const options = { ...(language ? { language } : {}), ...(layoutTexts ? { layoutTexts } : {}) };
  return [renderEmailHtml(tree, options), renderEmailText(tree, options)];
};

const withProps = (tree: PuckDataTree, type: string, props: Record<string, unknown>): PuckDataTree => ({
  ...tree,
  content: (tree.content as Array<{ type: string; props: Record<string, unknown> }>).map((node) =>
    node.type === type ? { ...node, props: { ...node.props, ...props } } : node,
  ),
});

describe('the default footer', () => {
  it.each([
    ['pl-PL', POLISH, 'Wypisz się'],
    ['pl', POLISH, 'Wypisz się'],
    ['en-US', ENGLISH, 'Unsubscribe'],
    ['de-DE', ENGLISH, 'Unsubscribe'],
    [undefined, ENGLISH, 'Unsubscribe'],
  ])('is in the language of the e-mail (%s)', (language, reason, unsubscribe) => {
    for (const out of both(defaultFooterTree(), language)) {
      expect(out).toContain(reason);
      expect(out).toContain(unsubscribe);
      // The link is dropped with the variable, whatever its label (issue #520).
      expect(out).toContain('{{if unsubscribeUrl}}');
    }
  });

  describe('stored by a shop set up before 0.118.0 (#3822)', () => {
    const former =
      'You are receiving this email because of activity related to your account.\n' +
      '<a href="{{var unsubscribeUrl}}">Unsubscribe</a>';
    const stored = withProps(defaultFooterTree(), 'transactional_emails.EmailFooterLegal', { text: former });

    it.each([
      ['pl-PL', 'HTML', renderEmailHtml, POLISH, 'Wypisz się'],
      ['pl-PL', 'plain text', renderEmailText, POLISH, 'Wypisz się'],
      ['en-US', 'HTML', renderEmailHtml, ENGLISH, 'Unsubscribe'],
      ['en-US', 'plain text', renderEmailText, ENGLISH, 'Unsubscribe'],
    ] as const)('reads as the new default (%s, %s)', (language, _part, render, reason, unsubscribe) => {
      const out = render(stored, { language });
      expect(out).toContain(reason);
      expect(out).toContain(unsubscribe);
      expect(out).not.toContain('You are receiving');
    });
  });

  it('takes the texts the caller resolved, one at a time', () => {
    for (const out of both(defaultFooterTree(), 'de-DE', { footerReason: 'Sie erhalten diese E-Mail.' })) {
      expect(out).toContain('Sie erhalten diese E-Mail.');
      expect(out).toContain('Unsubscribe');
      expect(out).not.toContain(ENGLISH);
    }
  });

  /** #2520 — these texts are set on the Translations screen, and the directives run over them afterwards. */
  describe('keeps the unsubscribe link whatever the texts hold', () => {
    const url = 'https://shop.example/u?t=a';
    const sent = (layoutTexts: EmailLayoutTexts): string[] => {
      const [html, text] = both(defaultFooterTree(), 'en-US', layoutTexts);
      return [renderDirectives(html!, { unsubscribeUrl: url }, { escape: true }), renderDirectives(text!, { unsubscribeUrl: url })];
    };
    const texts = ['{{if x}}', '{{for a in b}}', '{{/if}}', '{{else}}', '{{{if x}}', '{{i{{if x}}f x}}', '{{if x', '{{var x', '{{'];

    it.each(
      texts.flatMap((text) => [
        ['footerReason', text],
        ['footerUnsubscribe', text],
      ]),
    )('%s: %j', (field, text) => {
      for (const out of sent({ [field!]: `Before ${text} after` })) {
        expect(out).toContain(url);
        expect(out).toContain('Before');
        expect(out).toContain('after');
      }
    });

    it.each(
      ['<!--', '<a href="', '<style>', '<a href="https://x.example">'].flatMap((text) => [
        ['footerReason', text],
        ['footerUnsubscribe', text],
      ]),
    )('%s: %j', (field, text) => {
      for (const out of sent({ [field!]: `Before ${text} after` })) {
        expect(out).toContain(url);
        expect(out).toContain('Before');
        expect(out).toContain('after');
      }
      expect(sent({ [field!]: `Before ${text} after` })[1]).toContain(`Before ${text} after`);
    });

    it('a variable in them is still filled in', () => {
      const [, text] = both(defaultFooterTree(), 'en-US', { footerReason: 'From {{var branding.shopName}}.' });
      expect(renderDirectives(text!, { unsubscribeUrl: url, branding: { shopName: 'Acme' } })).toContain('From Acme.');
    });
  });

  it.each([`${ENGLISH}\nAcme Ltd`, ENGLISH, 'Acme Ltd'])('stays as an operator wrote it: %j', (text) => {
    const tree = withProps(defaultFooterTree(), 'transactional_emails.EmailFooterLegal', { text });
    expect(renderEmailText(tree, { language: 'pl-PL' })).toContain(text);
    expect(renderEmailHtml(tree, { language: 'pl-PL' })).toContain(text.replace('\n', '<br />'));
  });

  it('has the words of the bundle built in', () => {
    const bundle = { en: coreEn, pl: corePl } as unknown as Record<string, Record<string, string>>;
    for (const language of ['en', 'pl']) {
      for (const key of Object.values(LAYOUT_TEXT_KEYS)) {
        expect(renderEmailText(defaultFooterTree(), { language })).toContain(bundle[language]![key]!);
      }
      expect(newsletterLayoutTexts(language).footerReason).toBe(bundle[language]![NEWSLETTER_LAYOUT_TEXT_KEYS.footerReason]);
    }
  });
});

describe('the logo of the default header', () => {
  it("is the shop's name in plain text and the picture's alternative text", () => {
    const [html, text] = both(defaultHeaderTree(), 'pl-PL', { shopName: 'Acme' });
    expect(text).toMatch(/^Acme\n/);
    expect(html).toContain('alt="Acme"');
  });

  it('is left out of plain text while the shop has no name', () => {
    const [html, text] = both(defaultHeaderTree());
    expect(text).not.toContain('Logo');
    expect(html).toContain('alt="Logo"');
  });

  it("keeps an operator's own alternative text", () => {
    const tree = withProps(defaultHeaderTree(), 'transactional_emails.EmailLogo', { alt: 'Acme since 1990' });
    const [html, text] = both(tree, 'en-US', { shopName: 'Acme' });
    expect(text).toContain('[Acme since 1990]');
    expect(html).toContain('alt="Acme since 1990"');
  });
});
