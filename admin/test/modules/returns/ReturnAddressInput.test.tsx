import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import coreEn from '../../../../packages/modules/_i18n/i18n/en.json';
import corePl from '../../../../packages/modules/_i18n/i18n/pl.json';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';
import returnsPl from '../../../../packages/modules/returns/i18n/pl.json';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * Issue #3777 — `returns`' form for its `returns.return_address` setting, contributed to
 * `settings.setting.editor`. It edits the value the host hands it and reports the next one; the
 * host keeps the draft and saves.
 */

const getSpy = vi.hoisted(() => vi.fn());

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: (...args: unknown[]) => getSpy(...args) } };
});

const { default: ReturnAddressInput } = await import('../../../../packages/modules/returns/src/admin/zones/ReturnAddressInput');

type Props = AdminZoneProps<'settings.setting.editor'>;

const EN = returnsEn as Record<string, string>;
const PL = returnsPl as Record<string, string>;
const ADDRESS = { name: 'Returns desk', street: 'Magazynowa 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' };

function serveCountries(): void {
  getSpy.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/dictionary')) {
      return {
        data: {
          countries: [
            { code: 'DE', label: 'Germany', alpha3Code: 'DEU', numericCode: '276', region: 'europe', subregion: null, dialCode: '+49', isEuMember: true, sortOrder: 2 },
            { code: 'PL', label: 'Poland', alpha3Code: 'POL', numericCode: '616', region: 'europe', subregion: null, dialCode: '+48', isEuMember: true, sortOrder: 1 },
          ],
        },
      };
    }
    return { data: [] };
  });
}

function props(overrides: Partial<Props> = {}): Props {
  return {
    settingCode: 'returns.return_address',
    ownerModule: 'returns',
    channelCode: null,
    value: ADDRESS,
    onChange: vi.fn(),
    readOnly: false,
    describedById: undefined,
    errors: {},
    onUnsupportedValue: vi.fn(),
    ...overrides,
  };
}

function render(p: Props, language: 'en' | 'pl' = 'en'): ReturnType<typeof renderWithI18n> {
  serveCountries();
  return renderWithI18n(
    <AppLanguageContext.Provider value={{ language, setLanguage: (): void => {} }}>
      <ReturnAddressInput {...p} />
    </AppLanguageContext.Provider>,
    language === 'en'
      ? { core: coreEn as Record<string, string>, returns: EN }
      : { core: corePl as Record<string, string>, returns: PL },
    { language },
  );
}

/** A field by its label; a required one carries the marker after it. */
const field = (key: string): HTMLInputElement => screen.getByLabelText(new RegExp(`^${EN[key]!}`)) as HTMLInputElement;

afterEach(() => {
  cleanup();
  getSpy.mockReset();
});

describe('ReturnAddressInput', () => {
  it('is contributed to settings.setting.editor, narrowed to returns.return_address', async () => {
    const { contributions } = await import('../../../../packages/modules/returns/src/admin/index');
    const editors = (contributions.zones ?? []).filter((zone) => zone.zone === 'settings.setting.editor');
    expect(editors).toHaveLength(1);
    expect(editors[0]!.match).toEqual({ settingCode: 'returns.return_address' });
  });

  it('shows each field of the stored address, the country by its name', async () => {
    render(props({ value: { ...ADDRESS, company: 'Endora', phone: '+48 22 000 00 00' } }));
    expect(field('returnAddressInput.name').value).toBe('Returns desk');
    expect(field('returnAddressInput.company').value).toBe('Endora');
    expect(field('returnAddressInput.street').value).toBe('Magazynowa 1');
    expect(field('returnAddressInput.postalCode').value).toBe('00-001');
    expect(field('returnAddressInput.city').value).toBe('Warszawa');
    expect(field('returnAddressInput.phone').value).toBe('+48 22 000 00 00');
    await waitFor(() => expect(field('returnAddressInput.countryCode').value).toMatch(/Poland/));
  });

  it('marks the fields the address needs, and only those', () => {
    render(props());
    for (const key of ['name', 'street', 'postalCode', 'city', 'countryCode']) {
      expect(field(`returnAddressInput.${key}`).getAttribute('aria-required'), key).toBe('true');
    }
    for (const key of ['company', 'phone']) {
      expect(field(`returnAddressInput.${key}`).getAttribute('aria-required'), key).toBeNull();
    }
    expect(screen.getByText(EN['returnAddressInput.requiredLegend']!)).toBeTruthy();
  });

  it('keeps the keyboard order of the address: name, company, street, postal code, city, country, telephone', () => {
    const { container } = render(props());
    const order = Array.from(container.querySelectorAll('input')).map((input) => input.id);
    const expected = ['name', 'company', 'street', 'postalCode', 'city', 'countryCode', 'phone'].map(
      (key) => field(`returnAddressInput.${key}`).id,
    );
    expect(order).toEqual(expected);
  });

  it('starts empty with nothing stored', () => {
    render(props({ value: null }));
    expect(field('returnAddressInput.name').value).toBe('');
    expect((screen.getByRole('button', { name: EN['returnAddressInput.clear']! }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('reports the address with one field changed, and leaves an emptied field out', () => {
    const onChange = vi.fn();
    render(props({ onChange }));
    fireEvent.change(field('returnAddressInput.city'), { target: { value: 'Kraków' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...ADDRESS, city: 'Kraków' });

    fireEvent.change(field('returnAddressInput.company'), { target: { value: 'Endora' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...ADDRESS, company: 'Endora' });

    fireEvent.change(field('returnAddressInput.street'), { target: { value: '' } });
    const { street: _street, ...withoutStreet } = ADDRESS;
    expect(onChange).toHaveBeenLastCalledWith(withoutStreet);
  });

  it('reports the country picked as its two-letter code', async () => {
    const onChange = vi.fn();
    render(props({ onChange }));
    const country = field('returnAddressInput.countryCode');
    fireEvent.click(country);
    fireEvent.click(await screen.findByRole('option', { name: /Germany/ }));
    expect(onChange).toHaveBeenLastCalledWith({ ...ADDRESS, countryCode: 'DE' });
  });

  it('clears the address to {}', () => {
    const onChange = vi.fn();
    render(props({ onChange }));
    fireEvent.click(screen.getByRole('button', { name: EN['returnAddressInput.clear']! }));
    expect(onChange).toHaveBeenCalledWith({});
  });

  it('shows a refused save’s errors at their fields and focuses the first in the form’s order', async () => {
    const value = { name: 'Returns desk', city: 'Warszawa', countryCode: 'pl' };
    render(props({ value, errors: { countryCode: 'ISO 3166-1 alpha-2', street: 'Required', postalCode: 'Required' } }));
    const street = field('returnAddressInput.street');
    await waitFor(() => expect(document.activeElement).toBe(street));
    expect(street.getAttribute('aria-invalid')).toBe('true');
    expect(field('returnAddressInput.postalCode').getAttribute('aria-invalid')).toBe('true');
    expect(field('returnAddressInput.countryCode').getAttribute('aria-invalid')).toBe('true');
    expect(field('returnAddressInput.name').getAttribute('aria-invalid')).toBeNull();
    // Each message is read with its field.
    const describedBy = street.getAttribute('aria-describedby') ?? '';
    const message = describedBy
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(message).toContain(EN['returnAddressInput.errorRequired']);
    expect(screen.getByText(EN['returnAddressInput.errorCountry']!)).toBeTruthy();
    // The server's English is not what the operator reads.
    expect(screen.queryByText('ISO 3166-1 alpha-2')).toBeNull();
  });

  it('drops a field’s error once the field is edited', () => {
    render(props({ value: { name: 'Returns desk' }, errors: { street: 'Required' } }));
    const street = field('returnAddressInput.street');
    expect(street.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(street, { target: { value: 'Magazynowa 1' } });
    expect(street.getAttribute('aria-invalid')).toBeNull();
  });

  it('is read-only when readOnly is set: no edit, no clear, and the fields stay readable', () => {
    const onChange = vi.fn();
    render(props({ onChange, readOnly: true }));
    const name = field('returnAddressInput.name');
    expect(name.readOnly).toBe(true);
    expect(name.value).toBe('Returns desk');
    fireEvent.change(name, { target: { value: 'x' } });
    expect((field('returnAddressInput.countryCode') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: EN['returnAddressInput.clear']! })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('says it cannot show a value that is no address, and renders nothing for it', () => {
    for (const value of [{ ...ADDRESS, floor: '3' }, { ...ADDRESS, postalCode: 1001 }]) {
      cleanup();
      const onUnsupportedValue = vi.fn();
      const { container } = render(props({ value, onUnsupportedValue }));
      expect(onUnsupportedValue, JSON.stringify(value)).toHaveBeenCalled();
      expect(container.querySelector('input')).toBeNull();
    }
    cleanup();
    const onUnsupportedValue = vi.fn();
    render(props({ value: {}, onUnsupportedValue }));
    expect(onUnsupportedValue).not.toHaveBeenCalled();
  });

  it('speaks Polish to a Polish operator', () => {
    render(props(), 'pl');
    expect(screen.getByLabelText(new RegExp(`^${PL['returnAddressInput.street']!}`))).toBeTruthy();
    expect(screen.getByRole('button', { name: PL['returnAddressInput.clear']! })).toBeTruthy();
  });

  it('has no accessibility violations, errors shown', async () => {
    const { container } = render(props({ value: { name: 'Returns desk' }, errors: { street: 'Required' } }));
    await expectNoAxeViolations(container);
  });
});
