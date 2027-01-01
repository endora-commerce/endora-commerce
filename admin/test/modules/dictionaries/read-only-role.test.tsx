import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { Country, DictionaryCurrency, DictionaryLanguage, DictionaryTranslation } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { adminSession, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3238 — a role holding `dictionary.read` alone sees the whole registry
 * and is offered no write: no Add, no reordering, a row menu that only opens the
 * entry, an editor whose fields are read-only and which has no Save, a
 * translations list with no Save or Remove, no country links to tick and no
 * primary to set, and no cache invalidation on the audit screen. A role holding
 * `dictionary.write` sees every control as before.
 */

const listCountries = vi.fn();
const listCurrencies = vi.fn();
const listLanguages = vi.fn();
const listTranslations = vi.fn();
const listTranslatedLanguages = vi.fn();
const getOrphanAudit = vi.fn();

vi.mock('../../../../packages/modules/dictionaries/src/admin/api/client', () => ({
  dictionaryClient: {
    listCountries: (...args: unknown[]) => listCountries(...args),
    listCurrencies: (...args: unknown[]) => listCurrencies(...args),
    listLanguages: (...args: unknown[]) => listLanguages(...args),
    listTranslations: (...args: unknown[]) => listTranslations(...args),
    listTranslatedLanguages: (...args: unknown[]) => listTranslatedLanguages(...args),
    getOrphanAudit: (...args: unknown[]) => getOrphanAudit(...args),
  },
}));

const { DictionaryPage } = await import('../../../../packages/modules/dictionaries/src/admin/pages/DictionaryPage');
const { DictionaryAuditPage } = await import('../../../../packages/modules/dictionaries/src/admin/pages/AuditPage');
const { contributions } = await import('../../../../packages/modules/dictionaries/src/admin/index');

const STAMP = { createdAt: '2026-08-19T00:00:00.000Z', updatedAt: '2026-08-19T00:00:00.000Z' };

const COUNTRIES = [
  { code: 'PL', alpha3Code: 'POL', numericCode: '616', label: 'Poland', region: 'Europe', subregion: null, dialCode: '+48', isEuMember: true, defaultCurrencyCode: 'PLN', isDefault: true, isActive: true, sortOrder: 10, ...STAMP },
  { code: 'DE', alpha3Code: 'DEU', numericCode: '276', label: 'Germany', region: 'Europe', subregion: null, dialCode: '+49', isEuMember: true, defaultCurrencyCode: 'EUR', isDefault: false, isActive: true, sortOrder: 20, ...STAMP },
] as unknown as Country[];

const CURRENCIES: DictionaryCurrency[] = [
  { code: 'PLN', label: 'Polish zloty', symbol: 'zł', symbolPosition: 'suffix', decimalPlaces: 2, isDefault: true, isActive: true, sortOrder: 10, ...STAMP },
  { code: 'EUR', label: 'Euro', symbol: '€', symbolPosition: 'prefix', decimalPlaces: 2, isDefault: false, isActive: true, sortOrder: 20, ...STAMP },
];

const LANGUAGES: DictionaryLanguage[] = [
  { code: 'en-US', label: 'English', nativeLabel: 'English', isRtl: false, fallbackCode: null, isDefault: true, isActive: true, sortOrder: 10, countries: ['PL'], ...STAMP },
  { code: 'pl-PL', label: 'Polish', nativeLabel: 'Polski', isRtl: false, fallbackCode: null, isDefault: false, isActive: true, sortOrder: 20, countries: ['PL'], ...STAMP },
];

const TRANSLATION: DictionaryTranslation = { entryType: 'country', entryCode: 'DE', languageCode: 'pl-PL', label: 'Niemcy', ...STAMP };

const BUNDLE = { ...shippedCoreBundle('en'), ...shippedModuleBundle('dictionaries', 'en') };
const DICT = shippedModuleBundle('dictionaries', 'en').dictionaries!;
const CORE = shippedCoreBundle('en').core!;

const READER = ['dictionary.read'];
const WRITER = ['dictionary.write'];

function renderPage(permissions: readonly string[], url = '/dictionary'): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[url]}>
        <DictionaryPage />
      </MemoryRouter>,
      { session: adminSession({ permissions: [...permissions] }) },
    ),
    BUNDLE,
  );
}

function renderAudit(permissions: readonly string[]): void {
  renderWithI18n(
    withSession(
      <MemoryRouter>
        <DictionaryAuditPage />
      </MemoryRouter>,
      { session: adminSession({ permissions: [...permissions] }) },
    ),
    BUNDLE,
  );
}

const menuName = (code: string): string => DICT['action.rowMenu']!.replace('{code}', code);

async function openRowMenu(rowText: string, code: string): Promise<string[]> {
  const row = screen.getByText(rowText).closest('tr')!;
  await userEvent.setup().click(within(row).getByRole('button', { name: menuName(code) }));
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent ?? '');
}

const reorderButtons = (): HTMLElement[] => [
  ...screen.queryAllByRole('button', { name: CORE['reorder.moveUp']! }),
  ...screen.queryAllByRole('button', { name: CORE['reorder.moveDown']! }),
];

beforeEach(() => {
  listCountries.mockReset().mockResolvedValue({ data: COUNTRIES });
  listCurrencies.mockReset().mockResolvedValue({ data: CURRENCIES });
  listLanguages.mockReset().mockResolvedValue({ data: LANGUAGES });
  listTranslations.mockReset().mockImplementation(async (_type: string, code: string) => ({ data: code === 'DE' ? [TRANSLATION] : [] }));
  listTranslatedLanguages.mockReset().mockResolvedValue({ data: { DE: [TRANSLATION.languageCode] } });
  getOrphanAudit.mockReset().mockResolvedValue({ data: [], meta: { generatedAt: '2026-12-01T10:00:00.000Z', total: 0 } });
});

describe('dictionaries admin contributions accept either code (issue #3238)', () => {
  it('opens every route and both sidebar entries to dictionary.read or dictionary.write', () => {
    for (const route of contributions.routes ?? []) {
      expect(route.requiredPermission, route.path).toEqual(['dictionary.read', 'dictionary.write']);
    }
    expect((contributions.nav ?? []).map((entry) => [entry.to, entry.requiredPermission])).toEqual([
      ['/dictionary', ['dictionary.read', 'dictionary.write']],
      ['/admin/dictionaries/audit', ['dictionary.read', 'dictionary.write']],
    ]);
  });
});

describe('DictionaryPage — a dictionary.read role (issue #3238)', () => {
  it('lists the countries with no Add, no reordering, and a row menu that only opens the entry', async () => {
    renderPage(READER);
    await screen.findByText('Germany');
    expect(screen.getByText('Poland')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: DICT['countries.addCountry']! })).toBeNull();
    expect(reorderButtons()).toEqual([]);
    expect(await openRowMenu('Germany', 'DE')).toEqual([DICT['action.view']]);
  });

  it('opens a country read-only: every field readable, no Save, translations with no Save or Remove', async () => {
    renderPage(READER);
    await screen.findByText('Germany');
    await openRowMenu('Germany', 'DE');
    await userEvent.setup().click(screen.getByRole('menuitem', { name: DICT['action.view']! }));
    expect(screen.getByRole('heading', { name: DICT['editor.viewTitle']!.replace('{code}', 'DE') })).toBeInTheDocument();
    const label = screen.getByLabelText(DICT['field.label']!) as HTMLInputElement;
    expect(label.value).toBe('Germany');
    expect(label).toHaveAttribute('readonly');
    expect(label).not.toBeDisabled();
    expect(screen.getByLabelText(DICT['field.code']!)).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: DICT['action.save']! })).toBeNull();
    expect(screen.getByRole('button', { name: DICT['action.close']! })).toBeInTheDocument();
    const translation = await screen.findByDisplayValue('Niemcy');
    expect(translation).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: DICT['translations.save']! })).toBeNull();
    expect(screen.queryByRole('button', { name: DICT['translations.remove']! })).toBeNull();
  });

  it('says how to see an entry rather than how to create one', async () => {
    renderPage(READER);
    await screen.findByText('Germany');
    expect(screen.getByText(DICT['editor.selectHintReadOnly']!)).toBeInTheDocument();
    expect(screen.queryByText(DICT['countries.editor.selectHint']!)).toBeNull();
  });

  it('lists the currencies with no Add or reordering, and opens one with no Save', async () => {
    renderPage(READER, '/dictionary?tab=currencies');
    await screen.findByText('Euro');
    expect(screen.queryByRole('button', { name: DICT['currencies.addCurrency']! })).toBeNull();
    expect(reorderButtons()).toEqual([]);
    expect(await openRowMenu('Euro', 'EUR')).toEqual([DICT['action.view']]);
    await userEvent.setup().click(screen.getByRole('menuitem', { name: DICT['action.view']! }));
    expect(screen.getByLabelText(DICT['field.symbol']!)).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: DICT['action.save']! })).toBeNull();
  });

  it('lists the languages with no Add or reordering, and opens one with no Save, links or primary to set', async () => {
    renderPage(READER, '/dictionary?tab=languages');
    await screen.findByText('Polski');
    expect(screen.queryByRole('button', { name: DICT['languages.addLanguage']! })).toBeNull();
    expect(reorderButtons()).toEqual([]);
    expect(await openRowMenu('Polski', 'pl-PL')).toEqual([DICT['action.view']]);
    await userEvent.setup().click(screen.getByRole('menuitem', { name: DICT['action.view']! }));
    expect(screen.getByLabelText(DICT['field.nativeLabel']!)).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: DICT['action.save']! })).toBeNull();
    // Each Set as primary is named after its country (`action.makePrimaryNamed`).
    expect(screen.queryAllByRole('button', { name: new RegExp(`^${DICT['action.makePrimary']!}`) })).toEqual([]);
    const linked = screen.getAllByRole('checkbox').filter((box) => box.closest('.max-h-72'));
    expect(linked.length).toBeGreaterThan(0);
    for (const box of linked) expect(box).toBeDisabled();
  });

  it('shows no Add in an empty dictionary', async () => {
    listCountries.mockResolvedValue({ data: [] });
    renderPage(READER);
    await screen.findByText(DICT['countries.emptyState.title']!);
    expect(screen.queryByRole('button', { name: DICT['countries.addCountry']! })).toBeNull();
  });
});

describe('DictionaryPage — a dictionary.write role sees every control as before (issue #3238)', () => {
  it('offers Add, reordering and the full row menu', async () => {
    renderPage(WRITER);
    await screen.findByText('Germany');
    expect(screen.getByRole('button', { name: DICT['countries.addCountry']! })).toBeInTheDocument();
    expect(reorderButtons().length).toBeGreaterThan(0);
    expect(await openRowMenu('Germany', 'DE')).toEqual([DICT['action.edit'], DICT['action.setDefault'], DICT['action.delete']]);
  });

  it('opens a country editable, with Save and the translation controls', async () => {
    renderPage(WRITER);
    await screen.findByText('Germany');
    await openRowMenu('Germany', 'DE');
    await userEvent.setup().click(screen.getByRole('menuitem', { name: DICT['action.edit']! }));
    expect(screen.getByLabelText(DICT['field.label']!)).not.toHaveAttribute('readonly');
    await screen.findByDisplayValue('Niemcy');
    // The editor's Save and each translation's Save carry the same word.
    const saves = screen.getAllByRole('button', { name: DICT['action.save']! });
    expect(saves.filter((button) => button.getAttribute('type') === 'submit')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: DICT['translations.save']! }).length).toBeGreaterThan(1);
    expect(screen.getAllByRole('button', { name: DICT['translations.remove']! }).length).toBeGreaterThan(0);
  });
});

describe('DictionaryAuditPage — the cache invalidation is the writer’s (issue #3238)', () => {
  it('shows a dictionary.read role the report and no Invalidate cache', async () => {
    renderAudit(READER);
    await screen.findByText(DICT['audit.empty']!);
    expect(screen.getByRole('button', { name: DICT['audit.refresh']! })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: DICT['audit.invalidateCache']! })).toBeNull();
  });

  it('shows a dictionary.write role Invalidate cache', async () => {
    renderAudit(WRITER);
    await screen.findByText(DICT['audit.empty']!);
    await waitFor(() => expect(screen.getByRole('button', { name: DICT['audit.invalidateCache']! })).toBeInTheDocument());
  });
});
