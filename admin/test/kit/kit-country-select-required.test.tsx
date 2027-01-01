import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { CountrySelect } from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #3777 — a required country is announced as required. `FormField`'s asterisk is hidden from
 * assistive technology and its `aria-required` lands on the field's root, which `CountrySelect`
 * does not forward; `required` puts it on the combobox input itself.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: vi.fn(async () => ({ data: { countries: [] } })) } };
});

function render(required?: boolean): void {
  renderWithI18n(
    <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
      <CountrySelect value={null} onChange={vi.fn()} ariaLabel="Country" {...(required === undefined ? {} : { required })} />
    </AppLanguageContext.Provider>,
    shippedCoreBundle('en'),
  );
}

afterEach(() => cleanup());

describe('CountrySelect — required', () => {
  it('marks the input aria-required when required', () => {
    render(true);
    expect(screen.getByRole('combobox', { name: 'Country' }).getAttribute('aria-required')).toBe('true');
  });

  it('leaves it unmarked otherwise', () => {
    render();
    expect(screen.getByRole('combobox', { name: 'Country' }).getAttribute('aria-required')).toBeNull();
    cleanup();
    render(false);
    expect(screen.getByRole('combobox', { name: 'Country' }).getAttribute('aria-required')).toBeNull();
  });
});
