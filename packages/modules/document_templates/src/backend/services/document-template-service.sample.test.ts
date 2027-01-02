import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { DocumentTypeRegistration } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { DocumentTypeRegistry } from '../registry/document-type-registry.js';
import type { DocumentRenderer } from '../rendering/document-renderer.js';
import { BlockDeclarations } from './block-declarations.js';
import { DocumentTemplateService } from './document-template-service.js';

/**
 * Issue #2582 — a document type may build its editor sample asynchronously
 * (`sampleData` answering a Promise), to read its sample wording from its
 * bundle. The type's detail and the preview hand on the sample itself, never
 * the Promise.
 */

interface Lines {
  readonly lines: readonly string[];
}

function setup() {
  const registry = new DocumentTypeRegistry(() => true, () => undefined);
  const registration: DocumentTypeRegistration<Lines> = {
    code: 'acme.note',
    moduleId: 'acme',
    labelKey: 'x',
    blocks: () => [],
    coreBlocks: ['document_templates.Text'],
    selection: 'default_only',
    defaultContent: () => ({ schemaVersion: 1, languages: { 'de-DE': { root: { props: {} }, content: [] } } }),
    sampleData: async (language) => ({ lines: [`sample in ${language}`] }),
    collections: [
      {
        key: 'lines',
        labelKey: 'l',
        fields: async () => [{ path: 'name', label: 'Name', valueKind: 'text', group: 'line', audience: 'customer' }],
        items: (data) => data.lines.map((name) => ({ values: { name: { kind: 'text', value: name } } })),
      },
    ],
  };
  registry.register(registration);
  const render = vi.fn(async () => ({ bytes: new Uint8Array([1]) }));
  const service = new DocumentTemplateService({
    emFactory: (() => ({ getConnection: () => ({ execute: async () => [] }) })) as unknown as () => EntityManager,
    commandBus: {} as CommandBus,
    registry,
    declarations: new BlockDeclarations(() => [], () => true),
    salesChannels: { listAll: async () => [] } as unknown as SalesChannelResolutionPort,
    renderer: { render } as unknown as DocumentRenderer,
    assets: { visibleToCaller: async (ids: readonly string[]) => new Set(ids) },
  });
  return { service, render };
}

describe('DocumentTemplateService — an asynchronous sample (issue #2582)', () => {
  it('the type’s detail carries the sample and the collection’s sample lines built from it', async () => {
    const { service } = setup();
    const detail = await service.getType('acme.note', 'de-DE');
    expect(detail.sample).toEqual({ lines: ['sample in de-DE'] });
    expect(detail.collections[0]!.sampleItems.map((item) => item.values['name'])).toEqual([
      { kind: 'text', value: 'sample in de-DE' },
    ]);
  });

  it('the preview renders the sample itself', async () => {
    const { service, render } = setup();
    await service.preview({
      documentType: 'acme.note',
      language: 'de-DE',
      tree: { root: { props: {} }, content: [{ type: 'document_templates.Text', props: { id: 't', text: 'x' } }] },
    } as never);
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ data: { lines: ['sample in de-DE'] } }));
  });
});
