import { describe, expect, it } from 'vitest';
import { PageBuilderContentLocaleProvider } from '@endora-commerce/page-builder-core';
import {
  DEFAULT_FOOTER_BLOCK_CODE,
  defaultFooterTree,
  type PuckDataTree,
} from '@endora-commerce/email-components';
import { DEFAULT_FOOTER_TEXT } from '@endora-commerce/email-components/defaults/layout-texts';
import { renderNewsletterEmail } from '../../../../packages/modules/newsletter/src/backend/services/content.service';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';

/** Issue #3736 — the preview of a newsletter e-mail says what the sent one says: its footer, and the line sending adds. */

const { buildPreviewHtml, previewNode } = await import(
  '../../../../packages/page-builder-admin/src/email/EmailEditorPane'
);

const REASON = {
  'en-US': 'You receive this e-mail because this address is subscribed to our newsletter.',
  'pl-PL': 'Otrzymujesz tę wiadomość, bo zapisano ten adres do naszego newslettera.',
} as const;
const LANGUAGES = Object.keys(REASON) as Array<keyof typeof REASON>;

const node = (type: string, props: Record<string, unknown>): Record<string, unknown> => ({
  type: `transactional_emails.${type}`,
  props: { id: type, ...props },
});
const tree = (...content: Array<Record<string, unknown>>): PuckDataTree =>
  ({ root: { props: {} }, content, zones: {} }) as unknown as PuckDataTree;

const BODY = node('EmailText', { text: 'New drills are here' });
const EMBEDS = { blocks: { [DEFAULT_FOOTER_BLOCK_CODE]: defaultFooterTree() }, templates: {} };

const CAMPAIGNS: Record<string, PuckDataTree> = {
  'the default footer block': tree(BODY, node('EmailInsertBlock', { code: DEFAULT_FOOTER_BLOCK_CODE })),
  'an untouched footer of its own': tree(BODY, node('EmailFooterLegal', { text: DEFAULT_FOOTER_TEXT })),
  'a footer written by hand': tree(
    BODY,
    node('EmailFooterLegal', { text: 'Our shop, Main St 1. <a href="{{var unsubscribeUrl}}">Leave</a>' }),
  ),
  'a footer without the link': tree(BODY, node('EmailFooterLegal', { text: 'Our shop, Main St 1.' })),
  'no footer': tree(BODY),
};

function textOf(html: string): string {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  return (body.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function linksOf(html: string): number {
  return new DOMParser().parseFromString(html, 'text/html').querySelectorAll('a').length;
}

const sent = (content: PuckDataTree, language: string): string =>
  renderNewsletterEmail({
    subject: 'x',
    content: content as unknown as Record<string, unknown>,
    embeds: EMBEDS as never,
    language,
    context: { variables: {}, unsubscribeUrl: 'https://shop.test/newsletter/unsubscribe?token=a&b=1' },
  }).html;

const previewed = (content: PuckDataTree, language: string): string =>
  buildPreviewHtml(content as never, [], '', {}, EMBEDS, language, {}, 'newsletter');

describe.each(LANGUAGES)('the preview of a newsletter e-mail reads as the sent one (%s)', (language) => {
  it.each(Object.keys(CAMPAIGNS))('with %s', (name) => {
    const content = CAMPAIGNS[name]!;
    expect(textOf(previewed(content, language))).toBe(textOf(sent(content, language)));
    expect(linksOf(previewed(content, language))).toBe(linksOf(sent(content, language)));
  });

  it('gives the reason of a newsletter where the block is embedded in the canvas', () => {
    const { container } = renderWithI18n(
      <PageBuilderContentLocaleProvider locale={language}>
        {previewNode({ [language]: defaultFooterTree() }, 'newsletter')}
      </PageBuilderContentLocaleProvider>,
      passthroughBundle('core', ['pageBuilder.emailPreview.embedTitle']),
    );
    expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toContain(REASON[language]);
  });
});

it('a block of its own gets no added line, which belongs to the e-mail around it', () => {
  const html = buildPreviewHtml(
    CAMPAIGNS['no footer'] as never, [], '', {}, EMBEDS, 'en-US', {}, 'newsletter', undefined, true,
  );
  expect(textOf(html)).toBe('New drills are here');
});

it('a transactional preview keeps the reason of its own, and gets no added line', () => {
  const html = buildPreviewHtml(CAMPAIGNS['the default footer block'] as never, [], '', {}, EMBEDS, 'en-US', {}, 'email');
  expect(textOf(html)).toContain('This is an automatic message from our store.');
  expect(textOf(buildPreviewHtml(CAMPAIGNS['no footer'] as never, [], '', {}, EMBEDS, 'en-US', {}, 'email'))).toBe(
    'New drills are here',
  );
});

/** Issue #2520 — the preview reads the footer from the edited language's bundle, as the send does. */
it('says the wording set on the Translations screen', () => {
  const core = {
    'emailComponents.newsletterFooter.reason': 'Sie haben unseren Newsletter abonniert.',
    'emailComponents.defaultFooter.unsubscribe': 'Abmelden',
  };
  const preview = (context: 'newsletter' | 'email', messages: Record<string, string>): string =>
    textOf(
      buildPreviewHtml(CAMPAIGNS['the default footer block'] as never, [], '', {}, EMBEDS, 'de-DE', {}, context, undefined, false, messages),
    );
  expect(preview('newsletter', core)).toContain('Sie haben unseren Newsletter abonniert.');
  expect(preview('newsletter', core)).toContain('Abmelden');
  expect(preview('email', { 'emailComponents.defaultFooter.reason': 'Automatische Nachricht.' })).toContain('Automatische Nachricht.');
});
