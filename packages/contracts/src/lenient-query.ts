import { z } from 'zod';

/**
 * Query fields of routes that read them by hand before they had a schema (issue #3744). Each publishes
 * the form a client should send and still reads every value the route took: a number out of its bounds is
 * moved to the nearest one, an empty value is no value, and where a field is repeated its first number
 * counts. Not for a new route: that one states its bounds and refuses the rest.
 */

/** `inner` is what the document shows; `read` brings what the route took before into that form. */
export const lenient = <T extends z.ZodType>(read: (value: unknown) => unknown, inner: T) =>
  z.preprocess(read, inner.optional()).optional();

/** `2`, `2abc` and a repeated `2&5` are 2; an unreadable value is `unreadable`, and `NaN` is refused. */
function integerOf(value: unknown, unreadable: number): number {
  const read = Number.parseInt(String(value), 10);
  return Number.isNaN(read) ? unreadable : read;
}

interface LenientNumber {
  readonly min: number;
  readonly max?: number;
  /** What a value that is no number counts as. Absent, it is refused. */
  readonly unreadable?: number;
  /** What `0` counts as, where that is not the nearest bound. */
  readonly zero?: number;
}

/**
 * A page number or a page size. A page past the safe integers is refused: no list is that long, and the
 * offset made of it is no number PostgreSQL takes.
 */
export const lenientInteger = ({ min, max, unreadable = Number.NaN, zero }: LenientNumber) =>
  lenient(
    (value) => {
      if (value === undefined || value === '') return undefined;
      const read = integerOf(value, unreadable);
      if (read === 0 && zero !== undefined) return zero;
      return Math.min(Math.max(read, min), max ?? Number.POSITIVE_INFINITY);
    },
    max === undefined ? z.number().int().min(min) : z.number().int().min(min).max(max),
  );

/** A quantity, as a number may be written: whatever is none, or is below 1, counts as 1. */
export const lenientQuantity = () =>
  lenient(
    (value) => (value === undefined ? undefined : Math.min(Math.max(Number(value) || 1, 1), Number.MAX_VALUE)),
    z.number().min(1),
  );

/** A switch: on for exactly the `on` texts, and off for every other value. */
export const lenientSwitch = (...on: readonly string[]) =>
  lenient((value) => on.includes(value as string), z.boolean());

/** A text; a repeated field is its values, joined. */
export const lenientText = () => lenient((value) => (Array.isArray(value) ? value.join(', ') : value), z.string());

/** A text without the blanks around it; an empty one is no value, and a repeated field is refused. */
export const lenientTrimmed = <T extends z.ZodType>(inner: T) =>
  lenient((value) => (typeof value === 'string' ? value.trim() || undefined : value), inner);

/** An id as PostgreSQL reads one: with or without its hyphens, in braces, in either case. */
export function canonicalId(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const digits = (/^\{(.*)\}$/.exec(value)?.[1] ?? value).toLowerCase();
  if (!/^[0-9a-f]{4}(-?[0-9a-f]{4}){7}$/.test(digits)) return value;
  return digits.replaceAll('-', '').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/** One id. An empty value is none; what is no id is refused. */
export const lenientId = () => lenient((value) => (value === '' ? undefined : canonicalId(value)), z.guid());

/** One id, where no list is narrowed by it: a repeated field is none, and an empty value is refused too. */
export const lenientSingleId = () =>
  lenient((value) => (Array.isArray(value) ? undefined : canonicalId(value)), z.guid());

/** One id, or several as a repeated field: the rows of any of them. */
export const lenientIds = () =>
  lenient(
    (value) => (value === '' ? undefined : Array.isArray(value) ? value.map(canonicalId) : canonicalId(value)),
    z.union([z.guid(), z.array(z.guid())]),
  );

/** One of the known `values`; any other text is kept, and finds nothing. Repeated: the rows of any of them. */
export const openChoice = <const T extends readonly string[]>(values: T) =>
  lenient((value) => (value === '' ? undefined : value), z.union([z.enum(values), z.string(), z.array(z.string())]));

/** Those of the known `values` that are named, once or repeated. */
export const lenientChoices = <const T extends readonly string[]>(values: T) =>
  lenient((value) => (value === undefined ? undefined : [value].flat().filter((one) => values.includes(one as string))), z.array(z.enum(values)));

/** One of the known `values`; anything else is no value at all. */
export const lenientChoice = <const T extends readonly string[]>(values: T) =>
  lenient((value) => (values.includes(value as string) ? value : undefined), z.enum(values));

/** The language labels are written in; a repeated field is no choice. The route decides what an unknown one means. */
export const lenientLanguage = () =>
  lenient((value) => (typeof value === 'string' ? value : undefined), z.string()).describe(
    'The language of the labels, such as `pl` or `pl-PL`. Left out, it is the language of the administrator.',
  );
