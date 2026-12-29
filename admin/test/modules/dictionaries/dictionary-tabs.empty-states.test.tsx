import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Country, DictionaryCurrency, DictionaryLanguage } from '@endora-commerce/contracts';
import type { ReactElement } from 'react';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';

/**
 * Issue #1448 (UX audit 2026-11-17, DS-15) — the three dictionary tabs.
 *
 * Countries and Currencies drew an empty table when the search matched
 * nothing; Languages said "No languages match the current filters." in a
 * table cell, filtered or not. Each tab now shows the kit `EmptyState`:
 * `no-data` when the dictionary holds nothing, `no-results` with *Clear
 * filters* — which empties the search (and the language status filter) and
 * returns focus to the search box — when the filters hide every row.
 */

const listLanguages = vi.fn();
const listCountries = vi.fn();
const listCurrencies = vi.fn();
const listTranslations = vi.fn();
const listTranslatedLanguages = vi.fn();

vi.mock('../../../../packages/modules/dictionaries/src/admin/api/client', () => ({
  dictionaryClient: {
    listLanguages: (...args: unknown[]) => listLanguages(...args),
    listCountries: (...args: unknown[]) => listCountries(...args),
    listCurrencies: (...args: unknown[]) => listCurrencies(...args),
    listTranslations: (...args: unknown[]) => listTranslations(...args),
    listTranslatedLanguages: (...args: unknown[]) => listTranslatedLanguages(...args),
  },
}));

const { LanguagesTab } = await import('../../../../packages/modules/dictionaries/src/admin/tabs/LanguagesTab');
const { CountriesTab } = await import('../../../../packages/modules/dictionaries/src/admin/tabs/CountriesTab');
const { CurrenciesTab } = await import('../../../../packages/modules/dictionaries/src/admin/tabs/CurrenciesTab');

const STAMP = { createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z' };

const LANGUAGE: DictionaryLanguage = {
  code: 'pl-PL',
  label: 'Polski',
  nativeLabel: 'Polski',
  isRtl: false,
  fallbackCode: null,
  isDefault: true,
  isActive: true,
  sortOrder: 0,
  countries: [],
  ...STAMP,
};

const COUNTRY: Country = {
  code: 'PL',
  alpha3Code: 'POL',
  numericCode: '616',
  label: 'Poland',
  region: 'Europe',
  subregion: null,
  dialCode: null,
  isEuMember: true,
  defaultCurrencyCode: null,
  isActive: true,
  isDefault: true,
  sortOrder: 0,
  ...STAMP,
};

const CURRENCY: DictionaryCurrency = {
  code: 'PLN',
  label: 'Polski złoty',
  symbol: 'zł',
  symbolPosition: 'suffix',
  decimalPlaces: 2,
  isDefault: true,
  isActive: true,
  sortOrder: 0,
  ...STAMP,
};

interface Case {
  name: string;
  scope: 'languages' | 'countries' | 'currencies';
  render: () => ReactElement;
  renderReader: () => ReactElement;
  addKey: string;
  answer: (rows: 'none' | 'one') => void;
}

const CASES: Case[] = [
  {
    name: 'Languages',
    scope: 'languages',
    render: () => <LanguagesTab canWrite />,
    renderReader: () => <LanguagesTab canWrite={false} />,
    addKey: 'languages.addLanguage',
    answer: (rows) => {
      listLanguages.mockResolvedValue({ data: rows === 'one' ? [LANGUAGE] : [] });
      listCountries.mockResolvedValue({ data: [] });
    },
  },
  {
    name: 'Countries',
    scope: 'countries',
    render: () => <CountriesTab canWrite />,
    renderReader: () => <CountriesTab canWrite={false} />,
    addKey: 'countries.addCountry',
    answer: (rows) => {
      listCountries.mockResolvedValue({ data: rows === 'one' ? [COUNTRY] : [] });
      listCurrencies.mockResolvedValue({ data: [] });
      listLanguages.mockResolvedValue({ data: [] });
    },
  },
  {
    name: 'Currencies',
    scope: 'currencies',
    render: () => <CurrenciesTab canWrite />,
    renderReader: () => <CurrenciesTab canWrite={false} />,
    addKey: 'currencies.addCurrency',
    answer: (rows) => {
      listCurrencies.mockResolvedValue({ data: rows === 'one' ? [CURRENCY] : [] });
      listLanguages.mockResolvedValue({ data: [] });
    },
  },
];

const bundle = (scope: string) => ({
  ...passthroughBundle('dictionaries', [
    `${scope}.searchLabel`,
    `${scope}.searchPlaceholder`,
    `${scope}.empty`,
    `${scope}.emptyState.title`,
    `${scope}.emptyState.body`,
    `${scope}.emptyState.bodyReadOnly`,
    `${scope}.addCountry`,
    `${scope}.addCurrency`,
    `${scope}.addLanguage`,
  ]),
  ...passthroughBundle('core', ['common.emptyState.clearFilters']),
});

const block = (): Element | null => document.querySelector('[data-empty-state]');

describe.each(CASES)('$name tab — empty states (#1448)', ({ scope, render, answer }) => {
  beforeEach(() => {
    for (const mock of [listLanguages, listCountries, listCurrencies, listTranslations, listTranslatedLanguages]) mock.mockReset();
    listTranslations.mockResolvedValue({ data: [] });
    listTranslatedLanguages.mockResolvedValue({ data: {} });
  });

  it('says the dictionary holds nothing yet, with no Clear filters', async () => {
    answer('none');
    renderWithI18n(render(), bundle(scope));
    expect(await screen.findByText(`${scope}.emptyState.title`)).toBeTruthy();
    expect(screen.getByText(`${scope}.emptyState.body`)).toBeTruthy();
    expect(block()!.getAttribute('data-empty-state')).toBe('no-data');
    expect(screen.queryByRole('button', { name: 'common.emptyState.clearFilters' })).toBeNull();
  });

  it('tells a search that matches nothing apart, and clears it from there', async () => {
    answer('one');
    renderWithI18n(render(), bundle(scope));
    const search = (await screen.findByPlaceholderText(`${scope}.searchPlaceholder`)) as HTMLInputElement;
    await waitFor(() => expect(document.querySelectorAll('tbody tr').length).toBe(1));
    fireEvent.change(search, { target: { value: 'zzzz' } });
    expect(await screen.findByText(`${scope}.empty`)).toBeTruthy();
    expect(block()!.getAttribute('data-empty-state')).toBe('no-results');
    expect(screen.queryByText(`${scope}.emptyState.title`)).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'common.emptyState.clearFilters' }));
    expect(search.value).toBe('');
    await waitFor(() => expect(document.querySelectorAll('tbody tr').length).toBe(1));
    await waitFor(() => expect(document.activeElement).toBe(search));
  });
});

/**
 * Issue #3238 — a role holding `dictionary.read` alone has no Add, so the empty
 * dictionary does not tell it to add the first entry: it says who can.
 */
describe.each(CASES)('$name tab — the empty dictionary for a reader (#3238)', ({ scope, render, renderReader, addKey, answer }) => {
  beforeEach(() => {
    for (const mock of [listLanguages, listCountries, listCurrencies, listTranslations, listTranslatedLanguages]) mock.mockReset();
    listTranslations.mockResolvedValue({ data: [] });
    listTranslatedLanguages.mockResolvedValue({ data: {} });
  });

  it('shows a reader the reader text and no Add', async () => {
    answer('none');
    renderWithI18n(renderReader(), bundle(scope));
    expect(await screen.findByText(`${scope}.emptyState.title`)).toBeTruthy();
    expect(screen.getByText(`${scope}.emptyState.bodyReadOnly`)).toBeTruthy();
    expect(screen.queryByText(`${scope}.emptyState.body`)).toBeNull();
    expect(block()!.querySelector('button')).toBeNull();
    expect(screen.queryByRole('button', { name: addKey })).toBeNull();
  });

  it('shows a writer the text that invites the first entry, with Add', async () => {
    answer('none');
    renderWithI18n(render(), bundle(scope));
    expect(await screen.findByText(`${scope}.emptyState.body`)).toBeTruthy();
    expect(screen.queryByText(`${scope}.emptyState.bodyReadOnly`)).toBeNull();
    expect(within(block() as HTMLElement).getByRole('button', { name: addKey })).toBeTruthy();
  });
});

describe('Languages tab — the status filter counts as a filter (#1448)', () => {
  it('offers Clear filters when only the status filter hides every row, and resets it', async () => {
    for (const mock of [listLanguages, listCountries, listTranslations, listTranslatedLanguages]) mock.mockReset();
    listTranslations.mockResolvedValue({ data: [] });
    listTranslatedLanguages.mockResolvedValue({ data: {} });
    CASES[0]!.answer('one');
    renderWithI18n(<LanguagesTab canWrite />, {
      ...bundle('languages'),
      dictionaries: { ...bundle('languages').dictionaries, 'languages.filter.status': 'languages.filter.status' },
    });
    await waitFor(() => expect(document.querySelectorAll('tbody tr').length).toBe(1));
    const status = screen.getByLabelText('languages.filter.status') as HTMLSelectElement;
    fireEvent.change(status, { target: { value: 'inactive' } });
    expect(await screen.findByText('languages.empty')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'common.emptyState.clearFilters' }));
    expect(status.value).toBe('all');
    await waitFor(() => expect(document.querySelectorAll('tbody tr').length).toBe(1));
  });
});
