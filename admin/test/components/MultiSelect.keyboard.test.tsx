import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MultiSelect } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/** Escape closes the panel, returns to the trigger, and is not passed on as a fresh Escape. */
const onDocument = vi.fn((event: KeyboardEvent) => event.defaultPrevented);

afterEach(() => {
  document.removeEventListener('keydown', onDocument);
  onDocument.mockClear();
});

describe('MultiSelect — keyboard', () => {
  it.each(['the search box', 'an option'])('closes on Escape from %s', async (from) => {
    renderWithI18n(
      <MultiSelect
        options={[{ value: 'a', label: 'Alpha' }]}
        selected={[]}
        onChange={vi.fn()}
        placeholder="Any value"
        ariaLabel="Value"
        searchable
      />,
      shippedCoreBundle('en'),
    );
    const trigger = screen.getByRole('button', { name: 'Value' });
    await userEvent.click(trigger);
    if (from === 'an option') await userEvent.tab();
    expect(from === 'an option' ? screen.getByRole('checkbox') : screen.getByRole('textbox')).toHaveFocus();
    document.addEventListener('keydown', onDocument);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(trigger).toHaveFocus();
    expect(onDocument.mock.results.map((result) => result.value)).not.toContain(false);
  });
});
