import type { BuiltInQuoteTrigger } from './quote-triggers.js';

/**
 * The sentence a built-in trigger's move records as its reason when the quote carries no text
 * of its own (`specs/203-quote-led-crm/` FR-044, research R-06), resolved at write time in the
 * platform default language. They are `quoteLed.trigger.<code>.reason` of this module's bundles;
 * `quote-trigger-sentences.test.ts` holds this table equal to them.
 */
export const QUOTE_TRIGGER_SENTENCES: Readonly<Record<'en' | 'pl', Readonly<Record<BuiltInQuoteTrigger, string>>>> = {
  en: {
    shared: 'The quote was shared with the customer.',
    accepted: 'The customer accepted the quote.',
    converted: 'The quote was converted to an order.',
    rejected: 'The customer rejected the quote.',
    canceled: 'An operator canceled the quote.',
    draft_discarded: 'An operator discarded the unshared draft.',
    expired: 'The quote expired.',
  },
  pl: {
    shared: 'Oferta została udostępniona klientowi.',
    accepted: 'Klient zaakceptował ofertę.',
    converted: 'Oferta została przekształcona w zamówienie.',
    rejected: 'Klient odrzucił ofertę.',
    canceled: 'Operator anulował ofertę.',
    draft_discarded: 'Operator odrzucił nieudostępniony szkic.',
    expired: 'Oferta wygasła.',
  },
};

/** The sentence of `trigger` in `language` (`pl-PL` reads as `pl`); English otherwise; `null` for a registered trigger. */
export function quoteTriggerSentence(trigger: string, language: string | null): string | null {
  const table = language?.toLowerCase().startsWith('pl') ? QUOTE_TRIGGER_SENTENCES.pl : QUOTE_TRIGGER_SENTENCES.en;
  return Object.hasOwn(table, trigger) ? table[trigger as BuiltInQuoteTrigger] : null;
}
