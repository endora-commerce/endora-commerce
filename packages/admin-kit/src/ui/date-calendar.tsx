import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useFocusTrap } from '../components/hooks/useFocusTrap.js';
import { useTranslation } from '../i18n/useTranslation.js';
import { cn } from '../lib/utils.js';
import { Button } from './button.js';
import { type CalendarDate, clamp, compareDates, daysInMonth, isoOf, step, today } from './calendar-date.js';

/**
 * Regions whose week starts on Sunday, for an engine without `Intl.Locale` week data
 * (Firefox has none at the time of writing). Everything else falls back to Monday,
 * ISO 8601's first day. Only the start of the week is decided here; `Intl` week data
 * wins wherever it exists.
 */
const SUNDAY_FIRST_REGIONS = new Set(['US', 'CA', 'MX', 'BR', 'JP', 'KR', 'TW', 'HK', 'PH', 'IL']);

interface WeekInfoLocale {
  getWeekInfo?: () => { firstDay: number };
  weekInfo?: { firstDay: number };
}

/**
 * The language's first day of the week, as a JavaScript weekday (0 = Sunday): from
 * `Intl.Locale(language).maximize()`'s week data (`getWeekInfo()`, or the older
 * `weekInfo` getter) — Monday for `pl`, Sunday for `en`, which maximises to `en-US` —
 * else Sunday for {@link SUNDAY_FIRST_REGIONS} and Monday elsewhere.
 */
export function firstDayOfWeek(language: string): number {
  try {
    const locale = new Intl.Locale(language).maximize();
    const withWeek = locale as unknown as WeekInfoLocale;
    const week = typeof withWeek.getWeekInfo === 'function' ? withWeek.getWeekInfo() : withWeek.weekInfo;
    if (week && week.firstDay >= 1 && week.firstDay <= 7) return week.firstDay % 7;
    return SUNDAY_FIRST_REGIONS.has(locale.region ?? '') ? 0 : 1;
  } catch {
    return 1;
  }
}

interface CalendarNames {
  month: Intl.DateTimeFormat;
  weekdayShort: Intl.DateTimeFormat;
  weekdayLong: Intl.DateTimeFormat;
  full: Intl.DateTimeFormat;
}

const namesByLanguage = new Map<string, CalendarNames>();

/** Month, weekday and full-date names in the admin UI language — never the browser's. */
function calendarNames(language: string): CalendarNames {
  let names = namesByLanguage.get(language);
  if (!names) {
    const make = (options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
      try {
        return new Intl.DateTimeFormat(language, options);
      } catch {
        return new Intl.DateTimeFormat('en', options);
      }
    };
    names = {
      month: make({ month: 'long', year: 'numeric' }),
      weekdayShort: make({ weekday: 'short' }),
      weekdayLong: make({ weekday: 'long' }),
      full: make({ dateStyle: 'full' }),
    };
    namesByLanguage.set(language, names);
  }
  return names;
}

function jsDate(date: CalendarDate): Date {
  return new Date(date.year, date.month - 1, date.day);
}

function weekdayOf(date: CalendarDate): number {
  return jsDate(date).getDay();
}

function sameDay(a: CalendarDate | null, b: CalendarDate | null): boolean {
  return a !== null && b !== null && compareDates(a, b) === 0;
}

function outside(date: CalendarDate, min: CalendarDate | null, max: CalendarDate | null): boolean {
  return (min !== null && compareDates(date, min) < 0) || (max !== null && compareDates(date, max) > 0);
}

/** The weeks of `date`'s month, each seven cells, `null` for a day of another month. */
function monthWeeks(date: CalendarDate, firstDay: number): (CalendarDate | null)[][] {
  const lead = (weekdayOf({ ...date, day: 1 }) - firstDay + 7) % 7;
  const days = daysInMonth(date.year, date.month);
  const cells: (CalendarDate | null)[] = [];
  for (let i = 0; i < lead; i += 1) cells.push(null);
  for (let day = 1; day <= days; day += 1) cells.push({ year: date.year, month: date.month, day });
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (CalendarDate | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** Where a key moves the focused day, or `null` for a key the grid does not take. */
function moveFor(event: KeyboardEvent, focused: CalendarDate, firstDay: number): CalendarDate | null {
  switch (event.key) {
    case 'ArrowLeft':
      return step(focused, 'day', -1);
    case 'ArrowRight':
      return step(focused, 'day', 1);
    case 'ArrowUp':
      return step(focused, 'day', -7);
    case 'ArrowDown':
      return step(focused, 'day', 7);
    case 'PageUp':
      return step(focused, event.shiftKey ? 'year' : 'month', -1);
    case 'PageDown':
      return step(focused, event.shiftKey ? 'year' : 'month', 1);
    case 'Home':
      return step(focused, 'day', -((weekdayOf(focused) - firstDay + 7) % 7));
    case 'End':
      return step(focused, 'day', 6 - ((weekdayOf(focused) - firstDay + 7) % 7));
    default:
      return null;
  }
}

export interface DateCalendarProps {
  /** The dialog's id, which the trigger's `aria-controls` names. */
  id: string;
  language: string;
  selected: CalendarDate | null;
  min: CalendarDate | null;
  max: CalendarDate | null;
  /** The button that opened the calendar: where focus goes back, and not an "outside" press. */
  triggerRef: RefObject<HTMLButtonElement | null>;
  onPick: (date: CalendarDate) => void;
  onClose: () => void;
}

/**
 * `DateInput`'s calendar (issue #1881, PR A2): the WAI-ARIA APG date-picker dialog — a
 * modal dialog holding the month heading, the two month buttons and a `grid` of days.
 * Internal to the kit; a call site reaches it only through `DateInput`.
 *
 * It is drawn inline under the field, `absolute z-50` as the kit's other popovers, so
 * inside a `ModalDialog` it stays in that dialog's layer and focus trap (the overlay
 * rule in `ModalDialog`). Focus is held by the kit's `useFocusTrap`; Escape is answered
 * here with `preventDefault`, so an enclosing `ModalDialog` or `InlineEdit` stays open.
 */
export function DateCalendar(props: DateCalendarProps): ReactNode {
  const { language, selected, min, max, onPick, onClose, triggerRef } = props;
  const t = useTranslation('core');
  const names = calendarNames(language);
  const firstDay = firstDayOfWeek(language);
  const now = today();
  const [focused, setFocused] = useState<CalendarDate>(() =>
    clamp(selected && !outside(selected, min, max) ? selected : now, min, max),
  );

  const panel = useRef<HTMLDivElement | null>(null);
  const focusedCell = useRef<HTMLTableCellElement | null>(null);
  useFocusTrap(panel, true, { initialFocusRef: focusedCell, finalFocusRef: triggerRef });

  // A key moved the day: follow it with the focus. A month button keeps its own focus.
  const followFocus = useRef(false);
  useEffect(() => {
    if (followFocus.current) {
      followFocus.current = false;
      focusedCell.current?.focus();
    }
  }, [focused]);

  // A press anywhere but the calendar and its trigger closes it; the press keeps its own target.
  useEffect(() => {
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (target && (panel.current?.contains(target) || triggerRef.current?.contains(target))) return;
      onClose();
    };
    document.addEventListener('mousedown', onMouseDown);
    return (): void => document.removeEventListener('mousedown', onMouseDown);
  }, [onClose, triggerRef]);

  const headingId = `${props.id}-heading`;
  const monthLabel = names.month.format(jsDate(focused));
  const previousMonthEnd = { year: focused.year, month: focused.month, day: 1 };
  const previousDisabled = min !== null && compareDates(step(previousMonthEnd, 'day', -1), min) < 0;
  const nextMonthStart = step({ ...focused, day: daysInMonth(focused.year, focused.month) }, 'day', 1);
  const nextDisabled = max !== null && compareDates(nextMonthStart, max) > 0;

  const weekdays = Array.from({ length: 7 }, (_, index) => {
    // 2 November 2025 is a Sunday: day `2 + n` is weekday `n`.
    const sample = new Date(2025, 10, 2 + ((firstDay + index) % 7));
    return { short: names.weekdayShort.format(sample), long: names.weekdayLong.format(sample) };
  });

  const pick = (date: CalendarDate): void => {
    if (outside(date, min, max)) return;
    onPick(date);
  };

  const onGridKeyDown = (event: KeyboardEvent<HTMLTableElement>): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      pick(focused);
      return;
    }
    const next = moveFor(event, focused, firstDay);
    if (next === null) return;
    event.preventDefault();
    followFocus.current = true;
    setFocused(clamp(next, min, max));
  };

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape') return;
    // Answered here: an enclosing ModalDialog or InlineEdit reads `defaultPrevented`.
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  const showMonth = (by: number): void => setFocused((current) => clamp(step(current, 'month', by), min, max));

  return (
    <div
      ref={panel}
      id={props.id}
      role="dialog"
      aria-modal="true"
      aria-label={t('common.dateInput.calendar.open')}
      className="absolute left-0 top-full z-50 mt-1 w-max rounded-md border bg-popover p-3 text-popover-foreground shadow-md"
      onKeyDown={onPanelKeyDown}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={t('common.dateInput.calendar.previousMonth')}
          disabled={previousDisabled}
          onClick={(): void => showMonth(-1)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <h2 id={headingId} aria-live="polite" className="text-sm font-medium capitalize">
          {monthLabel}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={t('common.dateInput.calendar.nextMonth')}
          disabled={nextDisabled}
          onClick={(): void => showMonth(1)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
      <table role="grid" aria-labelledby={headingId} className="border-collapse" onKeyDown={onGridKeyDown}>
        <thead>
          <tr>
            {weekdays.map((weekday) => (
              <th
                key={weekday.long}
                scope="col"
                abbr={weekday.long}
                className="h-8 w-8 text-center text-xs font-medium text-muted-foreground"
              >
                {weekday.short}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {monthWeeks(focused, firstDay).map((week) => (
            <tr key={week.map((date) => (date ? isoOf(date) : '')).join('|')}>
              {week.map((date, index) => {
                if (date === null) return <td key={`empty-${index}`} role="gridcell" className="h-8 w-8" />;
                const isFocused = sameDay(date, focused);
                const isSelected = sameDay(date, selected);
                const isToday = sameDay(date, now);
                const disabled = outside(date, min, max);
                return (
                  <td
                    key={isoOf(date)}
                    ref={isFocused ? focusedCell : undefined}
                    role="gridcell"
                    tabIndex={isFocused ? 0 : -1}
                    aria-label={names.full.format(jsDate(date))}
                    aria-selected={isSelected}
                    aria-disabled={disabled || undefined}
                    aria-current={isToday ? 'date' : undefined}
                    className={cn(
                      'h-8 w-8 cursor-pointer rounded-md text-center text-sm tabular-nums outline-none',
                      'hover:bg-accent hover:text-accent-foreground',
                      'focus-visible:ring-2 focus-visible:ring-ring',
                      isToday && 'font-semibold underline underline-offset-4',
                      isSelected && 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground',
                      disabled && 'cursor-not-allowed text-muted-foreground line-through opacity-50 hover:bg-transparent',
                    )}
                    onClick={(): void => pick(date)}
                  >
                    {date.day}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
