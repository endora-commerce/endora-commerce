import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FOOTER_BLOCK_CODE, defaultFooterTree } from '@endora-commerce/email-components/defaults/default-footer';
import { ModuleDisabledError, registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { NewsletterContentService, renderNewsletterEmail } from './content.service.js';
import { newsletterFooterTexts } from './footer-texts.js';

/** Issue #2520 — a newsletter's default footer reads the `core` bundle, at the message's sales channel. */

const REASON = 'emailComponents.newsletterFooter.reason';
const UNSUBSCRIBE = 'emailComponents.defaultFooter.unsubscribe';
/** The delivered `core` texts; `layout-texts.test.ts` of `email-components` holds the built-in ones equal to the bundle. */
const BUNDLES: Record<string, Record<string, string>> = {
  en: { [REASON]: 'You receive this e-mail because this address is subscribed to our newsletter.', [UNSUBSCRIBE]: 'Unsubscribe' },
  pl: { [REASON]: 'Otrzymujesz tę wiadomość, bo zapisano ten adres do naszego newslettera.', [UNSUBSCRIBE]: 'Wypisz się' },
};
const URL = 'https://shop.example/newsletter/unsubscribe?token=a&b=1';

const i18n = (overrides: Record<string, string> = {}) => ({
  translate: vi.fn(
    async (module: string, key: string, language: string, _params?: unknown, options?: { channel?: string | null }) =>
      overrides[`${options?.channel ?? ''}:${language}:${key}`] ??
      overrides[`:${language}:${key}`] ??
      BUNDLES[language]?.[key] ??
      BUNDLES['en']![key] ??
      `${module}.${key}`,
  ),
});

const CONTENT = {
  root: { props: {} },
  content: [{ type: 'transactional_emails.EmailInsertBlock', props: { id: 'f', code: DEFAULT_FOOTER_BLOCK_CODE } }],
  zones: {},
};
const EMBEDS = { blocks: { [DEFAULT_FOOTER_BLOCK_CODE]: defaultFooterTree() }, templates: {} };

const message = (language: string, salesChannelId: string | null = null) => ({
  subject: 'x',
  content: CONTENT,
  embeds: EMBEDS as never,
  language,
  salesChannelId,
  context: { variables: {}, unsubscribeUrl: URL },
});

const send = (port: ReturnType<typeof i18n>, language: string, channel: string | null = null) =>
  new NewsletterContentService({ footerTexts: newsletterFooterTexts(port as never) }).render(message(language, channel));

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);

describe('the default footer of a newsletter e-mail', () => {
  let unregister: () => void;
  beforeEach(() => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
  });
  afterEach(() => unregister());

  it.each(['en-US', 'pl-PL'])('with no wording of its own reads as before, to the letter (%s)', async (language) => {
    expect(await send(i18n(), language)).toEqual(renderNewsletterEmail(message(language)));
  });

  it('says the wording set for the sales channel, and keeps the link’s address', async () => {
    const port = i18n({ [`ch-a:pl:${REASON}`]: 'Piszemy, bo to Twój newsletter.', [`ch-a:pl:${UNSUBSCRIBE}`]: 'Rezygnuję' });
    const own = await send(port, 'pl-PL', 'ch-a');
    const other = await send(port, 'pl-PL', 'ch-b');
    for (const part of [own.html, own.text]) {
      expect(part).toContain('Piszemy, bo to Twój newsletter.');
      expect(part).toContain('Rezygnuję');
    }
    expect(other.html).toContain('zapisano ten adres do naszego newslettera');
    expect(hrefs(own.html)).toEqual(hrefs(other.html));
    expect(own.text).toContain(URL);
  });

  it('words the line added to an e-mail without a link the same way', async () => {
    const port = i18n({ [`:pl:${UNSUBSCRIBE}`]: 'Rezygnuję' });
    const out = await new NewsletterContentService({ footerTexts: newsletterFooterTexts(port as never) }).render({
      ...message('pl-PL'),
      content: { root: { props: {} }, content: [], zones: {} },
    });
    expect(out.html).toContain('Rezygnuję');
    expect(out.text).toContain(URL);
  });

  it('reads in German, English where the bundle has no German', async () => {
    const out = await send(i18n({ [`:de:${REASON}`]: 'Sie haben unseren Newsletter abonniert.' }), 'de-DE');
    expect(out.html).toContain('Sie haben unseren Newsletter abonniert.');
    expect(out.html).toContain('Unsubscribe');
  });

  it('a language that is not switched on keeps the built-in footer', async () => {
    expect(await newsletterFooterTexts(i18n({ [`:en:${REASON}`]: 'Other' }) as never)('fr-FR', null)).toEqual({});
  });

  it('an unreadable or empty text leaves the built-in one; a switched-off module is not absorbed', async () => {
    const failing = (error: Error) => newsletterFooterTexts({ translate: async () => Promise.reject(error) });
    expect(await failing(new Error('down'))('pl-PL', null)).toEqual({});
    expect(await newsletterFooterTexts(i18n({ [`:pl:${REASON}`]: ' ', [`:pl:${UNSUBSCRIBE}`]: '' }) as never)('pl-PL', null)).toEqual({});
    await expect(failing(new ModuleDisabledError('_i18n'))('pl-PL', null)).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});
