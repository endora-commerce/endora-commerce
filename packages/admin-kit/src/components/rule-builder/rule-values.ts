/**
 * What a rule condition's typed value means (issue #3808). Pure, so that every reading the builder
 * shows and stores can be asserted without a screen.
 *
 * A comma and a dot are both the decimal sign of a number. Only a list is split: at a semicolon, at
 * a new line, and at a comma followed by a space.
 */

/** How the values of a condition are entered. */
export type ValueShape = 'none' | 'one' | 'two' | 'list';

const NUMBER = /^-?(\d+([.,]\d*)?|[.,]\d+)$/;
/** Thousands set apart by a space, as Polish writes them: `1 500,50`. */
const SPACED_THOUSANDS = /^-?\d{1,3}(\s\d{3})+([.,]\d+)?$/;
const SEPARATOR = /;|\r?\n|,\s+/;

/** The number a text says, or `null` when it is not one. Nothing is cut to make it one. */
export function readNumber(text: string): number | null {
  const typed = text.trim();
  if (!NUMBER.test(typed) && !SPACED_THOUSANDS.test(typed)) return null;
  return Number(typed.replace(/\s/g, '').replace(',', '.'));
}

/** Whether a stored value is a number as the builder stores one; a decimal comma is only ever typed. */
export function isStoredNumber(value: string | number | boolean): boolean {
  return typeof value === 'number' ? Number.isFinite(value) : /^-?\d+(\.\d+)?$/.test(String(value).trim());
}

export type ListReading =
  | { ok: true; values: string[] }
  | { ok: false; problem: 'number' | 'ambiguous'; text: string };

/**
 * The values of a typed list. In a list of numbers a lone `10,5` is one number or two, and the
 * reader is asked which; beside another separator it can only be one.
 */
export function readList(text: string, numeric: boolean): ListReading {
  const separated = SEPARATOR.test(text);
  const parts = text
    .split(SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (!numeric) return { ok: true, values: parts };
  const values: string[] = [];
  for (const part of parts) {
    if (!separated && part.includes(',') && part.split(',').every((piece) => readNumber(piece) !== null)) {
      return { ok: false, problem: 'ambiguous', text: part };
    }
    const number = readNumber(part);
    if (number === null) return { ok: false, problem: 'number', text: part };
    values.push(String(number));
  }
  return { ok: true, values };
}

/** A number as the reader's language writes it: a whole number as it is, a fraction with two places or more. */
export function writeNumber(value: number, language: string): string {
  return new Intl.NumberFormat(language, {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 10,
  }).format(value);
}

/** The number for a field: the language's decimal sign and no thousands separator, as it would be typed. */
export function numberFieldText(value: string | number | boolean, language: string): string {
  const number = typeof value === 'number' ? value : readNumber(String(value));
  if (number === null) return String(value);
  return new Intl.NumberFormat(language, { useGrouping: false, maximumFractionDigits: 10 }).format(number);
}

/** The number two whole numbers were, if a decimal sign was taken for a separator: 500 and 50 were 500.50. */
function rejoin(whole: number | null, fraction: number | null): number | null {
  if (whole === null || fraction === null || !Number.isInteger(whole)) return null;
  if (!Number.isInteger(fraction) || fraction <= 0) return null;
  return Number(`${whole}.${fraction}`);
}

/** What the values of a condition that holds too many were probably meant to be, or `null`. */
export function probablyMeant(values: ReadonlyArray<string | number | boolean>, shape: ValueShape): number[] | null {
  const numbers = values.map((value) => (typeof value === 'number' ? value : readNumber(String(value))));
  if (shape === 'one' && numbers.length === 2) {
    const one = rejoin(numbers[0]!, numbers[1]!);
    return one === null ? null : [one];
  }
  if (shape === 'two' && numbers.length === 4) {
    const low = rejoin(numbers[0]!, numbers[1]!);
    const high = rejoin(numbers[2]!, numbers[3]!);
    return low === null || high === null || low > high ? null : [low, high];
  }
  return null;
}
