import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { DateInput, FormField } from '@endora-commerce/admin-kit/ui';

/**
 * Issue #1881 — a date field follows the admin UI language, not the browser's.
 *
 * A native `<input type="date">` draws its placeholder and its day / month / year
 * order from the browser's locale, so a Polish browser showed `dd.mm.rrrr` under
 * English labels. `DateInput` takes and gives back `YYYY-MM-DD`, like the native
 * control, and shows, reads and validates the date in the language the admin is in.
 *
 * The copy is asserted against `_i18n`'s **shipped** bundle (the kit's `core`
 * scope), read off disk, so a missing key fails here rather than rendering
 * `core.common.dateInput.…` to an operator.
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

/** A controlled field, the way a screen holds one, reporting every value it is given. */
function Controlled(props: {
  initial?: string;
  min?: string;
  max?: string;
  onValue?: (value: string) => void;
  label?: string;
}): ReactNode {
  const [value, setValue] = useState(props.initial ?? '');
  return (
    <FormField label={props.label ?? 'Valid from'}>
      <DateInput
        value={value}
        {...(props.min === undefined ? {} : { min: props.min })}
        {...(props.max === undefined ? {} : { max: props.max })}
        onChange={(next): void => {
          props.onValue?.(next);
          setValue(next);
        }}
      />
    </FormField>
  );
}

function field(name = 'Valid from'): HTMLInputElement {
  return screen.getByRole('textbox', { name }) as HTMLInputElement;
}

function type(input: HTMLInputElement, text: string): void {
  fireEvent.change(input, { target: { value: text } });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('DateInput (#1881)', () => {
  describe('follows the admin UI language, not the browser', () => {
    it('in English: a text field, MM/DD/YYYY, and the value shown in that order', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'en');
      const input = field();
      expect(input.getAttribute('type')).toBe('text');
      expect(input.getAttribute('placeholder')).toBe('MM/DD/YYYY');
      expect(input.value).toBe('11/25/2026');
    });

    it('in Polish: DD.MM.RRRR, and the value shown day first', () => {
      inLanguage(<Controlled initial="2026-11-25" />, 'pl');
      const input = field();
      expect(input.getAttribute('placeholder')).toBe('DD.MM.RRRR');
      expect(input.value).toBe('25.11.2026');
    });

    it('describes the expected format to assistive technology, in the language', () => {
      inLanguage(<Controlled />, 'pl');
      expect(field()).toHaveAccessibleDescription('Format: DD.MM.RRRR');
    });

    it('re-reads the shown value when the language changes', () => {
      const { rerender } = render(
        <TranslationProvider language="en" initialBundle={BUNDLES.en}>
          <Controlled initial="2026-02-03" />
        </TranslationProvider>,
      );
      expect(field().value).toBe('02/03/2026');
      rerender(
        <TranslationProvider language="pl" initialBundle={BUNDLES.pl} initialFallbackBundle={BUNDLES.en}>
          <Controlled initial="2026-02-03" />
        </TranslationProvider>,
      );
      expect(field().value).toBe('03.02.2026');
    });
  });

  describe('value in and out is YYYY-MM-DD', () => {
    it('reads a typed date in the language order and gives back the calendar date', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled onValue={onValue} />, 'pl');
      type(field(), '25.11.2026');
      expect(onValue).toHaveBeenLastCalledWith('2026-11-25');
    });

    it('reads the same digits month first in English', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled onValue={onValue} />, 'en');
      type(field(), '11/25/2026');
      expect(onValue).toHaveBeenLastCalledWith('2026-11-25');
    });

    it('accepts loose input — one-digit parts, other separators, an ISO date, eight digits — and tidies it on blur', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled onValue={onValue} />, 'pl');
      const input = field();
      type(input, '1-2-2026');
      expect(onValue).toHaveBeenLastCalledWith('2026-02-01');
      fireEvent.blur(input);
      expect(input.value).toBe('01.02.2026');
      type(input, '2026-11-25');
      expect(onValue).toHaveBeenLastCalledWith('2026-11-25');
      type(input, '24122026');
      expect(onValue).toHaveBeenLastCalledWith('2026-12-24');
    });

    it('gives back the empty string for a cleared field', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-11-25" onValue={onValue} />, 'pl');
      type(field(), '');
      expect(onValue).toHaveBeenLastCalledWith('');
      expect(field()).not.toHaveAttribute('aria-invalid', 'true');
    });

    it('holds no date while one is half-typed, as the native field does', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-11-25" onValue={onValue} />, 'pl');
      type(field(), '25.11.20');
      expect(onValue).toHaveBeenLastCalledWith('');
      // Typing on does not get the text replaced under the caret.
      expect(field().value).toBe('25.11.20');
    });
  });

  describe('rejects a date that does not exist', () => {
    it('31.02 gives no value, and on blur a visible, linked error in the language', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled onValue={onValue} />, 'pl');
      const input = field();
      type(input, '31.02.2026');
      expect(onValue).not.toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-/));
      // Not on the keystroke: only once the operator leaves the field (Postel).
      expect(input).not.toHaveAttribute('aria-invalid', 'true');
      fireEvent.blur(input);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(/Wpisz istniejącą datę w formacie DD\.MM\.RRRR\./);
      expect(screen.getByText('Wpisz istniejącą datę w formacie DD.MM.RRRR.')).toBeTruthy();
      expect(input.validity.valid).toBe(false);
    });

    it('rejects text that is no date at all, and clears the error once the date is fixed', () => {
      inLanguage(<Controlled />, 'en');
      const input = field();
      type(input, 'tomorrow');
      fireEvent.blur(input);
      expect(screen.getByText('Enter an existing date in the format MM/DD/YYYY.')).toBeTruthy();
      type(input, '02/28/2026');
      expect(input).not.toHaveAttribute('aria-invalid', 'true');
      expect(screen.queryByText('Enter an existing date in the format MM/DD/YYYY.')).toBeNull();
      expect(input.validity.valid).toBe(true);
    });

    it('accepts 29 February in a leap year only', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled onValue={onValue} />, 'pl');
      type(field(), '29.02.2028');
      expect(onValue).toHaveBeenLastCalledWith('2028-02-29');
      type(field(), '29.02.2027');
      expect(onValue).toHaveBeenLastCalledWith('');
    });

    it('keeps Enter from submitting an invalid date, even in a noValidate form, and says why', () => {
      inLanguage(
        <form noValidate>
          <Controlled />
        </form>,
        'en',
      );
      const input = field();
      type(input, '13/45/2026');
      // `fireEvent` answers false when the handler prevented the default — the implicit submit.
      expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Enter an existing date in the format MM/DD/YYYY.')).toBeTruthy();
    });

    it('lets Enter through for a valid or an empty date', () => {
      inLanguage(<Controlled />, 'en');
      const input = field();
      expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
      type(input, '11/25/2026');
      expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    });
  });

  describe('min and max', () => {
    it('marks a date before min invalid with a message naming the bound in the field format', () => {
      inLanguage(<Controlled min="2026-12-01" />, 'pl');
      const input = field();
      type(input, '30.11.2026');
      fireEvent.blur(input);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Wpisz 01.12.2026 lub późniejszą datę.')).toBeTruthy();
      expect(input.validity.valid).toBe(false);
    });

    it('marks a date after max invalid', () => {
      inLanguage(<Controlled max="2026-12-31" />, 'en');
      const input = field();
      type(input, '01/01/2027');
      fireEvent.blur(input);
      expect(screen.getByText('Enter 12/31/2026 or earlier.')).toBeTruthy();
    });

    it('accepts the bounds themselves', () => {
      inLanguage(<Controlled min="2026-12-01" max="2026-12-31" />, 'pl');
      const input = field();
      type(input, '01.12.2026');
      fireEvent.blur(input);
      expect(input).not.toHaveAttribute('aria-invalid', 'true');
      type(input, '31.12.2026');
      fireEvent.blur(input);
      expect(input).not.toHaveAttribute('aria-invalid', 'true');
    });

    it('does not step past a bound with the arrow keys', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-12-01" min="2026-12-01" onValue={onValue} />, 'pl');
      const input = field();
      input.setSelectionRange(0, 0);
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(input.value).toBe('01.12.2026');
      expect(onValue).not.toHaveBeenCalled();
    });
  });

  describe('keyboard entry', () => {
    it('steps the part under the caret with ArrowUp and ArrowDown', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-11-25" onValue={onValue} />, 'pl');
      const input = field();
      input.setSelectionRange(0, 0);
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      expect(onValue).toHaveBeenLastCalledWith('2026-11-26');
      input.setSelectionRange(4, 4);
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      expect(onValue).toHaveBeenLastCalledWith('2026-12-26');
      input.setSelectionRange(8, 8);
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(onValue).toHaveBeenLastCalledWith('2025-12-26');
      expect(input.value).toBe('26.12.2025');
    });

    it('rolls a day over the end of the month, and keeps the day in range when the month changes', () => {
      const onValue = vi.fn();
      inLanguage(<Controlled initial="2026-01-31" onValue={onValue} />, 'en');
      const input = field();
      // en: MM/DD/YYYY — the month is first.
      input.setSelectionRange(0, 0);
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      expect(onValue).toHaveBeenLastCalledWith('2026-02-28');
      input.setSelectionRange(3, 3);
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      expect(onValue).toHaveBeenLastCalledWith('2026-03-01');
    });

    it('starts an empty field at today with an arrow key', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 6, 4, 12, 0, 0));
      const onValue = vi.fn();
      inLanguage(<Controlled onValue={onValue} />, 'pl');
      fireEvent.keyDown(field(), { key: 'ArrowUp' });
      expect(onValue).toHaveBeenLastCalledWith('2026-07-04');
    });

    it('is a plain text field reachable by Tab, with a numeric keypad on touch', () => {
      inLanguage(<Controlled />, 'en');
      const input = field();
      expect(input.tabIndex).toBe(0);
      expect(input.getAttribute('inputmode')).toBe('numeric');
      expect(input.getAttribute('autocomplete')).toBe('off');
    });
  });

  describe('accessible name and wiring', () => {
    it('is named by the FormField label and keeps the field’s own description and error', () => {
      inLanguage(
        <FormField label="Valid to" hint="Last day included" error="Pick a later date">
          <DateInput value="" onChange={(): void => undefined} />
        </FormField>,
        'en',
      );
      const input = field('Valid to');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(/Pick a later date/);
      expect(input).toHaveAccessibleDescription(/Last day included/);
      expect(input).toHaveAccessibleDescription(/Format: MM\/DD\/YYYY/);
    });

    it('takes an aria-label where there is no visible label', () => {
      inLanguage(<DateInput aria-label="Due from" value="" onChange={(): void => undefined} />, 'en');
      expect(field('Due from')).toBeTruthy();
    });

    it('passes id, disabled and required through to the input', () => {
      inLanguage(<DateInput id="due" aria-label="Due" disabled required value="" onChange={(): void => undefined} />, 'en');
      const input = field('Due');
      expect(input.id).toBe('due');
      expect(input.disabled).toBe(true);
      expect(input.required).toBe(true);
    });
  });
});
