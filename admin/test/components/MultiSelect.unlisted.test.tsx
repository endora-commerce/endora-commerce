import { useState, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MultiSelect } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/** A chosen value that has no option: with `unlistedLabel` it is shown, kept, and can be taken off. */
const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
];

let latest: string[] = [];

function mount(selected: string[], unlistedLabel?: string): void {
  latest = selected;
  function Host(): ReactNode {
    const [value, setValue] = useState(selected);
    return (
      <MultiSelect
        options={OPTIONS}
        selected={value}
        onChange={(next): void => {
          latest = next;
          setValue(next);
        }}
        placeholder="Any value"
        ariaLabel="Value"
        {...(unlistedLabel ? { unlistedLabel } : {})}
      />
    );
  }
  renderWithI18n(<Host />, shippedCoreBundle('en'));
}

const open = (): Promise<void> => userEvent.click(screen.getByRole('button', { name: 'Value' }));
const box = (name: RegExp): HTMLInputElement => screen.getByRole('checkbox', { name });

describe('MultiSelect with a chosen value that has no option', () => {
  it('names the value on the trigger instead of the placeholder', () => {
    mount(['gone'], 'Not in the list');
    expect(screen.getByRole('button', { name: 'Value' }).textContent).toBe('Not in the list');
  });

  it('keeps the value when another option is picked and dropped', async () => {
    mount(['gone', 'b'], 'Not in the list');
    await open();
    await userEvent.click(box(/Alpha/));
    expect(latest).toEqual(['a', 'b', 'gone']);
    await userEvent.click(box(/Beta/));
    expect(latest).toEqual(['a', 'gone']);
  });

  it('lets the value be taken off, and put back while the panel is open', async () => {
    mount(['gone'], 'Not in the list');
    await open();
    await userEvent.click(box(/Not in the list\s*gone/));
    expect(latest).toEqual([]);
    await userEvent.click(box(/Not in the list\s*gone/));
    expect(latest).toEqual(['gone']);
  });

  it('lists the options alone without `unlistedLabel`', async () => {
    mount(['gone']);
    await open();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  });
});
