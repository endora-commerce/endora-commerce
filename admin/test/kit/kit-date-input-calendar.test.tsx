import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { DateInput, FormField } from '@endora-commerce/admin-kit/ui';

/**
 * Issue #1881, PR A2 (owner ruling: option b) — `DateInput`'s calendar popover.
 *
 * The native date input's picker spoke the browser's language; this one speaks the
 * admin UI language: month and weekday names from `Intl` in that language, the week
 * starting on the language's first day (Monday in Polish, Sunday in US English). It is
 * an APG date-picker dialog holding a grid, keyboard-complete, bounded by `min` / `max`,
 * and a picked day reaches the call site as `YYYY-MM-DD` through the same `onChange`.
 *
 * The copy is asserted against `_i18n`'s shipped bundle (the kit's `core` scope).
 */

const REPO_ROOT = resolve(process.cwd(), '..');

function coreBundle(language: 'en' | 'pl'): Bundle {
  const raw = readFileSync(join(REPO_ROOT, 'packages/modules/_i18n/i18n', `${language}.json`), 'utf8');
  return { core: JSON.parse(raw) as Record<string, string> };
}

const BUNDLES = { en: coreBundle('en'), pl: coreBundle('pl') };

function inLanguage(ui: ReactElement, language: 'en' | 'pl'): ReturnType<typeof render> {
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language={language} initialBundle={BUNDLES[language]} initialFallbackBundle={BUNDLES.en}>
      <>{children}</>
    </TranslationProvider>
  );
  return render(ui, { wrapper });
}

function Controlled(props: {
  initial?: string;
  min?: string;
  max?: string;
  onValue?: (value: string) => void;
  calendar?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
}): ReactNode {
  const [value, setValue] = useState(props.initial ?? '');
  return (
    <FormField label="Valid from">
      <DateInput
        value={value}
        min={props.min}
        max={props.max}
        {...(props.calendar === undefined ? {} : { calendar: props.calendar })}
        {...(props.disabled ? { disabled: true } : {})}
        {...(props.readOnly ? { readOnly: true } : {})}
        onChange={(next): void => {
          props.onValue?.(next);
          setValue(next);
        }}
      />
    </FormField>
  );
}

const field = (): HTMLInputElement => screen.getByRole('textbox', { name: 'Valid from' }) as HTMLInputElement;
const trigger = (name: RegExp | string = /dat/i): HTMLElement => screen.getByRole('button', { name });
const dialog = (): HTMLElement => screen.getByRole('dialog');
const grid = (): HTMLElement => within(dialog()).getByRole('grid');
const day = (name: string): HTMLElement => within(grid()).getByRole('gridcell', { name });
const focusedCell = (): HTMLElement => document.activeElement as HTMLElement;

function open(name: RegExp | string = /dat/i): void {
  fireEvent.click(trigger(name));
}

function press(key: string, init: { shiftKey?: boolean; altKey?: boolean } = {}): boolean {
  return fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('DateInput calendar (#1881, PR A2)', () => {
  describe('the trigger', () => {
    it('is a named button beside the field that opens a dialog, in English', () => {
      inLanguage(<Controlled />, 'en');
      const button = trigger('Choose date');
      expect(button.getAttribute('aria-haspopup')).toBe('dialog');
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(button.getAttribute('type')).toBe('button');
    });

    it('names the chosen date in the language', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'pl');
      expect(trigger('Zmień datę, środa, 25 listopada 2026')).toBeTruthy();
    });

    it('is not offered with calendar={false}, nor on a read-only field, and is disabled with the field', () => {
      const { unmount } = inLanguage(<Controlled calendar={false} />, 'en');
      expect(screen.queryByRole('button')).toBeNull();
      unmount();
      const second = inLanguage(<Controlled readOnly />, 'en');
      expect(screen.queryByRole('button')).toBeNull();
      second.unmount();
      inLanguage(<Controlled disabled />, 'en');
      expect((trigger('Choose date') as HTMLButtonElement).disabled).toBe(true);
    });
  });

  describe('opening and closing', () => {
    it('opens a modal dialog holding a grid labelled by the live month heading', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'en');
      open();
      expect(trigger().getAttribute('aria-expanded')).toBe('true');
      const panel = screen.getByRole('dialog', { name: 'Choose date' });
      expect(panel.getAttribute('aria-modal')).toBe('true');
      const heading = within(panel).getByRole('heading', { name: 'November 2026' });
      expect(heading.getAttribute('aria-live')).toBe('polite');
      expect(within(panel).getByRole('grid', { name: 'November 2026' })).toBeTruthy();
    });

    it('puts the focus on the chosen day, and Escape closes it back onto the trigger', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'en');
      open();
      expect(focusedCell()).toBe(day('Wednesday, November 25, 2026'));
      expect(focusedCell().getAttribute('aria-selected')).toBe('true');
      // Escape is answered here: an enclosing dialog or inline editor must not close too.
      expect(press('Escape')).toBe(false);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(trigger());
    });

    it('puts the focus on today when the field is empty', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 6, 4, 12));
      inLanguage(<Controlled />, 'en');
      open();
      expect(focusedCell()).toBe(day('Saturday, July 4, 2026'));
      expect(focusedCell().getAttribute('aria-current')).toBe('date');
    });

    it('closes on a press outside, and on a second press of the trigger', () => {
      inLanguage(
        <>
          <Controlled initial="2026-11-25" />
          <button type="button">Elsewhere</button>
        </>,
        'en',
      );
      open();
      fireEvent.mouseDown(screen.getByRole('button', { name: 'Elsewhere' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      open();
      expect(screen.getByRole('dialog')).toBeTruthy();
      open();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens from the field with Alt+ArrowDown', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'en');
      field().focus();
      press('ArrowDown', { altKey: true });
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(focusedCell()).toBe(day('Wednesday, November 25, 2026'));
    });
  });

  describe('names in the admin UI language', () => {
    it('English: the month in English and the week from Sunday', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'en');
      open();
      const headers = within(grid()).getAllByRole('columnheader');
      expect(headers.map((h) => h.textContent)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
      expect(headers[0]!.getAttribute('abbr')).toBe('Sunday');
    });

    it('Polish: the month in Polish and the week from Monday', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'pl');
      open();
      expect(screen.getByRole('dialog', { name: 'Wybierz datę' })).toBeTruthy();
      expect(within(dialog()).getByRole('heading', { name: 'listopad 2026' })).toBeTruthy();
      const headers = within(grid()).getAllByRole('columnheader');
      expect(headers.map((h) => h.textContent)).toEqual(['pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.', 'niedz.']);
      expect(headers[0]!.getAttribute('abbr')).toBe('poniedziałek');
      expect(day('środa, 25 listopada 2026')).toBeTruthy();
      expect(within(dialog()).getByRole('button', { name: 'Poprzedni miesiąc' })).toBeTruthy();
      expect(within(dialog()).getByRole('button', { name: 'Następny miesiąc' })).toBeTruthy();
    });

    it('lays the first of the month under its weekday', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'pl');
      open();
      // 1 November 2026 is a Sunday: the last column of the first row in Polish.
      const firstRow = within(grid()).getAllByRole('row')[1]!;
      const cells = within(firstRow).getAllByRole('gridcell');
      expect(cells[6]!.textContent).toBe('1');
      expect(cells.slice(0, 6).every((cell) => cell.textContent === '')).toBe(true);
    });
  });

  describe('picking a day', () => {
    it('a click gives YYYY-MM-DD through onChange, fills the field and closes onto the trigger', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-11-25" onValue={onValue} />, 'pl');
      open();
      fireEvent.click(day('poniedziałek, 30 listopada 2026'));
      expect(onValue).toHaveBeenLastCalledWith('2026-11-30');
      expect(field().value).toBe('30.11.2026');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(trigger());
    });

    it('leaves the field typeable after a pick', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-11-25" onValue={onValue} />, 'en');
      open();
      fireEvent.click(day('Friday, November 27, 2026'));
      fireEvent.change(field(), { target: { value: '12/01/2026' } });
      expect(onValue).toHaveBeenLastCalledWith('2026-12-01');
    });

    it('the month buttons show another month without picking', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-11-25" onValue={onValue} />, 'en');
      open();
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Next month' }));
      expect(within(dialog()).getByRole('heading', { name: 'December 2026' })).toBeTruthy();
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Previous month' }));
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Previous month' }));
      expect(within(dialog()).getByRole('heading', { name: 'October 2026' })).toBeTruthy();
      expect(onValue).not.toHaveBeenCalled();
    });
  });

  describe('the keyboard', () => {
    function openAt(value: string, language: 'en' | 'pl' = 'en', onValue = vi.fn()): ReturnType<typeof vi.fn> {
      inLanguage(<Controlled initial={value} onValue={onValue} />, language);
      open();
      return onValue;
    }

    it('ArrowRight / ArrowLeft move a day, ArrowDown / ArrowUp a week', () => {
      openAt('2026-11-25');
      press('ArrowRight');
      expect(focusedCell()).toBe(day('Thursday, November 26, 2026'));
      press('ArrowLeft');
      press('ArrowLeft');
      expect(focusedCell()).toBe(day('Tuesday, November 24, 2026'));
      press('ArrowDown');
      expect(focusedCell()).toBe(day('Tuesday, December 1, 2026'));
      expect(within(dialog()).getByRole('heading', { name: 'December 2026' })).toBeTruthy();
      press('ArrowUp');
      expect(focusedCell()).toBe(day('Tuesday, November 24, 2026'));
    });

    it('PageDown / PageUp move a month, with Shift a year, keeping the day in range', () => {
      openAt('2026-01-31');
      press('PageDown');
      expect(focusedCell()).toBe(day('Saturday, February 28, 2026'));
      press('PageUp');
      expect(focusedCell()).toBe(day('Wednesday, January 28, 2026'));
      press('PageDown', { shiftKey: true });
      expect(focusedCell()).toBe(day('Thursday, January 28, 2027'));
      press('PageUp', { shiftKey: true });
      expect(focusedCell()).toBe(day('Wednesday, January 28, 2026'));
    });

    it('Home / End go to the first and last day of the week — Sunday to Saturday in English', () => {
      openAt('2026-11-25');
      press('Home');
      expect(focusedCell()).toBe(day('Sunday, November 22, 2026'));
      press('End');
      expect(focusedCell()).toBe(day('Saturday, November 28, 2026'));
    });

    it('Home / End go to Monday and Sunday in Polish', () => {
      openAt('2026-11-25', 'pl');
      press('Home');
      expect(focusedCell()).toBe(day('poniedziałek, 23 listopada 2026'));
      press('End');
      expect(focusedCell()).toBe(day('niedziela, 29 listopada 2026'));
    });

    it('Enter picks the focused day', () => {
      const onValue = openAt('2026-11-25');
      press('ArrowRight');
      press('Enter');
      expect(onValue).toHaveBeenLastCalledWith('2026-11-26');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(trigger());
    });

    it('Space picks the focused day', () => {
      const onValue = openAt('2026-11-25');
      press('ArrowLeft');
      expect(press(' ')).toBe(false);
      expect(onValue).toHaveBeenLastCalledWith('2026-11-24');
    });

    it('keeps one day in the tab order: the focused one', () => {
      openAt('2026-11-25');
      press('ArrowRight');
      const tabbable = within(grid())
        .getAllByRole('gridcell')
        .filter((cell) => cell.tabIndex === 0);
      expect(tabbable).toEqual([day('Thursday, November 26, 2026')]);
    });
  });

  describe('min and max', () => {
    it('disables the days outside the range, and a click on one picks nothing', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-11-15" min="2026-11-10" max="2026-11-20" onValue={onValue} />, 'en');
      open();
      expect(day('Monday, November 9, 2026').getAttribute('aria-disabled')).toBe('true');
      expect(day('Saturday, November 21, 2026').getAttribute('aria-disabled')).toBe('true');
      expect(day('Tuesday, November 10, 2026').getAttribute('aria-disabled')).toBeNull();
      expect(day('Friday, November 20, 2026').getAttribute('aria-disabled')).toBeNull();
      fireEvent.click(day('Saturday, November 21, 2026'));
      expect(onValue).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('disables the month buttons at the bounds', () => {
      inLanguage(<Controlled initial="2026-11-15" min="2026-11-10" max="2026-11-20" />, 'en');
      open();
      expect((within(dialog()).getByRole('button', { name: 'Previous month' }) as HTMLButtonElement).disabled).toBe(true);
      expect((within(dialog()).getByRole('button', { name: 'Next month' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('keeps keyboard movement inside the range', () => {
      inLanguage(<Controlled initial="2026-11-15" min="2026-11-10" max="2026-11-20" />, 'en');
      open();
      press('ArrowDown');
      expect(focusedCell()).toBe(day('Friday, November 20, 2026'));
      press('PageDown');
      expect(focusedCell()).toBe(day('Friday, November 20, 2026'));
      press('PageUp', { shiftKey: true });
      expect(focusedCell()).toBe(day('Tuesday, November 10, 2026'));
    });

    it('opens on the nearest allowed day when today is outside the range', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 6, 4, 12));
      inLanguage(<Controlled min="2026-11-10" />, 'en');
      open();
      expect(focusedCell()).toBe(day('Tuesday, November 10, 2026'));
    });
  });

  describe('target size', () => {
    it('draws the trigger and every day at least 24 px (WCAG 2.5.8)', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'en');
      expect(trigger().className).toMatch(/\b(h|size)-(6|7|8|9|10|11)\b/);
      open();
      for (const cell of within(grid()).getAllByRole('gridcell')) {
        expect(cell.className).toMatch(/\bh-(8|9|10)\b/);
        expect(cell.className).toMatch(/\bw-(8|9|10)\b/);
      }
    });
  });

  it('settles without a stray update after a pick', async () => {
    inLanguage(<Controlled initial="2026-11-25" />, 'en');
    open();
    fireEvent.click(day('Friday, November 27, 2026'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(field().value).toBe('11/27/2026');
  });
});
