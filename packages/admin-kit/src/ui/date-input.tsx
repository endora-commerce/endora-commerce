import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type FormEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { AlertCircle, CalendarDays } from 'lucide-react';
import { useTranslation } from '../i18n/useTranslation.js';
import { useTranslationContext } from '../i18n/TranslationProvider.js';
import { cn } from '../lib/utils.js';
import {
  type CalendarDate,
  type DatePart,
  clamp,
  daysInMonth,
  isoOf,
  step,
  today,
} from './calendar-date.js';
import { Button } from './button.js';
import { DateCalendar } from './date-calendar.js';
import { Input } from './input.js';

/** The order of a language's numeric date and the text between its parts. */
interface DatePattern {
  order: readonly [DatePart, DatePart, DatePart];
  separators: readonly [string, string];
}

const ISO_PATTERN: DatePattern = { order: ['year', 'month', 'day'], separators: ['-', '-'] };
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Bidirectional marks some languages put around their separators. */
const BIDI_MARKS = /[‎‏؜]/g;
const patterns = new Map<string, DatePattern>();

/**
 * The language's numeric date (`11/25/2026`, `25.11.2026`, `2026-11-25`), read off
 * `Intl.DateTimeFormat(language).formatToParts`: which part comes first and what
 * stands between them. Only the order and the separators are taken — the digits are
 * always written by this component, so a language with its own numerals still reads
 * and writes `0–9`.
 */
function datePattern(language: string): DatePattern {
  const cached = patterns.get(language);
  if (cached) return cached;
  let pattern = ISO_PATTERN;
  try {
    const parts = new Intl.DateTimeFormat(language, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: 'UTC',
    }).formatToParts(Date.UTC(2026, 10, 25));
    const order: DatePart[] = [];
    const separators: string[] = [];
    let between = '';
    for (const part of parts) {
      if (part.type === 'day' || part.type === 'month' || part.type === 'year') {
        if (order.length > 0) separators.push(between.replace(BIDI_MARKS, '') || '/');
        order.push(part.type);
        between = '';
      } else {
        between += part.value;
      }
    }
    if (order.length === 3 && new Set(order).size === 3) {
      pattern = {
        order: [order[0]!, order[1]!, order[2]!],
        separators: [separators[0]!, separators[1]!],
      };
    }
  } catch {
    // A language tag `Intl` does not know: the ISO order, which every operator can read.
  }
  patterns.set(language, pattern);
  return pattern;
}

function calendarDateOf(value: string): CalendarDate | null {
  const match = CALENDAR_DATE.exec(value);
  if (!match) return null;
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  return isReal(date) ? date : null;
}

function isReal(date: CalendarDate): boolean {
  return (
    date.year >= 1 &&
    date.month >= 1 &&
    date.month <= 12 &&
    date.day >= 1 &&
    date.day <= daysInMonth(date.year, date.month)
  );
}

function partText(date: CalendarDate, part: DatePart): string {
  return part === 'year' ? String(date.year).padStart(4, '0') : String(date[part]).padStart(2, '0');
}

/** A calendar date written the language's way: `11/25/2026`, `25.11.2026`. */
function formatDate(date: CalendarDate, pattern: DatePattern): string {
  const [a, b, c] = pattern.order;
  return `${partText(date, a)}${pattern.separators[0]}${partText(date, b)}${pattern.separators[1]}${partText(date, c)}`;
}

const fullDates = new Map<string, Intl.DateTimeFormat>();

/** A date in full in the language — `Wednesday, November 25, 2026` — for the calendar button's name. */
function calendarDateLabel(date: CalendarDate, language: string): string {
  let format = fullDates.get(language);
  if (!format) {
    try {
      format = new Intl.DateTimeFormat(language, { dateStyle: 'full' });
    } catch {
      format = new Intl.DateTimeFormat('en', { dateStyle: 'full' });
    }
    fullDates.set(language, format);
  }
  return format.format(new Date(date.year, date.month - 1, date.day));
}

/** What the field shows for a value: the date the language's way, or the value as it came. */
function textOf(value: string, pattern: DatePattern): string {
  const date = calendarDateOf(value);
  return date ? formatDate(date, pattern) : value;
}

type Reading = { kind: 'empty' } | { kind: 'date'; date: CalendarDate; order: readonly DatePart[] } | { kind: 'invalid' };

/**
 * Reads what the operator typed, liberally (Postel's Law): one-digit days and months,
 * any of `. / - ,` or a space between the parts, a pasted ISO date, or eight digits
 * with no separator — always in the language's order, with a four-digit year. A date
 * that does not exist (31 February) is `invalid`, never moved to another day.
 */
function readDate(text: string, pattern: DatePattern): Reading {
  const trimmed = text.replace(BIDI_MARKS, '').trim();
  if (trimmed === '') return { kind: 'empty' };
  if (/[^\d\s./,-]/.test(trimmed)) return { kind: 'invalid' };
  let groups = trimmed.split(/[^\d]+/).filter((group) => group !== '');
  if (groups.length === 1 && /^\d{8}$/.test(groups[0]!)) {
    const compact = groups[0]!;
    groups = [];
    let at = 0;
    for (const part of pattern.order) {
      const width = part === 'year' ? 4 : 2;
      groups.push(compact.slice(at, at + width));
      at += width;
    }
  }
  if (groups.length !== 3) return { kind: 'invalid' };
  // A pasted ISO date reads year first whatever the language's order.
  const order: readonly DatePart[] =
    groups[0]!.length === 4 && pattern.order[0] !== 'year' ? ISO_PATTERN.order : pattern.order;
  const values: Partial<Record<DatePart, string>> = {};
  order.forEach((part, index) => {
    values[part] = groups[index]!;
  });
  if (values.year!.length !== 4 || values.month!.length > 2 || values.day!.length > 2) return { kind: 'invalid' };
  const date = { year: Number(values.year), month: Number(values.month), day: Number(values.day) };
  return isReal(date) ? { kind: 'date', date, order } : { kind: 'invalid' };
}

type Problem = { kind: 'invalid' } | { kind: 'min'; bound: CalendarDate } | { kind: 'max'; bound: CalendarDate };

function problemOf(reading: Reading, min: CalendarDate | null, max: CalendarDate | null): Problem | null {
  if (reading.kind === 'empty') return null;
  if (reading.kind === 'invalid') return { kind: 'invalid' };
  const iso = isoOf(reading.date);
  if (min && iso < isoOf(min)) return { kind: 'min', bound: min };
  if (max && iso > isoOf(max)) return { kind: 'max', bound: max };
  return null;
}

/** The part of `text` the caret is in — the digit group at or just before it. */
function partAt(text: string, caret: number, order: readonly DatePart[]): { part: DatePart; index: number } {
  const groups = [...text.matchAll(/\d+/g)];
  let index = 0;
  groups.forEach((group, at) => {
    if (group.index !== undefined && group.index <= caret) index = at;
  });
  index = Math.min(index, 2);
  return { part: order[index]!, index };
}

/** The character range of the `index`-th part of a formatted date. */
function rangeOfPart(text: string, index: number): [number, number] {
  const group = [...text.matchAll(/\d+/g)][index];
  return group?.index === undefined ? [text.length, text.length] : [group.index, group.index + group[0].length];
}

function joinIds(...ids: (string | false | null | undefined)[]): string | undefined {
  const joined = ids.filter((id): id is string => typeof id === 'string' && id !== '').join(' ');
  return joined === '' ? undefined : joined;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}

export interface DateInputProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    'type' | 'value' | 'defaultValue' | 'onChange' | 'min' | 'max' | 'inputMode' | 'pattern' | 'placeholder'
  > {
  /** The calendar date, `YYYY-MM-DD`, or `''` for none — what an `<input type="date">` holds. */
  value: string;
  /**
   * The new value, `YYYY-MM-DD`, or `''` while the field is empty, half-typed or not a
   * date — again what the native control gives. A date outside `min` / `max` is given
   * back as typed and marked invalid, as the native control does.
   */
  onChange: (value: string) => void;
  /** The earliest date accepted, `YYYY-MM-DD`; `undefined` or `''` for none, as natively. */
  min?: string | undefined;
  /** The latest date accepted, `YYYY-MM-DD`; `undefined` or `''` for none, as natively. */
  max?: string | undefined;
  /**
   * Whether the field offers its calendar button (default `true`). `false` leaves the
   * typed field alone — for a place where a popover cannot open, not as a style choice.
   * A read-only field never offers it.
   */
  calendar?: boolean | undefined;
}

/**
 * A calendar-date field in the admin UI language — issue #1881.
 *
 * `<input type="date">` draws its placeholder, its day / month / year order and its
 * picker in the **browser's** locale: a Polish browser showed `dd.mm.rrrr` under English
 * labels, against the rule that every admin date follows the admin UI language (#1567,
 * `formatDate(value, language)`). This field takes and gives back `YYYY-MM-DD`, exactly
 * as the native control does, so a call site and the API it feeds stay as they are, and
 * shows, reads and checks the date in the language the admin is in.
 *
 * - **Order and placeholder** come from `Intl.DateTimeFormat(language).formatToParts`
 *   (`MM/DD/YYYY` in English, `DD.MM.RRRR` in Polish), the letters from the kit's
 *   `core` bundle. The language is the translation context's — the one `formatDate`
 *   is handed. The expected format is also the field's accessible description, since
 *   a placeholder is gone once something is typed.
 * - **One text field, not three spin buttons.** It takes its name from a `<label for>`,
 *   `FormField` or `aria-label` like any `Input`, so a call site's wiring carries over;
 *   `inputMode="numeric"` gives a touch keyboard digits.
 * - **Typing is read liberally** (Postel's Law): `1.2.2026`, `1-2-2026`, `01022026` and a
 *   pasted `2026-02-01` are one date; on blur the text is tidied to the language's form.
 * - **The arrow keys step the part under the caret** — day, month or year, the native
 *   control's keys (Jakob's Law) — and never past `min` / `max`; on an empty field they
 *   start at today.
 * - **A date that does not exist is refused**, never moved: `31.02.2026` gives `''`.
 *   The error appears when the operator leaves the field or presses Enter — not on the
 *   first keystroke — in the language, with an icon, in an always-mounted polite live
 *   region linked through `aria-describedby`, the field `aria-invalid`: `FormField`'s
 *   error, so the two read alike (WCAG 2.2 SC 3.3.1, 4.1.3). The field also carries a
 *   custom validity, so a form that validates is not submitted, and Enter on an invalid
 *   date does not submit even a `noValidate` one.
 *
 * - **A calendar button** beside the field opens `DateCalendar`, the APG date-picker
 *   dialog: month and weekday names from `Intl` in the same language, the week from the
 *   language's first day, `min` / `max` days disabled, the full keyboard map; a picked
 *   day comes back through the same `onChange`. Alt+ArrowDown in the field opens it too.
 *   `calendar={false}` leaves it out.
 *
 * `id`, `disabled`, `required`, `readOnly`, `aria-*` and `className` reach the `<input>`.
 *
 * ```tsx
 * <FormField label={t('field.validFrom')}>
 *   <DateInput value={from} max={to || undefined} onChange={setFrom} />
 * </FormField>
 * ```
 */
export const DateInput = forwardRef<HTMLInputElement, DateInputProps>(function DateInput(
  { value, onChange, min, max, calendar = true, id, className, onBlur, onKeyDown, onInvalid, ...rest },
  ref,
): ReactNode {
  const t = useTranslation('core');
  const { language } = useTranslationContext();
  const pattern = datePattern(language);
  const generatedId = useId();
  const inputId = id ?? `${generatedId}-date`;
  // Never derived from the caller's `id`: a host that names its own message `${id}-error`
  // (CustomFieldValuesPanel does) would otherwise find this field's empty region instead.
  const formatId = `${generatedId}-date-format`;
  const errorId = `${generatedId}-date-error`;
  const calendarId = `${generatedId}-date-calendar`;
  const [calendarOpen, setCalendarOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const offersCalendar = calendar && !rest.readOnly;

  const [field, setField] = useState(() => ({ text: textOf(value, pattern), value, pattern, touched: false }));
  // The value or the language changed from outside — not by this field's own typing:
  // show it afresh (React's "adjust state while rendering" pattern).
  if (field.value !== value || field.pattern !== pattern) {
    setField({ text: textOf(value, pattern), value, pattern, touched: false });
  }

  const minDate = useMemo(() => (min ? calendarDateOf(min) : null), [min]);
  const maxDate = useMemo(() => (max ? calendarDateOf(max) : null), [max]);
  const reading = readDate(field.text, pattern);
  const problem = problemOf(reading, minDate, maxDate);

  const letters: Record<DatePart, string> = {
    day: t('common.dateInput.part.day'),
    month: t('common.dateInput.part.month'),
    year: t('common.dateInput.part.year'),
  };
  const format = `${letters[pattern.order[0]]}${pattern.separators[0]}${letters[pattern.order[1]]}${pattern.separators[1]}${letters[pattern.order[2]]}`;
  const message =
    problem === null
      ? ''
      : problem.kind === 'invalid'
        ? t('common.dateInput.error.invalid', { format })
        : problem.kind === 'min'
          ? t('common.dateInput.error.beforeMin', { date: formatDate(problem.bound, pattern) })
          : t('common.dateInput.error.afterMax', { date: formatDate(problem.bound, pattern) });
  const shown = field.touched && problem !== null;

  const input = useRef<HTMLInputElement | null>(null);
  const setInput = useCallback(
    (node: HTMLInputElement | null): void => {
      input.current = node;
      assignRef(ref, node);
    },
    [ref],
  );
  // The custom validity is what stops a validating form, as `badInput` does natively.
  useEffect(() => {
    input.current?.setCustomValidity(message);
  }, [message]);

  const selection = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    if (selection.current && input.current) {
      input.current.setSelectionRange(selection.current[0], selection.current[1]);
      selection.current = null;
    }
  });

  const emit = (text: string, touched: boolean): void => {
    const next = readDate(text, pattern);
    const nextValue = next.kind === 'date' ? isoOf(next.date) : '';
    setField({ text, value: nextValue, pattern, touched });
    if (nextValue !== value) onChange(nextValue);
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    emit(event.target.value, field.touched);
  };

  const handleBlur = (event: FocusEvent<HTMLInputElement>): void => {
    // Tidy a date typed loosely into the language's form; leave anything else as typed.
    const text = reading.kind === 'date' ? formatDate(reading.date, pattern) : field.text;
    setField((current) => ({ ...current, text, touched: true }));
    onBlur?.(event);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === 'Enter') {
      if (problem !== null) {
        // An invalid date is never submitted by Enter, even from a `noValidate` form.
        event.preventDefault();
        setField((current) => ({ ...current, touched: true }));
      }
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (rest.readOnly || rest.disabled) return;
    if (event.altKey) {
      // Alt+ArrowDown opens the calendar, as it opens a native picker or a select.
      if (event.key === 'ArrowDown' && offersCalendar) {
        event.preventDefault();
        setCalendarOpen(true);
      }
      return;
    }
    const by = event.key === 'ArrowUp' ? 1 : -1;
    let next: CalendarDate;
    let index: number;
    if (reading.kind === 'empty') {
      next = clamp(today(), minDate, maxDate);
      index = 0;
    } else if (reading.kind === 'date') {
      const at = partAt(field.text, event.currentTarget.selectionStart ?? 0, reading.order);
      next = clamp(step(reading.date, at.part, by), minDate, maxDate);
      index = pattern.order.indexOf(at.part);
    } else {
      return;
    }
    event.preventDefault();
    const text = formatDate(next, pattern);
    selection.current = rangeOfPart(text, index);
    emit(text, field.touched);
  };

  const handleInvalid = (event: FormEvent<HTMLInputElement>): void => {
    setField((current) => ({ ...current, touched: true }));
    onInvalid?.(event);
  };

  const pickFromCalendar = (date: CalendarDate): void => {
    setCalendarOpen(false);
    emit(formatDate(date, pattern), field.touched);
  };
  const closeCalendar = useCallback((): void => setCalendarOpen(false), []);
  const selected = reading.kind === 'date' ? reading.date : null;
  const triggerLabel = selected
    ? t('common.dateInput.calendar.change', { date: calendarDateLabel(selected, language) })
    : t('common.dateInput.calendar.open');

  const callerInvalid = rest['aria-invalid'];
  return (
    <div className="min-w-0">
      <div className="relative flex items-center">
        <Input
          {...rest}
          ref={setInput}
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          size={format.length + 2}
          placeholder={format}
          className={cn('tabular-nums', offersCalendar && 'pr-10', className)}
          value={field.text}
          aria-invalid={shown || callerInvalid === true || callerInvalid === 'true' ? true : undefined}
          aria-describedby={joinIds(shown && errorId, rest['aria-describedby'], formatId)}
          onChange={handleChange}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
          onInvalid={handleInvalid}
        />
        {offersCalendar ? (
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="icon"
            // 28 px, inside the field's own padding: above the 24 px target floor (WCAG 2.5.8).
            className="-ml-9 h-7 w-7 shrink-0"
            aria-label={triggerLabel}
            aria-haspopup="dialog"
            aria-expanded={calendarOpen}
            aria-controls={calendarOpen ? calendarId : undefined}
            disabled={rest.disabled}
            onClick={(): void => setCalendarOpen((open) => !open)}
          >
            <CalendarDays aria-hidden="true" />
          </Button>
        ) : null}
        {calendarOpen && offersCalendar ? (
          <DateCalendar
            id={calendarId}
            language={language}
            selected={selected}
            min={minDate}
            max={maxDate}
            triggerRef={trigger}
            onPick={pickFromCalendar}
            onClose={closeCalendar}
          />
        ) : null}
      </div>
      <span id={formatId} className="sr-only">
        {t('common.dateInput.format', { format })}
      </span>
      <p
        id={errorId}
        aria-live="polite"
        className={cn('text-xs font-medium text-destructive', shown && 'mt-1 flex items-start gap-1')}
      >
        {shown ? (
          <>
            <AlertCircle aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>{message}</span>
          </>
        ) : null}
      </p>
    </div>
  );
});
DateInput.displayName = 'DateInput';
