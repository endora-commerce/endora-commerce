import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ComponentConfig } from '@puckeditor/core';
import type { DocumentBuilderComponent, ModuleManifest } from '@endora-commerce/contracts';
import type { DocumentBlockEditorConfig } from '@endora-commerce/page-builder-core/contributions';
import { describe, expect, it } from 'vitest';
import { blockFieldText, documentBlockConfig } from '../../../../packages/modules/document_templates/src/admin/block-config';
import { coreBlockCanvas } from '../../../../packages/modules/document_templates/src/admin/blocks/core-block-editors';
import { manifest as documentTemplatesManifest } from '../../../../packages/modules/document_templates/src/manifest';
import { contributions as comparisonsAdmin } from '../../../../packages/modules/comparisons/src/admin';
import { manifest as comparisonsManifest } from '../../../../packages/modules/comparisons/src/manifest';
import { contributions as invoicesAdmin } from '../../../../packages/modules/invoices/src/admin';
import { describeOwnBlock } from '../../../../packages/modules/invoices/src/backend/document/block-descriptions';
import { manifest as invoicesManifest } from '../../../../packages/modules/invoices/src/manifest';
import { contributions as quoteRequestsAdmin } from '../../../../packages/modules/quote_requests/src/admin';
import { manifest as quoteRequestsManifest } from '../../../../packages/modules/quote_requests/src/manifest';

/** Issue #3712 — every label of a field inside a built-in document block is in the admin's language. */

type Bundle = Record<string, string>;
type Bundles = Record<string, Bundle>;
type Contribution = { name: string; context: string; component: () => Promise<{ default: unknown }> };

const MODULES: ReadonlyArray<{ manifest: ModuleManifest; editors: readonly Contribution[] }> = [
  { manifest: documentTemplatesManifest, editors: [] },
  { manifest: comparisonsManifest, editors: (comparisonsAdmin.blocks ?? []) as readonly Contribution[] },
  { manifest: quoteRequestsManifest, editors: (quoteRequestsAdmin.blocks ?? []) as readonly Contribution[] },
  { manifest: invoicesManifest, editors: (invoicesAdmin.blocks ?? []) as readonly Contribution[] },
];

const bundles = (language: 'en' | 'pl'): Bundles =>
  Object.fromEntries(
    MODULES.map(({ manifest: { id } }) => [
      id,
      JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${id}/i18n/${language}.json`), 'utf8')) as Bundle,
    ]),
  );
const translator = (of: Bundles) => (scope: string, key: string): string => of[scope]?.[key] ?? `${scope}.${key}`;

/** Every document block of the modules, as the server describes it, with its canvas editor. */
const BLOCKS = MODULES.flatMap(({ manifest, editors }) =>
  (manifest.blocks ?? [])
    .filter((block) => block.contexts.some((context) => context === 'document' || context === 'invoice'))
    .map((block) => {
      const component = {
        ...block,
        ownerModule: manifest.id,
        // An invoice block is described by its renderer, not by the manifest.
        fields: manifest.id === 'invoices' ? describeOwnBlock(block.name).fields : block.fields,
      } as unknown as DocumentBuilderComponent;
      const load = async (): Promise<DocumentBlockEditorConfig> =>
        ((coreBlockCanvas.components as Record<string, unknown>)[block.name] ??
          (await editors.find((editor) => editor.name === block.name && editor.context === 'document')!.component())
            .default) as DocumentBlockEditorConfig;
      return { name: block.name, component, load };
    }),
);

interface AnyField {
  type: string;
  label?: string;
  options?: Array<{ label: string; value: unknown }>;
}
/** Every label the editor draws, by the path of its field; a field with none names itself. */
function labelsOf(config: ComponentConfig): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, field] of Object.entries((config.fields ?? {}) as unknown as Record<string, AnyField>)) {
    if (field.label !== undefined || field.type !== 'custom') out.set(name, field.label ?? '');
    for (const option of field.options ?? []) out.set(`${name}=${String(option.value)}`, option.label);
  }
  return out;
}

/** Names that read the same in every language. */
const NOT_WORDS = /^H[123]$/;

describe('the field labels of the document blocks', () => {
  const marked = Object.fromEntries(
    Object.entries(bundles('pl')).map(([id, bundle]) => [id, Object.fromEntries(Object.entries(bundle).map(([key, text]) => [key, `«${text}»`]))]),
  );

  it.each(BLOCKS)('$name has a text for each', async ({ component, load }) => {
    const labels = labelsOf(documentBlockConfig(component, await load(), '', translator(marked)));
    expect([...labels].filter(([, label]) => !label.startsWith('«') && !NOT_WORDS.test(label))).toEqual([]);
  });

  it.each(BLOCKS)('$name keeps its English in English', async ({ component, load }) => {
    const editor = await load();
    const declared = labelsOf(documentBlockConfig(component, editor, '', translator({})));
    expect(labelsOf(documentBlockConfig(component, editor, '', translator(bundles('en'))))).toEqual(declared);
  });

  it('reads as asked in Polish', async () => {
    const labels = async (name: string): Promise<Map<string, string>> => {
      const block = BLOCKS.find((candidate) => candidate.name === name)!;
      return labelsOf(documentBlockConfig(block.component, await block.load(), '', translator(bundles('pl'))));
    };
    const header = await labels('invoices.InvoiceHeader');
    expect(header.get('showIssuedAt')).toBe('Pokaż datę wystawienia');
    expect(header.get('showIssuedAt=true')).toBe('Tak');
    expect(header.get('align=center')).toBe('Do środka');
    expect((await labels('comparisons.ComparisonTable')).get('productsPerTable')).toBe('Produkty w jednej tabeli (1–8)');
  });

  it('reads a module’s own block in its own bundle, and in no other', () => {
    const translate = translator({
      ...bundles('pl'),
      ksef: { 'blocks.section.fields.title.label': 'Tytuł sekcji', 'blocks.fields.align.label': 'Położenie' },
    });
    const block = { ownerModule: 'ksef', labelKey: 'blocks.section.label' };
    expect(blockFieldText(block, 'fields.title.label', translate)).toBe('Tytuł sekcji');
    expect(blockFieldText(block, 'fields.align.label', translate)).toBe('Położenie');
    expect(blockFieldText(block, 'fields.bold.options.true', translate)).toBeUndefined();
    expect(blockFieldText({ ownerModule: 'ksef' }, 'fields.align.label', translate)).toBe('Położenie');
  });
});
