import type { TranslationLanguage } from '@endora-commerce/contracts';

/** An amount of two places with the decimal mark `language` writes (`2,00` in Polish and German, `2.00` in English), no grouping. */
export function withDecimalMark(amount: string, language: TranslationLanguage): string {
  const mark = new Intl.NumberFormat(language).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.';
  return amount.replace('.', mark);
}
