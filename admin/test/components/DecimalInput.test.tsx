import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DecimalInput, focusInvalidDecimal } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/** Issue #3817: an amount typed with a comma or a dot is the same amount, and nothing typed is cut. */

const EN = { core: shippedCoreBundle('en').core! };
const seen = vi.fn<(text: string, readable: boolean) => void>();

/** The two ways a screen holds the value: as text, or as a number that is 0 when there is none. */
function Host({ hold, initial }: { hold: 'text' | 'number'; initial: string }): ReactNode {
  const [value, setValue] = useState<string | number>(hold === 'text' ? initial : Number(initial));
  return (
    <>
      <DecimalInput
        aria-label="Amount"
        min={0}
        max={1000}
        places={2}
        value={value}
        onValueChange={(text, readable) => {
          seen(text, readable);
          setValue(hold === 'text' ? text : readable ? Number(text) : 0);
        }}
      />
      <button type="button" onClick={() => setValue(hold === 'text' ? '7.25' : 7.25)}>
        Use 7.25
      </button>
      <output>{String(value)}</output>
    </>
  );
}

const field = (): HTMLInputElement => screen.getByRole('textbox', { name: 'Amount' });
const held = (): string => screen.getByRole('status').textContent ?? '';

describe.each(['text', 'number'] as const)('DecimalInput, held as a %s', (hold) => {
  it.each([
    ['150,50', 150.5],
    ['150.50', 150.5],
    ['0,5', 0.5],
    ['1 000,00', 1000],
  ])('reads %s typed key by key, and leaves it on screen', async (typed, amount) => {
    renderWithI18n(<Host hold={hold} initial="" />, EN);
    await userEvent.clear(field());
    await userEvent.type(field(), typed);
    await userEvent.tab();
    expect(field()).toHaveValue(typed);
    expect(Number(held())).toBe(amount);
    expect(field()).not.toHaveAttribute('aria-invalid');
    expect(field().validity.valid).toBe(true);
  });

  it.each([
    ['abc', '“abc” is not a number. Write a number, such as 150.50.'],
    ['10,5,5', '“10,5,5” is not a number. Write a number, such as 150.50.'],
    ['-1', 'Write 0 or more.'],
    ['1000,5', 'Write 1000 or less.'],
    ['1,234', 'Write at most 2 digits after the decimal sign.'],
  ])('refuses %s at the field and keeps it on screen', async (typed, message) => {
    renderWithI18n(<Host hold={hold} initial="" />, EN);
    await userEvent.clear(field());
    await userEvent.type(field(), typed);
    expect(field()).not.toHaveAttribute('aria-invalid');
    await userEvent.tab();
    expect(field()).toHaveValue(typed);
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveAccessibleDescription(message);
    expect(field().validity.valid).toBe(false);
  });

  it('shows a value the screen sets', async () => {
    renderWithI18n(<Host hold={hold} initial="3" />, EN);
    await userEvent.clear(field());
    await userEvent.type(field(), 'abc');
    await userEvent.click(screen.getByRole('button'));
    expect(field()).toHaveValue('7.25');
    expect(field()).not.toHaveAttribute('aria-invalid');
  });
});

describe('DecimalInput', () => {
  it('tells its owner whether the text is a number', async () => {
    seen.mockClear();
    renderWithI18n(<Host hold="text" initial="" />, EN);
    await userEvent.type(field(), '1,x');
    expect(seen.mock.calls).toEqual([['1', true], ['1', true], ['1,x', false]]);
    await userEvent.clear(field());
    expect(seen.mock.lastCall).toEqual(['', true]);
  });

  it('writes a stored value with the decimal sign of the admin language', () => {
    renderWithI18n(<Host hold="number" initial="12.5" />, { core: shippedCoreBundle('pl').core! }, { language: 'pl' });
    expect(field()).toHaveValue('12,5');
  });

  it('takes the focus to the first field a save has to refuse', async () => {
    renderWithI18n(<Host hold="number" initial="1" />, EN);
    expect(focusInvalidDecimal(document)).toBe(false);
    await userEvent.type(field(), 'x');
    field().blur();
    expect(focusInvalidDecimal(document)).toBe(true);
    expect(field()).toHaveFocus();
    await waitFor(() => expect(field()).toHaveAttribute('aria-invalid', 'true'));
  });

  it('says what is wrong only once the press that left the field is released', async () => {
    renderWithI18n(<Host hold="text" initial="" />, EN);
    const user = userEvent.setup();
    await user.click(field());
    await user.keyboard('abc');
    await user.pointer({ keys: '[MouseLeft>]', target: screen.getByRole('button') });
    expect(field()).not.toHaveFocus();
    expect(screen.queryByText(/is not a number/)).toBeNull();
    await user.pointer({ keys: '[/MouseLeft]', target: document.body });
    expect(await screen.findByText(/is not a number/)).toBeInTheDocument();
  });

  it('stops the submit of its form, takes the focus and says why in one place', async () => {
    const submit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    renderWithI18n(
      <form onSubmit={submit}>
        <input aria-label="Name" />
        <Host hold="text" initial="" />
        <button type="submit">Save</button>
      </form>,
      EN,
    );
    await userEvent.type(field(), 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(submit).not.toHaveBeenCalled();
    expect(field()).toHaveFocus();
    expect(await screen.findByText(/is not a number/)).toBeInTheDocument();
    await userEvent.clear(field());
    await userEvent.type(field(), '1,5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
