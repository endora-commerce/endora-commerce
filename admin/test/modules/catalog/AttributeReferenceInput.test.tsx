import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import catalogEn from '../../../../packages/modules/catalog/i18n/en.json';
import catalogPl from '../../../../packages/modules/catalog/i18n/pl.json';

/**
 * `catalog`'s contribution to `settings.setting.input` (`specs/208-quote-line-editing/`
 * T026, contracts/catalog.md §4): the attribute picker of a reference setting
 * whose source is `catalog.attribute`. It reports through `onChange` and never
 * saves; the host does.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { default: AttributeReferenceInput } = await import(
  '../../../../packages/modules/catalog/src/admin/zones/AttributeReferenceInput'
);

type Props = AdminZoneProps<'settings.setting.input'>;
const EN = catalogEn as Record<string, string>;
const PL = catalogPl as Record<string, string>;

const attribute = (key: string, labels: Record<string, string>, valueType: string, labelDefault = key) => ({
  id: `id-${key}`,
  key,
  label: labels,
  labelDefault,
  valueType,
  displayAsSlider: false,
});

const ATTRIBUTES = [
  attribute('colour', { 'en-US': 'Colour', 'pl-PL': 'Kolor' }, 'enum'),
  attribute('size', { 'en-US': 'Size', 'pl-PL': 'Rozmiar' }, 'select'),
  attribute('features', { 'en-US': 'Features', 'pl-PL': 'Cechy' }, 'multiselect'),
  attribute('material_note', { 'en-US': 'Material note', 'pl-PL': 'Uwaga o materiale' }, 'string'),
  attribute('danger', { 'en-US': '<b>Bold</b>' }, 'string'),
  attribute('weight', { 'en-US': 'Weight' }, 'number'),
];

function Harness(props: Partial<Props> & { readonly onReport?: (next: unknown) => void }): ReactElement {
  const { onReport, ...rest } = props;
  const [value, setValue] = useState<string | readonly string[]>(rest.value ?? (rest.multiple === false ? '' : []));
  return (
    <AttributeReferenceInput
      settingCode="demo.columns"
      ownerModule="demo"
      referenceSource="catalog.attribute"
      referenceFilter={null}
      multiple
      readOnly={false}
      describedById={undefined}
      {...rest}
      value={value}
      onChange={(next) => {
        onReport?.(next);
        setValue(next);
      }}
    />
  );
}

function renderInput(props: Partial<Props> & { readonly onReport?: (next: unknown) => void } = {}, language: 'en' | 'pl' = 'en') {
  return render(
    <AppLanguageContext.Provider value={{ language, setLanguage: (): void => undefined }}>
      <TranslationProvider language={language} initialBundle={{ catalog: language === 'en' ? EN : PL }}>
        <Harness {...props} />
      </TranslationProvider>
    </AppLanguageContext.Provider>,
  );
}

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockResolvedValue({ data: ATTRIBUTES });
});
afterEach(() => cleanup());

describe('AttributeReferenceInput', () => {
  it('reads the attribute list from the admin catalogue API', async () => {
    renderInput();
    await screen.findByRole('searchbox');
    expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/catalog/attributes');
  });

  it('labels attributes in the admin’s language, and the search matches label and key', async () => {
    const user = userEvent.setup();
    renderInput({}, 'pl');
    const search = await screen.findByRole('searchbox');
    await user.type(search, 'rozm');
    expect(screen.getByRole('button', { name: 'Dodaj Rozmiar' })).toBeTruthy();
    await user.clear(search);
    await user.type(search, 'material_n');
    expect(screen.getByRole('button', { name: 'Dodaj Uwaga o materiale' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dodaj Kolor' })).toBeNull();
  });

  it('multiple: offers attributes of every type, adds, reorders with the buttons, removes, and reports the order', async () => {
    const user = userEvent.setup();
    const onReport = vi.fn();
    renderInput({ onReport });
    await screen.findByRole('searchbox');
    // Every type is offered, a multiselect and a text attribute included.
    expect(screen.getByRole('button', { name: 'Add Features' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Material note' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Add Colour' }));
    await user.click(screen.getByRole('button', { name: 'Add Features' }));
    await user.click(screen.getByRole('button', { name: 'Add Material note' }));
    expect(onReport).toHaveBeenLastCalledWith(['colour', 'features', 'material_note']);
    // An attribute already chosen is not offered again.
    expect(screen.queryByRole('button', { name: 'Add Colour' })).toBeNull();

    const up = screen.getByRole('button', { name: 'Move Material note up, 3 of 3' });
    up.focus();
    await user.keyboard('{Enter}');
    expect(onReport).toHaveBeenLastCalledWith(['colour', 'material_note', 'features']);
    // The live region says the move with its real position, never a raw placeholder.
    await waitFor(() =>
      expect(document.body.textContent).toContain('Material note moved to position 2 of 3.'),
    );
    await user.click(screen.getByRole('button', { name: 'Move Colour down, 1 of 3' }));
    expect(onReport).toHaveBeenLastCalledWith(['material_note', 'colour', 'features']);

    await user.click(screen.getByRole('button', { name: 'Remove Colour' }));
    expect(onReport).toHaveBeenLastCalledWith(['material_note', 'features']);
  });

  it('multiple: each chosen row has a keyboard reorder handle named with its position', async () => {
    renderInput({ value: ['colour', 'size'] });
    await screen.findByRole('searchbox');
    const handle = screen.getByRole('button', { name: 'Reorder Size, position 2 of 2' });
    expect(handle.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(handle.getAttribute('aria-describedby')!)?.textContent).toBe(
      EN['settingsAttributeInput.reorder.instructions'],
    );
    expect(handle.closest('li')?.getAttribute('draggable')).toBe('true');
  });

  it('single + single_select: offers only single-select attributes, and Clear sends an empty string', async () => {
    const user = userEvent.setup();
    const onReport = vi.fn();
    renderInput({ multiple: false, referenceFilter: 'single_select', value: '', onReport });
    await screen.findByRole('searchbox');
    expect(screen.getByRole('button', { name: 'Choose Colour' })).toBeTruthy(); // stored enum
    expect(screen.getByRole('button', { name: 'Choose Size' })).toBeTruthy(); // stored select
    expect(screen.queryByRole('button', { name: 'Choose Features' })).toBeNull(); // multiselect
    expect(screen.queryByRole('button', { name: 'Choose Material note' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Choose Size' }));
    expect(onReport).toHaveBeenLastCalledWith('size');
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onReport).toHaveBeenLastCalledWith('');
  });

  it('shows an unknown stored key as an unavailable attribute, in its place, removable, never as the key', async () => {
    const user = userEvent.setup();
    const onReport = vi.fn();
    const { container } = renderInput({ value: ['colour', 'gone_key', 'size'], onReport });
    await screen.findByRole('searchbox');
    const items = within(screen.getByRole('list', { name: 'Chosen attributes' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Colour'),
      expect.stringContaining('Unavailable attribute'),
      expect.stringContaining('Size'),
    ]);
    expect(container.textContent).not.toContain('gone_key');
    await user.click(screen.getByRole('button', { name: 'Remove Unavailable attribute' }));
    expect(onReport).toHaveBeenLastCalledWith(['colour', 'size']);
  });

  it('single: a stored key that is not single-select shows as unavailable', async () => {
    const { container } = renderInput({ multiple: false, referenceFilter: 'single_select', value: 'features' });
    await screen.findByRole('searchbox');
    expect(screen.getByText('Unavailable attribute')).toBeTruthy();
    expect(container.textContent).not.toContain('Features');
  });

  it('readOnly renders a plain ordered list of labels, with no inputs or buttons', async () => {
    const { container } = renderInput({ value: ['size', 'colour'], readOnly: true });
    await waitFor(() => expect(screen.getByText('Size')).toBeTruthy());
    const items = within(screen.getByRole('list', { name: 'Chosen attributes' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Size', 'Colour']);
    expect(container.querySelector('input, button, select, textarea')).toBeNull();
  });

  it('hints above 4 entries that the table scrolls horizontally', async () => {
    renderInput({ value: ['colour', 'size', 'features', 'material_note'] });
    await screen.findByRole('searchbox');
    expect(screen.queryByText(EN['settingsAttributeInput.manyHint']!)).toBeNull();
    cleanup();
    renderInput({ value: ['colour', 'size', 'features', 'material_note', 'weight'] });
    await screen.findByRole('searchbox');
    expect(screen.getByText(EN['settingsAttributeInput.manyHint']!)).toBeTruthy();
  });

  it('single with nothing chosen hints that the per-kind summary stays hidden', async () => {
    renderInput({ multiple: false, referenceFilter: 'single_select', value: '' });
    await screen.findByRole('searchbox');
    expect(screen.getByText(EN['settingsAttributeInput.emptySingleHint']!)).toBeTruthy();
  });

  it('renders a label containing markup as text', async () => {
    const { container } = renderInput({ value: ['danger'] });
    await screen.findByRole('searchbox');
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getAllByText('<b>Bold</b>').length).toBeGreaterThan(0);
  });
});
