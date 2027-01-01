import { unitPriceFractionDigits } from '@endora-commerce/contracts';

/**
 * How the admin panel writes figures that a person reads (issue #3882): the
 * **panel's language** decides the decimal sign, the grouping, and where the
 * currency stands — `1234,56 zł` in Polish, `PLN 1,234.56` in English. Pass the
 * admin UI language (`useTranslationContext().language`).
 *
 * For display only. A figure that is typed, compared, sorted, exported or sent
 * keeps its own form; a number field takes `numberFieldText`.
 */

const formats = new Map<string, Intl.NumberFormat>();

/** One formatter per shape, built once: a long list writes thousands of figures a render. */
function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${options.style ?? ''}|${options.currency ?? ''}|${options.minimumFractionDigits ?? ''}|${options.maximumFractionDigits ?? ''}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, options);
    formats.set(key, format);
  }
  return format;
}

/** The minus sign (U+2212): as wide as a plus, and never where a line may break. */
const MINUS = '\u2212';

/** One form of a negative figure in every language; a figure that rounds to zero has no sign. */
function written(format: Intl.NumberFormat, value: number): string {
  const parts = format.formatToParts(value);
  const zero = !parts.some((part) => (part.type === 'integer' || part.type === 'fraction') && /[1-9]/.test(part.value));
  return parts.map((part) => (part.type === 'minusSign' ? (zero && Number.isFinite(value) ? '' : MINUS) : part.value)).join('');
}

/**
 * Representative BCP-47 locale per ISO-4217 currency. Keeps the number and
 * symbol conventions aligned with the currency's home country.
 */
const LOCALE_BY_CURRENCY: Record<string, string> = {
  PLN: 'pl-PL',
  EUR: 'de-DE',
  USD: 'en-US',
  GBP: 'en-GB',
  CHF: 'de-CH',
  CZK: 'cs-CZ',
  SEK: 'sv-SE',
  NOK: 'nb-NO',
  DKK: 'da-DK',
  HUF: 'hu-HU',
  RON: 'ro-RO',
  UAH: 'uk-UA',
};

export function localeForCurrency(currency: string): string {
  return LOCALE_BY_CURRENCY[currency.toUpperCase()] ?? 'en-US';
}

/** What a formatted amount is. */
export interface FormatMoneyOptions {
  /**
   * The amount is a **unit price** (owner ruling of 2026-10-25): it shows two
   * places when its third and fourth are zero, otherwise its significant
   * places, up to four (`0,0125 zł`, `1,50 zł`, `1,505 zł`) —
   * `unitPriceFractionDigits` from `@endora-commerce/contracts`, the one rule
   * every surface shares. A line value or a total is not one and shows two.
   */
  unitPrice?: boolean;
}

/** @deprecated Pass the admin UI language; the form that follows the currency will be removed (#3882). */
export function formatMoney(amount: number, currency: string): string;
/**
 * A money amount in the admin UI language, currency included. A negative one
 * starts with `\u2212`, and the space beside the currency does not break.
 *
 * Always pass `language`. Calling it without one is **deprecated**: it follows
 * the currency's home country (`1234,56 zł` in an English panel), and will be
 * removed in a later release (#3882). Inside this repository such a call fails
 * `admin/test/unit/no-browser-locale-numbers.test.ts`.
 *
 * @param amount   decimal amount (not minor units), e.g. `1234.56`
 * @param currency ISO-4217 code, e.g. `PLN`
 * @param language the admin UI language
 * @param options  `{ unitPrice: true }` for a unit price (see {@link FormatMoneyOptions}).
 */
export function formatMoney(amount: number, currency: string, language: string | undefined, options?: FormatMoneyOptions): string;
export function formatMoney(amount: number, currency: string, language?: string, options: FormatMoneyOptions = {}): string {
  const given = language !== undefined && language.trim() !== '';
  const digits = options.unitPrice && Number.isFinite(amount) ? unitPriceFractionDigits(amount) : 2;
  try {
    const format = numberFormat(given ? language : localeForCurrency(currency), {
      style: 'currency',
      currency,
      ...(options.unitPrice ? { minimumFractionDigits: 2, maximumFractionDigits: digits } : {}),
    });
    return given ? written(format, amount) : format.format(amount);
  } catch {
    // Unknown/invalid currency code — fall back to a plain number + code.
    return `${amount.toFixed(digits)} ${currency}`;
  }
}

/** A plain figure (a count, a quantity) in the admin UI language, with at most `digits` places (3 by default). */
export function formatNumber(value: number, language: string, digits = 3): string {
  return written(numberFormat(language, { maximumFractionDigits: digits }), value);
}

/**
 * A rate in the admin UI language, from a **share**: `0.23` is `23%`. At most
 * two places and no trailing zeros, so `0.055` is `5.5%`.
 */
export function formatPercent(share: number, language: string): string {
  return written(numberFormat(language, { style: 'percent', maximumFractionDigits: 2 }), share);
}
