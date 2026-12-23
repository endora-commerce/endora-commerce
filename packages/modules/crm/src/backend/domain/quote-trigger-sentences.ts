import type { TranslationLanguage } from '@endora-commerce/contracts';
import type { BuiltInQuoteTrigger } from './quote-triggers.js';

/**
 * The sentence a built-in trigger's move records as its reason when the quote carries no text
 * of its own (`specs/209-quote-led-crm/` FR-044, research R-06), resolved at write time in the
 * platform default language. They are `quoteLed.trigger.<code>.reason` of this module's bundles;
 * `quote-trigger-sentences.test.ts` holds this table equal to them. The bundle is what is read
 * ({@link quoteTriggerSentenceIn}); the table is its fallback.
 */
export const QUOTE_TRIGGER_SENTENCES: Readonly<Record<'en' | 'pl', Readonly<Record<BuiltInQuoteTrigger, string>>>> = {
  en: {
    shared: 'The quote was shared with the customer.',
    accepted: 'The customer accepted the quote.',
    converted: 'The quote was converted to an order.',
    rejected: 'The customer rejected the quote.',
    canceled: 'An operator canceled the quote.',
    draft_discarded: 'An operator discarded the unshared draft.',
    superseded: 'The quote was replaced by a quote derived from it.',
    expired: 'The quote expired.',
  },
  pl: {
    shared: 'Oferta została udostępniona klientowi.',
    accepted: 'Klient zaakceptował ofertę.',
    converted: 'Oferta została przekształcona w zamówienie.',
    rejected: 'Klient odrzucił ofertę.',
    canceled: 'Operator anulował ofertę.',
    draft_discarded: 'Operator odrzucił nieudostępniony szkic.',
    superseded: 'Oferta została zastąpiona ofertą utworzoną na jej bazie.',
    expired: 'Oferta wygasła.',
  },
};

/**
 * The table's sentence of `trigger` in `language` (`pl-PL` reads as `pl`); English otherwise;
 * `null` for a registered trigger. The fallback of {@link quoteTriggerSentenceIn}.
 */
export function quoteTriggerSentence(trigger: string, language: string | null): string | null {
  const table = language?.toLowerCase().startsWith('pl') ? QUOTE_TRIGGER_SENTENCES.pl : QUOTE_TRIGGER_SENTENCES.en;
  return Object.hasOwn(table, trigger) ? table[trigger as BuiltInQuoteTrigger] : null;
}

/** `_i18n`'s resolver: a key of a module's bundle in a language; `moduleId.key` when it has none. */
export type QuoteTriggerTranslate = (moduleId: string, key: string, language: TranslationLanguage) => Promise<string>;

/**
 * The sentence of `trigger` in `language`, any enabled translation language (issue #2605): this
 * module's `quoteLed.trigger.<code>.reason`, so an override from the Translations screen applies
 * and a language without the key reads English through `_i18n`'s own chain. The table's sentence
 * without `translate` or when the bundle answers its placeholder; `null` for a registered trigger,
 * which asks nothing.
 */
export async function quoteTriggerSentenceIn(
  trigger: string,
  language: TranslationLanguage,
  translate?: QuoteTriggerTranslate,
): Promise<string | null> {
  const fallback = quoteTriggerSentence(trigger, language);
  if (fallback === null || !translate) return fallback;
  const key = `quoteLed.trigger.${trigger}.reason`;
  const text = await translate('crm', key, language);
  return text.trim() && text !== `crm.${key}` && text !== key ? text : fallback;
}
