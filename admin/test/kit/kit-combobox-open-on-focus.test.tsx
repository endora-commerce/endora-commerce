import { describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Combobox, type ComboboxOption } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * `<Combobox openOnFocus={false}>` — a field whose focus is given back to it
 * (after a choice, after a chip is removed) without opening its list, which on
 * a narrow screen would stand over the form and take the first Escape. It
 * still opens by click, by typing and by the arrow keys, and every other
 * combobox keeps opening on focus as before.
 */

const EN = shippedCoreBundle('en');

const OPTIONS: ComboboxOption<string>[] = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Bravo' },
];

function field(): HTMLElement {
  return screen.getByRole('combobox', { name: 'Pick one' });
}

function renderField(openOnFocus?: boolean): void {
  renderWithI18n(
    <Combobox
      options={OPTIONS}
      value={null}
      onChange={vi.fn()}
      ariaLabel="Pick one"
      {...(openOnFocus === undefined ? {} : { openOnFocus })}
    />,
    EN,
  );
}

describe('Combobox opening on focus', () => {
  it('opens on focus by default, as every combobox did', () => {
    renderField();
    act(() => field().focus());
    expect(field()).toHaveAttribute('aria-expanded', 'true');
  });

  it('with openOnFocus false, takes the focus without opening', () => {
    renderField(false);
    act(() => field().focus());
    expect(field()).toHaveFocus();
    expect(field()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('with openOnFocus false, still opens by click, by the arrow keys and by typing', async () => {
    const user = userEvent.setup();
    renderField(false);
    await user.click(field());
    expect(field()).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(field()).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{ArrowDown}');
    expect(field()).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    await user.keyboard('Br');
    expect(field()).toHaveAttribute('aria-expanded', 'true');
  });
});
