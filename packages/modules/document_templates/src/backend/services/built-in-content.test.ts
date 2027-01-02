import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ITEMS_TABLE_LIMITS, type DocumentTypeRegistration } from '@endora-commerce/contracts';
import { ModuleDisabledError, registerTranslationLanguageProvider, type SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { DocumentTypeRegistry } from '../registry/document-type-registry.js';
import { BlockDeclarations } from './block-declarations.js';
import { builtInContentFor, builtInContentOfChannel, incompleteLanguagesOf } from './built-in-content.js';
import { DocumentTemplateService } from './document-template-service.js';

/** Issue #2520 — a template started from the built-in layout has the languages that layout prints in. */

const SHOP = '00000000-0000-4000-8000-0000000000c1';
const channels = [
  { id: SHOP, active: true, languages: ['pl-PL', 'de-DE', 'fr-FR'], name: {} },
  { id: '00000000-0000-4000-8000-0000000000c2', active: true, languages: ['es-ES'], name: {} },
];
const tree = (text: string, emptyText = '') => ({
  root: { props: {} },
  content: [
    { type: 'document_templates.Text', props: { text } },
    {
      type: 'document_templates.ItemsTable',
      props: { collection: 'lines', columns: [{ id: 'a', field: 'name' }], emptyText },
    },
  ],
});

/** Worded in every language but Spanish. */
const registration = (emptyText = ''): DocumentTypeRegistration<unknown> => ({
  code: 'acme.note',
  moduleId: 'acme',
  labelKey: 'x',
  blocks: () => [],
  coreBlocks: 'all',
  selection: 'default_only',
  defaultContent: () => ({ schemaVersion: 1, languages: { 'en-US': tree('delivered') } }) as never,
  builtInContentIn: async (language, { salesChannelId }) =>
    language === 'es-ES'
      ? null
      : ({ schemaVersion: 1, languages: { [language]: tree(`${language} at ${salesChannelId}`, emptyText) } } as never),
  sampleData: () => ({}),
  collections: [{ key: 'lines', labelKey: 'l', fields: async () => [], items: () => [] }],
});

function service() {
  const registry = new DocumentTypeRegistry(() => true, () => undefined);
  registry.register(registration());
  const created = vi.fn();
  const em = { create: (_entity: unknown, row: unknown) => (created(row), row), persist: () => em, flush: async () => undefined };
  return {
    created,
    service: new DocumentTemplateService({
      emFactory: (() => ({ getConnection: () => ({ execute: async () => [] }) })) as never,
      commandBus: { run: async (command: { run(ctx: unknown): Promise<{ result: unknown }> }) => (await command.run({ em })).result } as never,
      registry,
      declarations: new BlockDeclarations(() => [], () => true),
      salesChannels: {
        listAll: async () => channels,
        getById: async (id: string) => channels.find((channel) => channel.id === id) ?? null,
      } as unknown as SalesChannelResolutionPort,
      renderer: {} as never,
      assets: { visibleToCaller: async (ids: readonly string[]) => new Set(ids) },
    }),
  };
}

const textOf = (content: { languages: Record<string, unknown> }, language: string) =>
  (content.languages[language] as ReturnType<typeof tree>).content[0]!.props.text;

describe('the built-in layout’s languages', () => {
  let unregister: () => void;
  beforeEach(() => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de', 'es']));
  });
  afterEach(() => unregister());

  const start = async (salesChannelId: string | null) => {
    const { service: templates, created } = service();
    await templates.create({
      documentType: 'acme.note',
      name: 'Mine',
      salesChannelId,
      source: { kind: 'built_in' },
      setDefault: false,
    } as never);
    return (created.mock.calls[0]![0] as { content: { languages: Record<string, unknown> } }).content;
  };

  it('a template started from it for a sales channel has the channel’s, worded for that channel', async () => {
    const content = await start(SHOP);
    expect(Object.keys(content.languages)).toEqual(['en-US', 'pl-PL', 'de-DE']);
    expect(textOf(content, 'de-DE')).toBe(`de-DE at ${SHOP}`);
  });

  it('a template for all channels, and the preview, have those of every channel', async () => {
    expect(Object.keys((await start(null)).languages)).toEqual(['en-US', 'pl-PL', 'de-DE']);
    const detail = await service().service.getType('acme.note');
    expect(Object.keys(detail.builtInContent.languages)).toEqual(['en-US', 'pl-PL', 'de-DE']);
  });

  it('an unreadable list of channels leaves the delivered languages; a switched-off module is not absorbed', async () => {
    const at = (error: Error) => builtInContentOfChannel(registration(), { listAll: () => Promise.reject(error) }, SHOP);
    const content = await at(new Error('down'));
    expect(Object.keys(content.languages)).toEqual(['en-US']);
    expect(textOf(content, 'en-US')).toBe(`en-US at ${SHOP}`);
    await expect(at(new ModuleDisabledError('sales_channels'))).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('a label longer than the Line items table takes leaves the delivered layout', async () => {
    const at = async (length: number) =>
      Object.keys((await builtInContentFor(registration('x'.repeat(length)), ['de-DE'], null)).languages);
    expect(await at(ITEMS_TABLE_LIMITS.maxTableEmptyTextLength)).toEqual(['en-US', 'de-DE']);
    expect(await at(ITEMS_TABLE_LIMITS.maxTableEmptyTextLength + 1)).toEqual(['en-US']);
  });

  it('names every switched-on language that lacks texts, and no other (#4011)', async () => {
    const MISSING: Record<string, number> = { de: 3, es: 12, fr: 5 };
    const asked: unknown[] = [];
    const counting = (over: object = {}) => ({
      ...registration(),
      missingBuiltInTextsIn: async (language: string, options: unknown) => (asked.push(options), MISSING[language] ?? 0),
      ...over,
    });
    expect(await incompleteLanguagesOf(counting())).toEqual([
      { language: 'de', missingTexts: 3 },
      { language: 'es', missingTexts: 12 },
    ]);
    expect(asked[0]).toEqual({ salesChannelId: null });
    expect(await incompleteLanguagesOf(counting({ languages: ['en-US', 'de-DE'] }))).toEqual([{ language: 'de', missingTexts: 3 }]);
    expect(await incompleteLanguagesOf(registration())).toEqual([]);
    expect((await service().service.getType('acme.note')).incompleteLanguages).toEqual([]);
    const failing = (error: Error) => incompleteLanguagesOf(counting({ missingBuiltInTextsIn: () => Promise.reject(error) }));
    expect(await failing(new Error('down'))).toEqual([]);
    await expect(failing(new ModuleDisabledError('acme'))).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});
