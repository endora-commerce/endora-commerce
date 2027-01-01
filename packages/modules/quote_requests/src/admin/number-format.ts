import { useMemo } from 'react';
import { unitPriceFractionDigits } from '@endora-commerce/contracts';
import { useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { formatMoney, formatPercent } from '@endora-commerce/admin-kit/lib';

/**
 * Feature 146, review fix round 1 (part B, N3) — the one money and percent
 * formatting of the admin quote request screens: two decimals in the **admin
 * language's** conventions (`120.00` in English, `120,00` in Polish). An amount
 * with its currency is the kit's `formatMoney`, as everywhere in the panel
 * (issue #3882); what is here beside it is an amount without a currency, for a
 * column or a sentence that names it, and a difference with its sign.
 */

const MINUS = '−';

export interface RfqNumberFormat {
  /** `1,234.50` / `1 234,50`. */
  amount: (n: number) => string;
  /** `PLN 1,234.50` / `1234,50 zł`. */
  money: (n: number, currency: string) => string;
  /**
   * A unit price: its significant places, up to four, at least two (owner
   * ruling of 2026-10-25) — `0.0125`, `1.50`, `1.505`.
   */
  unitAmount: (n: number) => string;
  /** {@link unitAmount} with the currency: `PLN 0.0125`. */
  unitMoney: (n: number, currency: string) => string;
  /** `−20.00`, `+12.00`, `0.00` — the sign spelled out, never carried by colour alone. */
  signedAmount: (n: number) => string;
  /**
   * {@link signedAmount} for a difference of unit prices: its significant
   * places, up to four, at least two — `−0.0001`, `+12.00` (issue #430).
   */
  signedUnitAmount: (n: number) => string;
  /** {@link signedUnitAmount} with the currency: `−PLN 20.00`, `+PLN 12.00`. */
  signedUnitMoney: (n: number, currency: string) => string;
  /** `−16.67%`, `+10%`, `0%`, from a **percentage**. */
  signedPercent: (n: number) => string;
}

export function rfqNumberFormat(language: string): RfqNumberFormat {
  const numbers = new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const amount = (n: number): string => numbers.format(n);
  const withSign = (n: number, magnitude: string): string => {
    if (n > 0) return `+${magnitude}`;
    if (n < 0) return `${MINUS}${magnitude}`;
    return magnitude;
  };
  const signed = (n: number): string => withSign(n, numbers.format(Math.abs(n)));
  // Issue #943 — one formatter per number of places, built once: a 1,000-line quote formats
  // thousands of unit prices a render, and building a formatter costs about 30 µs each time.
  const unitFormatters = new Map<number, Intl.NumberFormat>();
  const unitAmount = (n: number): string => {
    const places = Number.isFinite(n) ? unitPriceFractionDigits(n) : 2;
    let formatter = unitFormatters.get(places);
    if (!formatter) {
      formatter = new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: places });
      unitFormatters.set(places, formatter);
    }
    return formatter.format(n);
  };
  const noPercent = formatPercent(0, language);
  return {
    amount,
    money: (n, currency) => formatMoney(n, currency, language),
    unitAmount,
    unitMoney: (n, currency) => formatMoney(n, currency, language, { unitPrice: true }),
    signedAmount: signed,
    signedUnitAmount: (n) => withSign(n, unitAmount(Math.abs(n))),
    signedUnitMoney: (n, currency) => `${n > 0 ? '+' : ''}${formatMoney(n, currency, language, { unitPrice: true })}`,
    // The sign follows the rounded figure: a difference that rounds to nothing reads `0%`, not `+0%`.
    signedPercent: (n) => {
      const text = formatPercent(n / 100, language);
      return n > 0 && text !== noPercent ? `+${text}` : text;
    },
  };
}

/** {@link rfqNumberFormat} in the admin's current language, built once per language. */
export function useRfqNumberFormat(): RfqNumberFormat {
  const { language } = useTranslationContext();
  return useMemo(() => rfqNumberFormat(language), [language]);
}
