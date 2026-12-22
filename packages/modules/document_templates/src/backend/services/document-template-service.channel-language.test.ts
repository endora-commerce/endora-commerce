import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { DocumentTypeRegistration } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { DocumentTypeRegistry } from '../registry/document-type-registry.js';
import type { DocumentRenderer } from '../rendering/document-renderer.js';
import { BlockDeclarations } from './block-declarations.js';
import { DocumentTemplateService } from './document-template-service.js';

/**
 * Issue #2602 — the template list and detail name a template's sales channel in the language the
 * admin reads the response in: exact tag, same primary language, English, then any value.
 */

const TEMPLATE = '00000000-0000-4000-8000-0000000000d1';
const CHANNEL = '00000000-0000-4000-8000-0000000000c1';

function setup(channelName: Record<string, string>) {
  const registry = new DocumentTypeRegistry(() => true, () => undefined);
  const registration: DocumentTypeRegistration<Record<string, never>> = {
    code: 'acme.note',
    moduleId: 'acme',
    labelKey: 'x',
    blocks: () => [],
    coreBlocks: ['document_templates.Text'],
    selection: 'default_only',
    defaultContent: () => ({ schemaVersion: 1, languages: { 'de-DE': { root: { props: {} }, content: [] } } }),
    sampleData: () => ({}),
    collections: [],
  };
  registry.register(registration);
  const row = {
    id: TEMPLATE,
    documentType: 'acme.note',
    name: 'Note',
    salesChannelId: CHANNEL,
    content: { schemaVersion: 1, languages: { 'de-DE': { root: { props: {} }, content: [] } } },
    isDefault: false,
    version: 1,
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  };
  const em = { find: async () => [row], findOne: async () => row };
  const service = new DocumentTemplateService({
    emFactory: (() => em) as unknown as () => EntityManager,
    commandBus: {} as CommandBus,
    registry,
    declarations: new BlockDeclarations(() => [], () => true),
    salesChannels: { listAll: async () => [{ id: CHANNEL, code: 'b2b-de', name: channelName }] } as unknown as SalesChannelResolutionPort,
    renderer: {} as DocumentRenderer,
    assets: { visibleToCaller: async (ids: readonly string[]) => new Set(ids) },
  });
  return service;
}

describe('document templates name their channel in the reader`s language (issue #2602)', () => {
  it('lists a template`s channel in German for a German reader', async () => {
    const service = setup({ 'de-DE': 'Großhandel', 'en-US': 'Wholesale' });
    const [summary] = await service.list({ type: 'acme.note' }, 'de');
    expect(summary!.salesChannelName).toBe('Großhandel');
  });

  it('names the channel in German on the detail too', async () => {
    const service = setup({ 'de-DE': 'Großhandel', 'en-US': 'Wholesale' });
    expect((await service.get(TEMPLATE, 'de')).salesChannelName).toBe('Großhandel');
  });

  it('shows a name in another language before nothing', async () => {
    const service = setup({ 'pl-PL': 'Hurt' });
    const [summary] = await service.list({ type: 'acme.note' }, 'de');
    expect(summary!.salesChannelName).toBe('Hurt');
  });

  it('keeps English without a language', async () => {
    const service = setup({ 'de-DE': 'Großhandel', 'en-US': 'Wholesale' });
    const [summary] = await service.list({ type: 'acme.note' });
    expect(summary!.salesChannelName).toBe('Wholesale');
  });
});
