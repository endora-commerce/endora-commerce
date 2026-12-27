import type { InvoiceDocumentData } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';

import { sampleInvoiceDetail } from '../pdf-components/sample.js';
import { createInvoiceDocumentType } from './invoice-document-type.js';

/**
 * Issue #2457 — the labels an invoice PDF draws are read in the document's
 * language when that is an enabled translation language, so an operator's
 * German wording reaches a German document; a language that is not enabled
 * reads English. (Invoices themselves are still printed in Polish:
 * `INVOICE_RENDER_LANGUAGE` is not changed by this.)
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

async function languagesAskedFor(documentLanguage: string): Promise<string[]> {
  const asked: string[] = [];
  const type = createInvoiceDocumentType({
    contributed: { present: () => [] } as never,
    loadAssetImage: async () => null,
    translate: async (key, language) => {
      asked.push(language);
      return `invoices.${key}`;
    },
  });
  const header = type.blocks().find((block) => block.name === 'invoices.InvoiceHeader')!;
  const data: InvoiceDocumentData = { invoice: { ...sampleInvoiceDetail(), kind: 'invoice' }, amountLocale: 'pl' };
  await header.render({
    props: {},
    data,
    prepared: await type.prepareRender!(data, { placedBlocks: null, preview: false, language: documentLanguage }),
    language: documentLanguage,
    context: {} as never,
    interpolate: (text) => text,
  });
  return [...new Set(asked)];
}

describe('invoice PDF labels — enabled languages', () => {
  it('reads the labels in an enabled document language', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(await languagesAskedFor('de-DE')).toEqual(['de']);
    expect(await languagesAskedFor('de-AT')).toEqual(['de']);
  });

  it('reads them in English when the language is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(await languagesAskedFor('de-DE')).toEqual(['en']);
  });
});
