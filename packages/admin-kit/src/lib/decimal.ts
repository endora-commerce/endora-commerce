/**
 * Reading and writing a typed decimal (issues #3808 and #3817). A comma and a dot are both the
 * decimal sign, whatever the language of the admin or of the browser.
 */

const NUMBER = /^-?(\d+([.,]\d*)?|[.,]\d+)$/;
/** Thousands set apart by a space, as Polish writes them: `1 500,50`. */
const SPACED_THOUSANDS = /^-?\d{1,3}(\s\d{3})+([.,]\d+)?$/;

/** The number a text says, or `null` when it is not one. Nothing is cut to make it one. */
export function readNumber(text: string): number | null {
  const plain = plainDecimal(text);
  return plain === null ? null : Number(plain);
}

/** The text of a number with a dot as the decimal sign and its digits as typed (`1 500,50` is `1500.50`), or `null`. */
export function plainDecimal(text: string): string | null {
  const typed = text.trim();
  if (!NUMBER.test(typed) && !SPACED_THOUSANDS.test(typed)) return null;
  return typed.replace(/\s/g, '').replace(',', '.').replace(/\.$/, '');
}

/** The decimal sign the language writes. */
export function decimalSign(language: string): string {
  try {
    return new Intl.NumberFormat(language).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.';
  } catch {
    // A language tag `Intl` does not know.
    return '.';
  }
}
