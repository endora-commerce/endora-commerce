import { useState, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Combobox, type ComboboxOption } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #3838 — "PL" typed into a country and left with Tab was dropped without a word, and the
 * form was saved without a country. Text that names one option is that option.
 */
const COUNTRIES: ComboboxOption<string>[] = [
  { value: 'DE', label: 'Germany (DE)' },
  { value: 'DK', label: 'Denmark (DK)' },
  { value: 'PL', label: 'Poland (PL)' },
  { value: 'SE', label: 'Sweden (SE)' },
];

function Field({ manualFilter = false }: { manualFilter?: boolean }): ReactNode {
  const [value, setValue] = useState<string | null>(null);
  return (
    <>
      <Combobox options={COUNTRIES} value={value} onChange={setValue} ariaLabel="Country" manualFilter={manualFilter} />
      <input aria-label="Next" />
      <output>{value ?? 'none'}</output>
    </>
  );
}

async function type(text: string, leave: 'tab' | 'click' | 'escape', manualFilter = false): Promise<string | null> {
  const user = userEvent.setup();
  const { unmount } = renderWithI18n(<Field manualFilter={manualFilter} />, shippedCoreBundle('en'));
  await user.click(screen.getByRole('combobox', { name: 'Country' }));
  await user.keyboard(text);
  if (leave === 'tab') await user.tab();
  else if (leave === 'click') await user.click(screen.getByRole('textbox', { name: 'Next' }));
  else await user.keyboard('{Escape}');
  expect(screen.queryByRole('listbox')).toBeNull();
  const value = document.querySelector('output')!.textContent;
  unmount();
  return value;
}

describe('Combobox: text typed and not picked from the list', () => {
  it('takes the option whose code was typed, by Tab and by a click elsewhere', async () => {
    expect(await type('pl', 'tab')).toBe('PL');
    expect(await type('PL', 'click')).toBe('PL');
    // "de" is also in "Sweden" and "Denmark": the code decides.
    expect(await type('DE', 'tab')).toBe('DE');
  });

  it('takes the only option left by Tab, and not by a click elsewhere', async () => {
    expect(await type('pol', 'tab')).toBe('PL');
    expect(await type('pol', 'click')).toBe('none');
  });

  it('takes nothing when the text names none or several, or after Escape', async () => {
    expect(await type('xx', 'tab')).toBe('none');
    expect(await type('en', 'tab')).toBe('none');
    expect(await type('PL', 'escape')).toBe('none');
  });

  it('takes nothing from a list the server filters, which may answer older text', async () => {
    expect(await type('PL', 'tab', true)).toBe('none');
  });
});
