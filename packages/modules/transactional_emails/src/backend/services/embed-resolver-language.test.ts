import type { EntityManager } from '@mikro-orm/postgresql';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';

import { EmailBlockSalesChannel } from '../entities/email-block-sales-channel.entity.js';
import { EmailBlock } from '../entities/email-block.entity.js';
import { EmailTemplateSalesChannel } from '../entities/email-template-sales-channel.entity.js';
import { EmailTemplate } from '../entities/email-template.entity.js';
import { EmbedResolver } from './embed-resolver.js';

/**
 * Issue #2457 — an embedded block or layout follows the order the e-mail's own
 * body is looked up in: the reader's language across the channel's row and the
 * global one, then English, then the e-mail's first language.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const CHANNEL = '00000000-0000-4000-8000-00000000c0de';

const tree = (text: string): PuckDataTree => ({ root: { props: { text } }, content: [] }) as unknown as PuckDataTree;
const envelope = (languages: Record<string, string>) => ({
  schema_version: 1,
  languages: Object.fromEntries(Object.entries(languages).map(([lang, text]) => [lang, tree(text)])),
});

const root = {
  root: { props: {} },
  content: [{ type: 'transactional_emails.EmailInsertBlock', props: { id: 'b', code: 'footer' } }],
} as unknown as PuckDataTree;

/** `findOne` over in-memory rows: the first whose fields equal every filter value. */
function fakeEm(rows: Map<unknown, Array<Record<string, unknown>>>): EntityManager {
  return {
    findOne: async (entity: unknown, filter: Record<string, unknown>) =>
      (rows.get(entity) ?? []).find((row) => Object.entries(filter).every(([key, value]) => row[key] === value)) ??
      null,
  } as unknown as EntityManager;
}

const globalBlock = (languages: Record<string, string>) => ({
  id: 'global-block',
  code: 'footer',
  active: true,
  content: envelope(languages),
});

function textOf(resolved: { blocks: Record<string, PuckDataTree> }): unknown {
  return (resolved.blocks['footer'] as unknown as { root: { props: { text: string } } } | undefined)?.root.props.text;
}

describe('EmbedResolver — a block follows the e-mail body’s language order', () => {
  it('answers a regional variant from a block of its primary language', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const em = fakeEm(new Map([[EmailBlock, [globalBlock({ 'en-US': 'Footer', 'de-DE': 'Fußzeile' })]]]));
    const resolved = await new EmbedResolver().resolve(em, root, {
      salesChannelId: null,
      language: 'de-AT',
      fallbackLanguage: 'en-US',
    });
    expect(textOf(resolved)).toBe('Fußzeile');
  });

  it("answers the global block in the reader's language before the channel's in English", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const em = fakeEm(
      new Map<unknown, Array<Record<string, unknown>>>([
        [
          EmailBlock,
          [
            { id: 'channel-block', code: 'footer', active: false, content: envelope({ 'en-US': 'Channel footer' }) },
            globalBlock({ 'en-US': 'Footer', 'de-DE': 'Fußzeile' }),
          ],
        ],
        [EmailBlockSalesChannel, [{ code: 'footer', salesChannelId: CHANNEL, blockId: 'channel-block' }]],
        [EmailTemplate, []],
        [EmailTemplateSalesChannel, []],
      ]),
    );
    const resolved = await new EmbedResolver().resolve(em, root, {
      salesChannelId: CHANNEL,
      language: 'de-DE',
      fallbackLanguage: 'en-US',
    });
    expect(textOf(resolved)).toBe('Fußzeile');
  });

  it("answers the channel's block in the reader's language before the global one", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const em = fakeEm(
      new Map<unknown, Array<Record<string, unknown>>>([
        [
          EmailBlock,
          [
            { id: 'channel-block', code: 'footer', active: false, content: envelope({ 'de-DE': 'Kanal-Fußzeile' }) },
            globalBlock({ 'de-DE': 'Fußzeile' }),
          ],
        ],
        [EmailBlockSalesChannel, [{ code: 'footer', salesChannelId: CHANNEL, blockId: 'channel-block' }]],
      ]),
    );
    const resolved = await new EmbedResolver().resolve(em, root, {
      salesChannelId: CHANNEL,
      language: 'de-DE',
      fallbackLanguage: 'en-US',
    });
    expect(textOf(resolved)).toBe('Kanal-Fußzeile');
  });

  it('answers English when the reader’s language is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const em = fakeEm(new Map([[EmailBlock, [globalBlock({ 'de-DE': 'Fußzeile', 'en-US': 'Footer' })]]]));
    const resolved = await new EmbedResolver().resolve(em, root, {
      salesChannelId: null,
      language: 'de-DE',
      fallbackLanguage: 'pl-PL',
    });
    expect(textOf(resolved)).toBe('Footer');
  });
});

describe('EmbedResolver — what an embed holds itself (#3198)', () => {
  const embedding = (type: 'EmailInsertBlock' | 'EmailInsertTemplate', code: string): PuckDataTree =>
    ({
      root: { props: {} },
      content: [{ type: `transactional_emails.${type}`, props: { id: code, code } }],
    }) as unknown as PuckDataTree;

  it('resolves the blocks of an embedded template, and a circle ends', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en']));
    const layout = {
      root: { props: {} },
      content: [
        ...(embedding('EmailInsertBlock', 'footer').content ?? []),
        ...(embedding('EmailInsertTemplate', 'layout').content ?? []),
      ],
    } as unknown as PuckDataTree;
    const em = fakeEm(
      new Map<unknown, Array<Record<string, unknown>>>([
        [EmailBlock, [globalBlock({ 'en-US': 'Footer' })]],
        [EmailTemplate, [{ id: 'layout', code: 'layout', content: { languages: { 'en-US': layout } } }]],
      ]),
    );
    const resolved = await new EmbedResolver().resolve(em, embedding('EmailInsertTemplate', 'layout'), {
      salesChannelId: null,
      language: 'en-US',
    });
    expect(Object.keys(resolved.templates)).toEqual(['layout']);
    expect(textOf(resolved)).toBe('Footer');
  });
});

/**
 * Issue #3776 — an embed holding neither the reader's language nor English, nor the e-mail's first
 * language, is rendered in its own first language with text rather than left out, and the module's
 * log says so. One that cannot be rendered at all is logged too, instead of vanishing silently.
 */
describe('EmbedResolver — the last resort, and what it logs (#3776)', () => {
  function recordingLog(): { log: { warn: (obj: object, msg: string) => void }; lines: Array<{ obj: object; msg: string }> } {
    const lines: Array<{ obj: object; msg: string }> = [];
    return { log: { warn: (obj, msg) => lines.push({ obj, msg }) }, lines };
  }

  /** A body with a block on it: the last resort takes a language with content, not an empty canvas. */
  const written = (languages: Record<string, string>) => ({
    schema_version: 1,
    languages: Object.fromEntries(
      Object.entries(languages).map(([lang, text]) => [
        lang,
        { root: { props: { text } }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text } }] },
      ]),
    ),
  });
  const writtenBlock = (languages: Record<string, string>) => ({ ...globalBlock({}), content: written(languages) });

  it('renders a Polish-only block in a German e-mail in Polish, and logs it', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { log, lines } = recordingLog();
    const em = fakeEm(new Map([[EmailBlock, [writtenBlock({ 'pl-PL': 'Stopka' })]]]));
    const resolved = await new EmbedResolver(log).resolve(em, root, {
      salesChannelId: null,
      language: 'de-DE',
      fallbackLanguage: 'en-US',
    });
    expect(textOf(resolved)).toBe('Stopka');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.obj).toEqual({
      requestedLanguage: 'de-DE',
      fallbackLanguage: 'en-US',
      renderedInOwnLanguage: [{ embed: 'block', code: 'footer', language: 'pl-PL' }],
      notRendered: [],
    });
  });

  it('takes the first language in the order the block lists them', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de', 'fr']));
    const em = fakeEm(
      new Map([[EmailBlock, [{ ...writtenBlock({ 'fr-FR': 'Pied de page', 'pl-PL': 'Stopka' }), languages: ['pl-PL', 'fr-FR'] }]]]),
    );
    const resolved = await new EmbedResolver(recordingLog().log).resolve(em, root, {
      salesChannelId: null,
      language: 'de-DE',
      fallbackLanguage: 'en-US',
    });
    expect(textOf(resolved)).toBe('Stopka');
  });

  it('logs nothing when the reader’s language or English answers', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { log, lines } = recordingLog();
    const em = fakeEm(new Map([[EmailBlock, [globalBlock({ 'en-US': 'Footer' })]]]));
    await new EmbedResolver(log).resolve(em, root, { salesChannelId: null, language: 'de-DE', fallbackLanguage: 'en-US' });
    expect(lines).toEqual([]);
  });

  it('skips a language whose canvas is empty', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de', 'fr']));
    const block = writtenBlock({ 'pl-PL': 'Stopka' });
    const content = { ...block.content, languages: { 'fr-FR': tree('empty'), ...block.content.languages } };
    const em = fakeEm(new Map([[EmailBlock, [{ ...block, content, languages: ['fr-FR', 'pl-PL'] }]]]));
    const resolved = await new EmbedResolver(recordingLog().log).resolve(em, root, {
      salesChannelId: null,
      language: 'de-DE',
      fallbackLanguage: 'en-US',
    });
    expect(textOf(resolved)).toBe('Stopka');
  });

  it('logs a block that cannot be rendered at all', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { log, lines } = recordingLog();
    const em = fakeEm(new Map([[EmailBlock, []]]));
    const resolved = await new EmbedResolver(log).resolve(em, root, {
      salesChannelId: null,
      language: 'de-DE',
      fallbackLanguage: 'en-US',
    });
    expect(resolved.blocks).toEqual({});
    expect(lines).toHaveLength(1);
    expect(lines[0]!.obj).toEqual({
      requestedLanguage: 'de-DE',
      fallbackLanguage: 'en-US',
      renderedInOwnLanguage: [],
      notRendered: [{ embed: 'block', code: 'footer' }],
    });
  });

  it('does the same for an embedded template', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { log, lines } = recordingLog();
    const layoutRoot = {
      root: { props: {} },
      content: [{ type: 'transactional_emails.EmailInsertTemplate', props: { id: 'layout', code: 'layout' } }],
    } as unknown as PuckDataTree;
    const em = fakeEm(
      new Map<unknown, Array<Record<string, unknown>>>([
        [EmailTemplate, [{ id: 'layout', code: 'layout', content: written({ 'pl-PL': 'Układ' }) }]],
      ]),
    );
    const resolved = await new EmbedResolver(log).resolve(em, layoutRoot, {
      salesChannelId: null,
      language: 'de-DE',
      fallbackLanguage: 'en-US',
    });
    expect(Object.keys(resolved.templates)).toEqual(['layout']);
    expect(lines[0]!.obj).toMatchObject({
      requestedLanguage: 'de-DE',
      renderedInOwnLanguage: [{ embed: 'template', code: 'layout', language: 'pl-PL' }],
    });
  });

  it('logs once per render, listing every embed that fell back and every one that could not be rendered', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { log, lines } = recordingLog();
    const three = {
      root: { props: {} },
      content: ['footer', 'header', 'gone'].map((code) => ({
        type: 'transactional_emails.EmailInsertBlock',
        props: { id: code, code },
      })),
    } as unknown as PuckDataTree;
    const em = fakeEm(
      new Map([
        [
          EmailBlock,
          [writtenBlock({ 'pl-PL': 'Stopka' }), { ...writtenBlock({ 'pl-PL': 'Nagłówek' }), id: 'h', code: 'header' }],
        ],
      ]),
    );
    const resolved = await new EmbedResolver(log).resolve(em, three, {
      salesChannelId: null,
      language: 'de-DE',
      fallbackLanguage: 'en-US',
    });
    expect(Object.keys(resolved.blocks).sort()).toEqual(['footer', 'header']);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.obj).toEqual({
      requestedLanguage: 'de-DE',
      fallbackLanguage: 'en-US',
      renderedInOwnLanguage: [
        { embed: 'block', code: 'footer', language: 'pl-PL' },
        { embed: 'block', code: 'header', language: 'pl-PL' },
      ],
      notRendered: [{ embed: 'block', code: 'gone' }],
    });
  });
});

/**
 * Issue #3776 — the admin preview draws the embeds the send would: every block and template, each
 * picked in the send's order, with the language it is shown in.
 */
describe('EmbedResolver.resolveAll — what the preview shows (#3776)', () => {
  it('picks every block and template as a send would, and says in which language', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const written = (text: string) => ({
      root: { props: { text } },
      content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text } }],
    });
    const rows = new Map<unknown, Array<Record<string, unknown>>>([
      [
        EmailBlock,
        [
          { id: 'f', code: 'footer', active: true, content: { languages: { 'pl-PL': written('Stopka') } } },
          { id: 'h', code: 'header', active: true, content: { languages: { 'en-US': written('Header'), 'de-DE': written('Kopf') } } },
          { id: 'x', code: 'off', active: false, content: { languages: { 'de-DE': written('Aus') } } },
        ],
      ],
      [EmailTemplate, [{ id: 'l', code: 'layout', content: { languages: { 'en-US': written('Layout') } } }]],
    ]);
    const em = {
      ...fakeEm(rows),
      find: async (entity: unknown) => rows.get(entity) ?? [],
    } as unknown as EntityManager;
    const { log, lines } = { log: { warn: () => undefined }, lines: [] as unknown[] };
    const all = await new EmbedResolver(log).resolveAll(em, { salesChannelId: null, language: 'de-DE', fallbackLanguage: 'en-US' });
    expect(Object.fromEntries(Object.entries(all.blocks).map(([code, picked]) => [code, picked.language]))).toEqual({
      footer: 'pl-PL',
      header: 'de-DE',
    });
    expect(all.templates['layout']?.language).toBe('en-US');
    expect((all.blocks['footer']?.content as unknown as { root: { props: { text: string } } }).root.props.text).toBe('Stopka');
    expect(lines).toEqual([]);
  });
});

