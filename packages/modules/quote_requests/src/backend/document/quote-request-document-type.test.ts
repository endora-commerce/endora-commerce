import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import {
  documentTemplateContentSchema,
  itemsTablePropsSchema,
  mergeFieldKeyRe,
  rfqStatusSchema,
  type DocumentRenderContext,
} from '@endora-commerce/contracts';
import { createQuoteRequestDocumentType, QUOTE_REQUEST_BLOCK_NAMES } from './quote-request-document-type.js';
import { quoteLineItems } from './quote-lines.js';
import { sampleQuoteRequestData } from './sample.js';
import { QUOTE_DOCUMENT_TEXTS } from '../../document/texts.js';

/** T027 — the registration the facility receives. Rendering through the facility is the contract suite's. */

const type = createQuoteRequestDocumentType({ attributes: async () => [] });
const context = (language: string): DocumentRenderContext => ({
  documentType: type.code,
  language,
  salesChannelId: null,
  preview: false,
  pageWidth: 531,
  timeZone: 'Europe/Warsaw',
});

describe('the Quote request document type', () => {
  it('per-document selection, four quote blocks, every core block, every language, one collection', () => {
    expect(type.code).toBe('quote_requests.quote_request');
    expect(type.moduleId).toBe('quote_requests');
    expect(type.selection).toBe('per_document');
    expect(type.coreBlocks).toBe('all');
    expect(type.languages).toBeUndefined();
    expect(type.blocks().map((b) => b.name)).toEqual([...QUOTE_REQUEST_BLOCK_NAMES]);
    expect(type.collections?.map((c) => c.key)).toEqual(['lines']);
  });

  it('ships a valid built-in layout in English and Polish; its table settings pass the facility schema', () => {
    const content = documentTemplateContentSchema.parse(type.defaultContent());
    expect(Object.keys(content.languages)).toEqual(['en-US', 'pl-PL']);
    for (const tree of Object.values(content.languages)) {
      const table = tree.content.find((node) => node.type === 'document_templates.ItemsTable');
      expect(itemsTablePropsSchema.safeParse(table?.props).success).toBe(true);
      expect(tree.content.map((node) => node.type)).toEqual([
        'quote_requests.QuoteHeader',
        'quote_requests.QuoteParties',
        'quote_requests.QuoteNotes',
        'document_templates.ItemsTable',
        'quote_requests.QuoteDetails',
        'document_templates.Text',
      ]);
    }
    const pl = JSON.stringify(content.languages['pl-PL']);
    for (const english of [QUOTE_DOCUMENT_TEXTS['en-US'].header.title, QUOTE_DOCUMENT_TEXTS['en-US'].netPricesNote]) {
      expect(pl).not.toContain(`"${english}"`);
    }
    expect(type.defaultContent()).not.toBe(type.defaultContent());
  });

  it('declares the fourteen merge fields of FR-023 and resolves them from the data', () => {
    expect(type.variables?.map((v) => v.key)).toHaveLength(14);
    for (const variable of type.variables ?? []) expect(mergeFieldKeyRe.test(variable.key)).toBe(true);
    const values = type.resolveVariables!(sampleQuoteRequestData('en-US'), context('en-US'));
    expect(values).toMatchObject({
      quoteNumber: 'QR-000153',
      validUntil: 'November 16, 2026',
      revisionNumber: '2',
      status: 'Approved',
      organizationName: 'Example Industries',
      organizationTaxId: 'PL1234567890',
      customerName: 'Anna Example',
      salesRepName: 'Jan Sample',
      channelName: 'B2B store',
    });
    expect(values['netTotal']).toMatch(/^PLN/);
    const pl = type.resolveVariables!(sampleQuoteRequestData('pl-PL'), context('pl-PL'));
    expect(pl['status']).toBe('Zatwierdzone');
    expect(pl['grossTotal']).toMatch(/zł$/);
  });

  it('prints a Superseded quote’s status in the layout’s language (spec 219, FR-050), and every status by a name', () => {
    const superseded = (language: string) => {
      const data = sampleQuoteRequestData(language);
      return type.resolveVariables!({ ...data, quote: { ...data.quote, status: 'Superseded' } }, context(language))['status'];
    };
    expect(superseded('en-US')).toBe('Superseded');
    expect(superseded('pl-PL')).toBe('Zastąpione');
    for (const language of ['en-US', 'pl-PL'] as const) {
      for (const status of rfqStatusSchema.options) {
        expect(QUOTE_DOCUMENT_TEXTS[language].status[status], `${language}: ${status}`).toEqual(expect.any(String));
      }
    }
  });

  it('a value the quote does not have resolves empty, never a placeholder', () => {
    const data = sampleQuoteRequestData('en-US');
    const values = type.resolveVariables!(
      { ...data, salesRep: null, quote: { ...data.quote, expiresAt: null }, lines: [{ ...data.lines[0]!, agreedUnitPrice: null }] },
      context('en-US'),
    );
    expect(values).toMatchObject({ salesRepName: null, validUntil: null, netTotal: null, grossTotal: null });
  });

  it('the sample quote has five priced lines, two discounted, one packed, one with a note', () => {
    const sample = sampleQuoteRequestData('en-US');
    const items = quoteLineItems(sample);
    expect(items).toHaveLength(5);
    expect(items.filter((i) => i.values['discountPercent'] !== null)).toHaveLength(2);
    expect(sample.lines.filter((l) => l.packagingUnitName)).toHaveLength(1);
    expect(sample.lines.filter((l) => l.lineNote)).toHaveLength(1);
    expect(sample.lines.every((l) => l.agreedUnitPrice !== null)).toBe(true);
  });
});

/** Issue #3418 — a long name kept some 80 pt of the table once every optional column printed. */
describe('the built-in layout’s product column', () => {
  it('prints the variant, the SKU and the packaging unit under the name, and none as a column', () => {
    const content = documentTemplateContentSchema.parse(type.defaultContent());
    for (const language of ['en-US', 'pl-PL'] as const) {
      const table = content.languages[language]!.content.find((node) => node.type === 'document_templates.ItemsTable')!;
      const { columns } = table.props as { columns: { field: string; under?: unknown[] }[] };
      expect(columns.map((column) => column.field)).toEqual([
        'row.number', 'productName', 'quantity', 'listUnitPrice', 'discountPercent', 'unitPrice', 'vatRate', 'lineNet', 'lineGross',
      ]);
      const label = QUOTE_DOCUMENT_TEXTS[language].fields;
      expect(columns[1]!.under).toEqual(
        ['variant', 'sku', 'packagingUnit'].map((field) => ({ field, label: label[field], visibleWhen: { op: 'has_value' } })),
      );
    }
  });
});

/** `specs/208-quote-line-editing/` T052 — the built-in layout prints the description after the note. */
describe('208 — the built-in layout’s detail row', () => {
  it('holds the note, then the labelled description, in both trees; the collection declares dividers', () => {
    const content = documentTemplateContentSchema.parse(type.defaultContent());
    for (const [language, label] of [['en-US', 'Description'], ['pl-PL', 'Opis']] as const) {
      const table = content.languages[language]!.content.find((node) => node.type === 'document_templates.ItemsTable')!;
      const detailRow = (table.props as { detailRow: { enabled: boolean; entries: unknown[] } }).detailRow;
      expect(detailRow.enabled).toBe(true);
      expect(detailRow.entries).toEqual([
        { field: 'lineNote', label: '', visibleWhen: { op: 'has_value' } },
        { field: 'lineDescription', label, visibleWhen: { op: 'has_value' } },
      ]);
    }
    const lines = type.collections!.find((collection) => collection.key === 'lines')!;
    expect(lines.dividers?.(sampleQuoteRequestData('en-US'))).toHaveLength(1);
  });
});

/**
 * Issue #2582 — a document in any enabled language prints the quote's own
 * labels and its status from this module's bundle, Translations-screen wording
 * included; English fills a word nobody translated.
 */
describe('the Quote request document in any enabled language (issue #2582)', () => {
  const GERMAN: Readonly<Record<string, string>> = {
    'documentBlocks.header.title': 'Angebot',
    'documentBlocks.header.number': 'Angebotsnummer:',
    'documentTexts.status.approved': 'Genehmigt',
    'documentTexts.sample.groupFasteners': 'Befestigungselemente',
  };
  const translate = vi.fn(async (key: string, language: string) =>
    language === 'de' && GERMAN[key] ? GERMAN[key] : `quote_requests.${key}`,
  );
  const german = createQuoteRequestDocumentType({ attributes: async () => [], translate });
  let unregister: () => void;
  beforeEach(() => {
    translate.mockClear();
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
  });
  afterEach(() => unregister());

  it('a de-DE render prints the German header and status', async () => {
    const data = sampleQuoteRequestData('en-US');
    const prepared = await german.prepareRender!(data, { placedBlocks: null, preview: false, language: 'de-DE' });
    const header = german.blocks().find((block) => block.name === 'quote_requests.QuoteHeader')!;
    const node = header.render({
      props: {},
      data,
      prepared,
      language: 'de-DE',
      context: context('de-DE'),
      interpolate: (text) => text,
    }) as { stack: { text: string }[] };
    expect(node.stack[0]!.text).toBe('Angebot');
    expect(node.stack[1]!.text).toBe('Angebotsnummer: QR-000153');
    expect(german.resolveVariables!(data, context('de-DE'), prepared)['status']).toBe('Genehmigt');
  });

  it('reads the wording at the quote’s own channel, whoever triggers the render', async () => {
    const data = sampleQuoteRequestData('en-US');
    await german.prepareRender!(data, { placedBlocks: null, preview: false, language: 'de-DE' });
    expect(translate).toHaveBeenCalledWith('documentBlocks.header.title', 'de', undefined, { channel: data.channel!.id });
  });

  it('the editor’s sample names its groups in the edited language', async () => {
    const sample = await german.sampleData('de-DE');
    expect(sample.groups[0]!.name).toBe('Befestigungselemente');
  });
});
