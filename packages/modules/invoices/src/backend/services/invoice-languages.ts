import { z } from 'zod';
import type { OrderItemRecord, OrderRecord, TranslationLanguage } from '@endora-commerce/contracts';
import { lineNameWithVariant, supportedLanguageOf } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';
import { INVOICE_RENDER_LANGUAGE } from '../document/invoice-document-type.js';
import { INVOICES_SETTING_CODES } from '../../manifest.js';
import type { SettingsReader } from './seller-settings.js';

/** Issue #2556 — the languages a document is issued in: the seller's, then the buyer's or `null`. */
export interface InvoiceLanguages {
  readonly primary: string;
  readonly secondary: string | null;
}

/** Decides the languages of a document for an order, once, when it is issued. */
export interface InvoiceLanguagesResolver {
  forOrder(order: OrderRecord): Promise<InvoiceLanguages>;
}

const baseOf = (tag: string): string => tag.split(/[-_]/, 1)[0]!.trim().toLowerCase();

/** The pair, with no second language when both are one: `en-GB` beside `en-US` says nothing twice. */
export function languagePair(primary: string, buyer: string | null | undefined): InvoiceLanguages {
  return { primary, secondary: buyer && baseOf(buyer) !== baseOf(primary) ? buyer : null };
}

/**
 * The primary language is the setting of the order's channel; the second one is the language of the
 * messages about the order (`orderEmailLanguagePort`): the one it was placed in, or, for an order
 * that stores none, the account's or the channel's.
 */
export function createInvoiceLanguagesResolver(
  settings: SettingsReader,
  orderLanguage: (order: OrderRecord) => Promise<string>,
): InvoiceLanguagesResolver {
  return {
    async forOrder(order) {
      const primary = await settings.get(INVOICES_SETTING_CODES.PRIMARY_LANGUAGE, order.salesChannelId, z.string());
      return languagePair(primary.trim() || INVOICE_RENDER_LANGUAGE, await orderLanguage(order));
    },
  };
}

/** The pair a stored document was issued in; one issued before the two languages is in Polish only. */
export function storedLanguages(document: {
  primaryLanguage?: string | null | undefined;
  secondaryLanguage?: string | null | undefined;
}): InvoiceLanguages {
  return {
    primary: document.primaryLanguage ?? INVOICE_RENDER_LANGUAGE,
    secondary: document.secondaryLanguage ?? null,
  };
}

/** The languages this module's own texts are looked up in for a pair. */
export function proseLanguages(languages: InvoiceLanguages): {
  primary: TranslationLanguage;
  secondary: TranslationLanguage | null;
} {
  return {
    primary: supportedLanguageOf(languages.primary),
    secondary: languages.secondary === null ? null : messageLanguageOf(languages.secondary),
  };
}

/** A text for the second language, or `null` when there is none or it repeats the first. */
export function secondText(primary: string, secondary: string | null | undefined): string | null {
  return secondary && secondary !== primary ? secondary : null;
}

/** The name kept for `language`, else for another region of it. */
export function nameIn(names: Readonly<Record<string, string>> | null | undefined, language: string): string | null {
  if (!names) return null;
  const exact = names[language];
  if (exact) return exact;
  const base = baseOf(language);
  return Object.entries(names).find(([tag, name]) => name && baseOf(tag) === base)?.[1] ?? null;
}

/** A text of the order in the two languages of its invoice. */
export interface NamePair {
  readonly primary: string;
  readonly secondary: string | null;
}

/**
 * An order's own text beside the names it kept for its channel's languages. `own` is the one text
 * every order has, in the language it was placed in: the second one here, and the only one when the
 * order kept no name in the primary language (an older order, or a channel that does not offer it).
 * Never a name read from the catalogue today.
 */
function pairOf(own: string, primary: string | null, languages: InvoiceLanguages): NamePair {
  if (primary === null) return { primary: own, secondary: null };
  return { primary, secondary: languages.secondary === null ? null : secondText(primary, own) };
}

/** What an invoice line's name column holds. */
const LINE_NAME_LIMIT = 512;

/** The product's name on the line, with its packaging unit as the order's own name carries it. */
export function orderItemName(item: OrderItemRecord, fallback: string, languages: InvoiceLanguages): NamePair {
  // Issue #3558 — the variant's label after the name, in the same language as the name.
  const variant = item.variantSnapshot;
  const own = lineNameWithVariant(item.productSnapshot?.name ?? fallback, variant?.label, LINE_NAME_LIMIT);
  const kept = nameIn(item.productNames, languages.primary);
  if (kept === null) return pairOf(own, null, languages);
  const unit = item.packagingUnitSnapshot;
  const named = unit ? `${kept} (${nameIn(unit.names, languages.primary) ?? unit.name})` : kept;
  const label = variant ? (nameIn(variant.labels, languages.primary) ?? variant.label) : null;
  return pairOf(own, lineNameWithVariant(named, label, LINE_NAME_LIMIT), languages);
}

/** The packaging unit's name, or `null` for a line sold in pieces. */
export function orderItemUnit(item: OrderItemRecord, languages: InvoiceLanguages): NamePair | null {
  const unit = item.packagingUnitSnapshot;
  return unit ? pairOf(unit.name, nameIn(unit.names, languages.primary), languages) : null;
}

/** The payment method's name, or `null` for an order without one. */
export function paymentMethodName(order: OrderRecord, languages: InvoiceLanguages): NamePair | null {
  const method = order.paymentMethodSnapshot;
  return method?.name ? pairOf(method.name, nameIn(method.names, languages.primary), languages) : null;
}

/** Whether an invoice's line names the goods; a price reduction or a retained amount names them inside a sentence. */
export function isGoodsLine(line: { quantity: string; lineKind?: string | null }): boolean {
  return Number(line.quantity) !== 0 && (line.lineKind == null || line.lineKind === 'goods');
}
