import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import {
  adminSession,
  everyDeclaredModule,
  modulePresence,
  renderWithSession,
} from '../../helpers/render-with-session';
import { CHANNEL_ID, LANGUAGES, OTHER_CHANNEL_ID, SUMMARY, messageRow } from './fixtures';

/**
 * Spec 206 FR-022, US2 — the Scope picker on Settings → Translations reads its
 * channels from the editor's own route, `GET /api/v1/admin/i18n/translations/channels`,
 * which `translations:read` opens. It used to read `GET /api/v1/admin/sales-channels`,
 * which a role holding only the two translation codes is refused, so the picker
 * showed a permission sentence and no channel could be chosen.
 *
 * Nothing between the screen and the transport is mocked here — the module's own
 * client and the kit's real `SalesChannelPicker` run — so the URL asserted is the
 * one the browser would ask for.
 */

const SCOPE_CHANNELS_URL = '/api/v1/admin/i18n/translations/channels';

const SCOPE_CHANNELS = [
  { id: CHANNEL_ID, code: 'b2b', name: { 'en-US': 'Wholesale', 'pl-PL': 'Hurt' }, active: true },
  { id: OTHER_CHANNEL_ID, code: 'outlet', name: { 'en-US': 'Outlet' }, active: false },
];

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

function answer(url: string): unknown {
  if (url === SCOPE_CHANNELS_URL) return { data: SCOPE_CHANNELS };
  if (url.startsWith('/api/v1/admin/i18n/translations/summary')) return { data: SUMMARY };
  if (url.startsWith('/api/v1/admin/i18n/translations?')) {
    return { data: { items: [messageRow()], total: 1, page: 1, pageSize: 25 } };
  }
  if (url.startsWith('/api/v1/admin/i18n/languages')) return { data: LANGUAGES };
  throw new Error(`unexpected GET ${url}`);
}

const { TranslationsPage } = await import('../../../../packages/modules/_i18n/src/admin/pages/TranslationsPage');

/** `language` other than English nests the admin language under the session's English provider. */
function renderPage(language = 'en'): ReturnType<typeof renderWithSession> {
  const page = (
    // The kit's picker reads the admin language, a context with no fallback.
    <AppLanguageContext.Provider value={{ language, setLanguage: (): void => {} }}>
      <MemoryRouter initialEntries={['/settings/translations']}>
        <TranslationsPage />
      </MemoryRouter>
    </AppLanguageContext.Provider>
  );
  const core = shippedCoreBundle('en');
  return renderWithSession(
    language === 'en' ? page : (
      <TranslationProvider language={language} initialBundle={core} initialFallbackBundle={core}>
        {page}
      </TranslationProvider>
    ),
    {
      // Only the two translation codes: no `sales_channels:read`.
      session: adminSession({ permissions: ['translations:read', 'translations:write'] }),
      presence: modulePresence({ present: everyDeclaredModule() }),
      bundle: shippedCoreBundle('en'),
    },
  );
}

function listedUrls(): string[] {
  return getSpy.mock.calls.map((call) => String(call[0]));
}

describe('Settings → Translations — the Scope picker’s channels (spec 206 FR-022)', () => {
  beforeEach(() => {
    getSpy.mockReset();
    getSpy.mockImplementation(async (url: string) => answer(url));
  });

  it('reads the channels from the editor’s route and offers the active ones', async () => {
    renderPage();
    await waitFor(() => expect(listedUrls()).toContain(SCOPE_CHANNELS_URL));
    expect(listedUrls().some((url) => url.startsWith('/api/v1/admin/sales-channels'))).toBe(false);

    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Scope' }));
    const options = await within(await screen.findByRole('listbox')).findAllByRole('option');
    // Scope narrows to an active channel; the inactive one is not offered.
    expect(options.map((option) => option.textContent)).toEqual(['Wholesaleb2b']);
    expect(screen.queryByText('You do not have permission to perform this action.')).toBeNull();
  });

  it('switches the list to the channel chosen', async () => {
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('combobox', { name: 'Scope' }));
    fireEvent.click(await screen.findByRole('option', { name: /Wholesale/ }));
    await waitFor(() =>
      expect(listedUrls().some((url) => url.startsWith('/api/v1/admin/i18n/translations?') && url.includes(`scope=${CHANNEL_ID}`))).toBe(true),
    );
  });

  it('names an inactive channel from the same route, for the editor’s title and an orphan', async () => {
    getSpy.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/v1/admin/i18n/translations?')) {
        return {
          data: {
            items: [
              messageRow({
                perLanguage: {
                  en: { effective: { other: 'Send request' }, inheritedFrom: { layer: 'default', language: 'en' } },
                  pl: {
                    effective: null,
                    inheritedFrom: null,
                    override: { forms: { other: 'Stara etykieta' }, status: 'orphaned', revision: 7, salesChannelId: OTHER_CHANNEL_ID },
                  },
                },
              }),
            ],
            total: 1,
            page: 1,
            pageSize: 25,
          },
        };
      }
      return answer(url);
    });
    renderPage();
    expect(await screen.findByText('Outlet')).toBeTruthy();
    expect(listedUrls().some((url) => url.startsWith('/api/v1/admin/sales-channels'))).toBe(false);
  });

  it('names the channels in an admin language other than English or Polish (#2597)', async () => {
    const channels = [
      { id: CHANNEL_ID, code: 'b2b', name: { 'en-US': 'Wholesale', 'pl-PL': 'Hurt', 'de-DE': 'Großhandel' }, active: true },
      { id: OTHER_CHANNEL_ID, code: 'outlet', name: { 'pl-PL': 'Wyprzedaż' }, active: false },
    ];
    getSpy.mockImplementation(async (url: string) => {
      if (url === SCOPE_CHANNELS_URL) return { data: channels };
      if (url.startsWith('/api/v1/admin/i18n/translations?')) {
        return {
          data: {
            items: [
              messageRow({
                perLanguage: {
                  en: { effective: { other: 'Send request' }, inheritedFrom: { layer: 'default', language: 'en' } },
                  // A German admin's editor opens on German.
                  de: {
                    effective: null,
                    inheritedFrom: null,
                    override: { forms: { other: 'Altes Etikett' }, status: 'orphaned', revision: 7, salesChannelId: OTHER_CHANNEL_ID },
                  },
                },
              }),
            ],
            total: 1,
            page: 1,
            pageSize: 25,
          },
        };
      }
      return answer(url);
    });
    renderPage('de');

    // The orphan's channel, named in neither German nor English: its Polish name.
    expect(await screen.findByText('Wyprzedaż')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Scope' }));
    const options = await within(await screen.findByRole('listbox')).findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Großhandelb2b']);
  });
});
