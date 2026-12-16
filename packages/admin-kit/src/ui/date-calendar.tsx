import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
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

/** A rectangle in viewport pixels, as `getBoundingClientRect` gives it. */
export interface PlacementBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Where the calendar opens: under or over its field, and where along it.
 *
 * - `absolute` — in the field's own box; `left` is pixels from the field's left edge.
 * - `fixed` — over the containers that would cut it off; `top` and `left` are viewport pixels.
 */
export type CalendarPlacement =
  | { strategy: 'absolute'; vertical: 'below' | 'above'; left: number }
  | { strategy: 'fixed'; vertical: 'below' | 'above'; top: number; left: number };

/** The gap between the field and the panel, `mt-1` / `mb-1`. */
const PLACEMENT_GAP = 4;

/** Which side has room for `height`: under first, then over, then whichever has more. */
function side(anchor: PlacementBox, height: number, bounds: PlacementBox): { vertical: 'below' | 'above'; fits: boolean } {
  const below = bounds.bottom - anchor.bottom - PLACEMENT_GAP;
  const above = anchor.top - bounds.top - PLACEMENT_GAP;
  if (below >= height) return { vertical: 'below', fits: true };
  if (above >= height) return { vertical: 'above', fits: true };
  return { vertical: below >= above ? 'below' : 'above', fits: false };
}

/**
 * Where the calendar fits (issue #1881, PR B). It is drawn inline, never portalled, so it
 * stays inside a `ModalDialog`'s layer and trap — and so the containers around its field
 * that clip (a dialog body, a record's tab panel with `overflow-hidden`, a table's
 * scroller) can cut it off. `bounds` is the visible area those and the viewport leave;
 * `viewport` is the viewport alone.
 *
 * 1. It opens `absolute` in the field's box, under the field or else over it, when either
 *    fits inside `bounds`. Horizontally it starts at the field's left edge and is shifted
 *    left just enough to end inside `bounds`, never past their left edge.
 * 2. When neither does — a short panel that hides its overflow — it opens `fixed` against
 *    the viewport instead, which no `overflow` of an ancestor clips: under or over the
 *    field, wherever it fits on screen, kept inside the viewport's width.
 * 3. A viewport too small for it either side keeps it `absolute`, on the side with more
 *    room, where a scrolling container brings it into view.
 */
export function calendarPlacement(
  anchor: PlacementBox,
  panel: { width: number; height: number },
  bounds: PlacementBox,
  viewport: PlacementBox,
): CalendarPlacement {
  const inBounds = side(anchor, panel.height, bounds);
  const onScreen = inBounds.fits ? inBounds : side(anchor, panel.height, viewport);
  if (inBounds.fits || !onScreen.fits) {
    const overflowRight = anchor.left + panel.width - bounds.right;
    const shift = Math.max(0, Math.min(overflowRight, anchor.left - bounds.left));
    return { strategy: 'absolute', vertical: inBounds.vertical, left: shift === 0 ? 0 : -shift };
  }
  const top =
    onScreen.vertical === 'below' ? anchor.bottom + PLACEMENT_GAP : anchor.top - PLACEMENT_GAP - panel.height;
  const left = Math.max(viewport.left, Math.min(anchor.left, viewport.right - panel.width));
  return { strategy: 'fixed', vertical: onScreen.vertical, top, left };
}

function samePlacement(a: CalendarPlacement, b: CalendarPlacement): boolean {
  if (a.strategy !== b.strategy || a.vertical !== b.vertical || a.left !== b.left) return false;
  return a.strategy === 'absolute' || (b.strategy === 'fixed' && a.top === b.top);
}

/** The viewport, as a {@link PlacementBox}. */
function viewportOf(element: HTMLElement): PlacementBox {
  const view = element.ownerDocument.defaultView;
  return {
    top: 0,
    left: 0,
    bottom: view?.innerHeight ?? Number.POSITIVE_INFINITY,
    right: view?.innerWidth ?? Number.POSITIVE_INFINITY,
  };
}

/** The part of the viewport that the element's clipping ancestors leave visible. */
function visibleBounds(element: HTMLElement): PlacementBox {
  const view = element.ownerDocument.defaultView;
  let bounds = viewportOf(element);
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = view?.getComputedStyle(node);
    if (!style || (style.overflowX === 'visible' && style.overflowY === 'visible')) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    bounds = {
      top: Math.max(bounds.top, rect.top),
      left: Math.max(bounds.left, rect.left),
      bottom: Math.min(bounds.bottom, rect.bottom),
      right: Math.min(bounds.right, rect.right),
    };
  }
  return bounds;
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
 * It is drawn inline, `z-50` as the kit's other popovers, so inside a `ModalDialog` it stays
 * in that dialog's layer and focus trap (the overlay rule in `ModalDialog`) — `absolute` under
 * the field, or over it and shifted left, and `fixed` against the viewport where the
 * containers that clip it leave no room either side (`calendarPlacement`, `data-placement`,
 * `data-strategy`). Focus is held by the kit's `useFocusTrap`; Escape is answered here with
 * `preventDefault`, so an enclosing `ModalDialog` or `InlineEdit` stays open.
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
  const [placement, setPlacement] = useState<CalendarPlacement>({ strategy: 'absolute', vertical: 'below', left: 0 });
  // Measured before paint: open where the panel fits in the containers that clip it.
  useLayoutEffect(() => {
    const node = panel.current;
    const field = node?.parentElement;
    if (!node || !field) return;
    let fixed = false;
    const place = (): void => {
      const size = node.getBoundingClientRect();
      const next = calendarPlacement(
        field.getBoundingClientRect(),
        { width: size.width, height: size.height },
        visibleBounds(field),
        viewportOf(field),
      );
      fixed = next.strategy === 'fixed';
      setPlacement((current) => (samePlacement(current, next) ? current : next));
    };
    place();
    // Placed against the viewport, it follows its field when anything scrolls or resizes;
    // placed in the field's box, it moves with it already.
    const follow = (): void => {
      if (fixed) place();
    };
    const view = field.ownerDocument.defaultView;
    view?.addEventListener('scroll', follow, true);
    view?.addEventListener('resize', follow);
    return (): void => {
      view?.removeEventListener('scroll', follow, true);
      view?.removeEventListener('resize', follow);
    };
  }, []);
  // `fixed` is relative to the viewport unless an ancestor is transformed: measure where the
  // panel landed and take the difference off, once.
  const [origin, setOrigin] = useState({ top: 0, left: 0 });
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node || placement.strategy !== 'fixed') return;
    const rect = node.getBoundingClientRect();
    const top = rect.top - placement.top;
    const left = rect.left - placement.left;
    if (Math.abs(top) > 0.5 || Math.abs(left) > 0.5) {
      setOrigin((current) => ({ top: current.top + top, left: current.left + left }));
    }
  }, [placement, origin]);
  // A scrolling container brings an `absolute` panel into view.
  const absolute = placement.strategy === 'absolute';
  useEffect(() => {
    if (absolute) panel.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [absolute, placement.vertical]);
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
      data-placement={placement.vertical}
      data-strategy={placement.strategy}
      style={
        placement.strategy === 'fixed'
          ? { top: placement.top - origin.top, left: placement.left - origin.left }
          : { left: placement.left }
      }
      className={cn(
        'z-50 w-max rounded-md border bg-popover p-3 text-popover-foreground shadow-md',
        placement.strategy === 'fixed'
          ? 'fixed'
          : ['absolute', placement.vertical === 'below' ? 'top-full mt-1' : 'bottom-full mb-1'],
      )}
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
