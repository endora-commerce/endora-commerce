import type { RfqStatus } from '@endora-commerce/contracts';

/**
 * Every text the quote PDF prints on its own — the line field catalogue's
 * names, the totals' names, the statuses, the built-in layout, the blocks'
 * default labels and the editor's sample — in the two languages the platform
 * ships (`specs/153-quote-request-pdf-template/research.md` R-20).
 *
 * Issue #2582: a document reads them from this module's bundle in its own
 * language (`backend/document/texts-in.ts`), so every language enabled on the
 * Languages screen and the wording set on the Translations screen reach the
 * PDF; each text's bundle key is {@link quoteDocumentTextKey}. This table is
 * their built-in answer, for when the bundle cannot give one, and the editor's
 * canvas draws it until the edited language's bundle has arrived.
 *
 * **A neutral layer: this file imports nothing**, and must stay so. It is shared
 * by `./backend` (the PDF) and `./admin` (the template editor's canvas), which
 * is why it sits in `src/document/` rather than under either layer — the shape
 * of a module package's `src/email/` layer, which runs in the send path and in
 * the admin's browser alike (`specs/141-module-block-renderers/` plan, item 15).
 * It is published on `./document` and compiles with the backend, as `email`
 * does; the admin program (browser, no Node types) type-checks it through the
 * canvas's import, so the backend's runtime cannot creep in (feature 091, R12).
 *
 * The one place Polish prose sits in this module's code for the PDF
 * (Constitution VIII: user-facing strings ship in Polish and English). An
 * operator's own labels in a template's language layout replace these.
 */

export type QuoteDocumentLanguage = 'en-US' | 'pl-PL';

export interface QuoteDocumentTexts {
  readonly fields: Readonly<Record<string, string>>;
  readonly groups: Readonly<Record<'line' | 'pricing' | 'product', string>>;
  readonly totals: Readonly<Record<string, string>>;
  /** Every status of the closed set, so a new one cannot print as its code (spec 219, FR-050). */
  readonly status: Readonly<Record<RfqStatus, string>> & Readonly<Record<string, string>>;
  readonly header: {
    readonly title: string;
    readonly number: string;
    readonly issueDate: string;
    readonly validUntil: string;
    readonly revision: string;
  };
  readonly parties: {
    readonly payer: string;
    readonly buyer: string;
    readonly taxId: string;
    readonly customer: string;
    readonly salesRep: string;
  };
  readonly notes: string;
  readonly details: string;
  readonly emptyLines: string;
  readonly netPricesNote: string;
  readonly attributeSample: string;
  /** The editor's sample quote — invented, in the language being edited. */
  readonly sample: {
    readonly headerNote: string;
    readonly channelName: string;
    readonly orderNumberLabel: string;
    readonly siteLabel: string;
    readonly siteValue: string;
    readonly packaging: string;
    readonly lineNote: string;
    /** Spec 208 — a sample line's description and the sample's separator. */
    readonly lineDescription: string;
    readonly separator: string;
    /** Feature 159 — the sample's two line groups. */
    readonly groupFasteners: string;
    readonly groupMounting: string;
  };
}

export const QUOTE_DOCUMENT_TEXTS: Readonly<Record<QuoteDocumentLanguage, QuoteDocumentTexts>> = {
  'en-US': {
    fields: {
      productName: 'Product',
      variant: 'Variant',
      sku: 'SKU',
      quantity: 'Quantity',
      packagingUnit: 'Packaging unit',
      packagingQuantity: 'Quantity in packaging units',
      listUnitPrice: 'List price',
      proposedUnitPrice: "Customer's proposed price",
      unitPrice: 'Price after discount',
      unitGrossPrice: 'Gross unit price',
      discountPercent: 'Discount %',
      unitDiscount: 'Unit discount',
      lineDiscount: 'Line discount',
      lineListValue: 'Value at list price',
      lineNet: 'Net value',
      vatRate: 'VAT rate',
      lineVat: 'VAT',
      lineGross: 'Gross value',
      lineNote: 'Line note',
      lineDescription: 'Description',
      productUrl: 'Product page URL',
    },
    groups: { line: 'Line', pricing: 'Pricing', product: 'Product attributes' },
    totals: {
      listTotal: 'Total at list prices',
      discountTotal: 'Discounts',
      netTotal: 'Total net',
      vatRate: 'VAT rate',
      vatTotal: 'VAT',
      grossTotal: 'Total gross',
    },
    status: {
      'Created from admin': 'Created by the sales team',
      Pending: 'Pending',
      Approved: 'Approved',
      Canceled: 'Canceled',
      Completed: 'Completed',
      Expired: 'Expired',
      Superseded: 'Superseded',
    },
    header: {
      title: 'Quote',
      number: 'Quote number:',
      issueDate: 'Date:',
      validUntil: 'Valid until:',
      revision: 'Revision:',
    },
    parties: { payer: 'Payer', buyer: 'Buyer', taxId: 'Tax ID:', customer: 'Contact', salesRep: 'Your sales representative' },
    notes: 'Notes',
    details: 'Details',
    emptyLines: 'This quote has no lines.',
    netPricesNote:
      'Prices are net unless stated otherwise. The VAT on the order may change with the billing address or the payer.',
    attributeSample: 'Example',
    sample: {
      headerNote: 'One delivery to the warehouse address. Please confirm by the end of the week.',
      channelName: 'B2B store',
      orderNumberLabel: 'Customer order number',
      siteLabel: 'Delivery site',
      siteValue: 'Main warehouse',
      packaging: 'Box of 100',
      lineNote: 'Cut to 0.5 m',
      lineDescription: 'Zinc-plated, class 8.8',
      separator: 'Ground floor',
      groupFasteners: 'Fasteners',
      groupMounting: 'Mounting',
    },
  },
  'pl-PL': {
    fields: {
      productName: 'Produkt',
      variant: 'Wariant',
      sku: 'SKU',
      quantity: 'Ilość',
      packagingUnit: 'Opakowanie',
      packagingQuantity: 'Ilość w opakowaniach',
      listUnitPrice: 'Cena katalogowa',
      proposedUnitPrice: 'Cena proponowana przez klienta',
      unitPrice: 'Cena po rabacie',
      unitGrossPrice: 'Cena jedn. brutto',
      discountPercent: 'Rabat %',
      unitDiscount: 'Rabat na sztuce',
      lineDiscount: 'Rabat pozycji',
      lineListValue: 'Wartość wg cennika',
      lineNet: 'Wartość netto',
      vatRate: 'Stawka VAT',
      lineVat: 'VAT',
      lineGross: 'Wartość brutto',
      lineNote: 'Uwagi do pozycji',
      lineDescription: 'Opis',
      productUrl: 'Adres strony produktu',
    },
    groups: { line: 'Pozycja', pricing: 'Ceny', product: 'Atrybuty produktu' },
    totals: {
      listTotal: 'Razem wg cennika',
      discountTotal: 'Rabaty',
      netTotal: 'Razem netto',
      vatRate: 'Stawka VAT',
      vatTotal: 'VAT',
      grossTotal: 'Razem brutto',
    },
    status: {
      'Created from admin': 'Utworzone przez dział sprzedaży',
      Pending: 'Oczekujące',
      Approved: 'Zatwierdzone',
      Canceled: 'Anulowane',
      Completed: 'Zrealizowane',
      Expired: 'Wygasłe',
      Superseded: 'Zastąpione',
    },
    header: {
      title: 'Oferta',
      number: 'Numer oferty:',
      issueDate: 'Data:',
      validUntil: 'Ważna do:',
      revision: 'Wersja:',
    },
    parties: { payer: 'Płatnik', buyer: 'Nabywca', taxId: 'NIP:', customer: 'Osoba kontaktowa', salesRep: 'Twój opiekun handlowy' },
    notes: 'Uwagi',
    details: 'Szczegóły',
    emptyLines: 'Ta oferta nie ma pozycji.',
    netPricesNote:
      'Ceny netto, o ile nie zaznaczono inaczej. VAT w zamówieniu może się zmienić w zależności od adresu rozliczeniowego lub płatnika.',
    attributeSample: 'Przykład',
    sample: {
      headerNote: 'Dostawa jednorazowa na adres magazynu. Prosimy o potwierdzenie do końca tygodnia.',
      channelName: 'Sklep B2B',
      orderNumberLabel: 'Numer zamówienia klienta',
      siteLabel: 'Miejsce dostawy',
      siteValue: 'Magazyn główny',
      packaging: 'Karton 100 szt.',
      lineNote: 'Cięte na 0,5 m',
      lineDescription: 'Ocynkowane, klasa 8.8',
      separator: 'Parter',
      groupFasteners: 'Elementy złączne',
      groupMounting: 'Montaż',
    },
  },
};

/** The texts of a language: exact, else the same primary language, else English. */
export function quoteDocumentTexts(language: string): QuoteDocumentTexts {
  return isPolish(language) ? QUOTE_DOCUMENT_TEXTS['pl-PL'] : QUOTE_DOCUMENT_TEXTS['en-US'];
}

function isPolish(language: string): boolean {
  return language === 'pl-PL' || language.split('-')[0]?.toLowerCase() === 'pl';
}

/** A boolean attribute or custom-field value as printed: yes, then no. */
export type QuoteBooleanTexts = readonly [yes: string, no: string];

/** The built-in yes and no of a language (bundle keys `documentTexts.booleans.yes` / `.no`). */
export function quoteBooleanTexts(language: string): QuoteBooleanTexts {
  return isPolish(language) ? ['Tak', 'Nie'] : ['Yes', 'No'];
}

/**
 * The bundle key a text is read from, by its path in {@link QuoteDocumentTexts}
 * (`header.title`, `status.Approved`, `fields.unitPrice`). The blocks' labels
 * are the keys the editor already labelled them with; every other text is
 * `documentTexts.<path>`, a status by a key of its own.
 */
export function quoteDocumentTextKey(path: string): string {
  const block = BLOCK_KEYS[path];
  if (block) return block;
  if (path.startsWith('status.')) {
    const status = path.slice('status.'.length);
    return `documentTexts.status.${STATUS_KEYS[status] ?? status}`;
  }
  return `documentTexts.${path}`;
}

/** The built-in text at `path` for `language`, or `''` for a path the table does not hold. */
export function quoteBuiltInText(path: string, language: string): string {
  let node: unknown = quoteDocumentTexts(language);
  for (const segment of path.startsWith('status.') ? ['status', path.slice('status.'.length)] : path.split('.')) {
    node = node && typeof node === 'object' ? (node as Record<string, unknown>)[segment] : undefined;
  }
  return typeof node === 'string' ? node : '';
}

const BLOCK_KEYS: Readonly<Record<string, string>> = {
  'header.title': 'documentBlocks.header.title',
  'header.number': 'documentBlocks.header.number',
  'header.issueDate': 'documentBlocks.header.issueDate',
  'header.validUntil': 'documentBlocks.header.validUntil',
  'header.revision': 'documentBlocks.header.revision',
  'parties.payer': 'documentBlocks.parties.payer',
  'parties.buyer': 'documentBlocks.parties.buyer',
  'parties.taxId': 'documentBlocks.parties.taxId',
  'parties.customer': 'documentBlocks.parties.customer',
  'parties.salesRep': 'documentBlocks.parties.salesRep',
  notes: 'documentBlocks.notes.label',
  details: 'documentBlocks.details.heading',
};

/** A status's key: the stored status names are not key segments (`Created from admin`). */
const STATUS_KEYS: Readonly<Record<string, string>> = {
  'Created from admin': 'createdFromAdmin',
  Pending: 'pending',
  Approved: 'approved',
  Canceled: 'canceled',
  Completed: 'completed',
  Expired: 'expired',
  Superseded: 'superseded',
};

/**
 * A per-locale label (an attribute's, a custom field's): exact language, then
 * one with the same primary subtag, then English, then the fallback.
 */
export function localized(labels: Readonly<Record<string, string>> | undefined, language: string, fallback: string): string {
  if (!labels) return fallback;
  const exact = labels[language];
  if (exact) return exact;
  const primary = language.split('-')[0]?.toLowerCase();
  const sameBase = Object.keys(labels).find((key) => key.split('-')[0]?.toLowerCase() === primary && labels[key]);
  if (sameBase) return labels[sameBase]!;
  return labels['en-US'] || labels['en'] || fallback;
}
