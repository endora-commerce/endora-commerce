import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import en from '../../../../packages/modules/dictionaries/i18n/en.json';

/**
 * The shop pins the countries numbered below 100 and lists the others alphabetically
 * (`storefront/lib/dictionary/country-order.ts`). The operator reads that where the number is set.
 */
vi.mock('../../../../packages/modules/dictionaries/src/admin/api/client', () => ({
  dictionaryClient: {
    listLanguages: async () => ({ data: [], pagination: { page: 1, pageSize: 250, total: 0, totalPages: 0 } }),
    listCountries: async () => ({ data: [], pagination: { page: 1, pageSize: 250, total: 0, totalPages: 0 } }),
    listTranslations: async () => ({ data: [] }),
    listTranslatedLanguages: async () => ({ data: {} }),
  },
}));

const { CountriesTab } = await import('../../../../packages/modules/dictionaries/src/admin/tabs/CountriesTab');

describe('the sort order of a country', () => {
  it('says under the field what the number does in the shop, and explains it in the help', async () => {
    const user = userEvent.setup();
    renderWithI18n(<CountriesTab canWrite />, { dictionaries: en });
    await user.click((await screen.findAllByRole('button', { name: en['countries.addCountry'] }))[0]!);

    const field = await screen.findByRole('spinbutton', { name: new RegExp(en['field.sortOrder']) });
    expect(field).toHaveAccessibleDescription(expect.stringContaining(en['countries.sortOrder.hint']));
    expect(en['countries.sortOrder.help']).toContain('countries below 100 come first');
  });
});
