import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import {
  adminSession,
  everyDeclaredModule,
  modulePresence,
  renderWithSession,
} from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import { CHANNEL_ID, LANGUAGES, OTHER_CHANNEL_ID, SUMMARY, messageEntry, messageRow, orphanRow, pluralEntry, pluralRow } from './fixtures';

/**
 * Spec 206 WP-4 (#2420), T041 and T045 — Settings → Translations, the list:
 * it renders the keys with their English and target-language text, the
 * search, the module, surface and "show" filters, the language picker (native
 * label and completeness) and the scope picker drive the request; the
 * non-current overrides are counted on the screen and filter the list; the
 * completeness report shows overall, per surface and per module; a reader
 * without `translations:read` is told so; axe finds nothing.
 *
 * The editor API is WP-3's and not built yet, so the module's own client is
 * mocked over the WP-1 contract shapes. The copy is the shipped `core` bundle,
 * so a key missing from it fails here rather than rendering as itself.
 */

const listSpy = vi.fn();
const entrySpy = vi.fn();
const summarySpy = vi.fn();
const languagesSpy = vi.fn();
const channelNameSpy = vi.fn();

vi.mock('../../../../packages/modules/_i18n/src/admin/api', () => ({
  listTranslations: (...a: unknown[]) => listSpy(...a),
  getTranslationEntry: (...a: unknown[]) => entrySpy(...a),
  getTranslationSummary: (...a: unknown[]) => summarySpy(...a),
  listTranslationLanguages: (...a: unknown[]) => languagesSpy(...a),
  listSalesChannelNames: (...a: unknown[]) => channelNameSpy(...a),
  listTranslationScopeChannels: async () => [],
  putTranslationOverride: vi.fn(),
  deleteTranslationOverride: vi.fn(),
  reviewTranslationOverride: vi.fn(),
  deleteTranslationOrphan: vi.fn(),
}));

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    SalesChannelPicker: (props: { value: string | null; onChange: (id: string | null) => void; ariaLabel?: string; activeOnly?: boolean }) => (
      <input
        aria-label={props.ariaLabel}
        data-active-only={String(props.activeOnly ?? false)}
        value={props.value ?? ''}
        onChange={(e): void => props.onChange(e.target.value === '' ? null : e.target.value)}
      />
    ),
  };
});

const { TranslationsPage } = await import('../../../../packages/modules/_i18n/src/admin/pages/TranslationsPage');

const EN = shippedCoreBundle('en');

function renderPage(
  permissions: readonly string[] = ['translations:read', 'translations:write'],
  path = '/settings/translations',
): ReturnType<typeof renderWithSession> {
  return renderWithSession(
    <MemoryRouter initialEntries={[path]}>
      <TranslationsPage />
    </MemoryRouter>,
    {
      session: adminSession({ permissions }),
      presence: modulePresence({ present: everyDeclaredModule() }),
      bundle: EN,
    },
  );
}

function lastQuery(): Record<string, unknown> {
  return listSpy.mock.calls.at(-1)?.[0] as Record<string, unknown>;
}

describe('Settings → Translations — the list (spec 206 WP-4)', () => {
  beforeEach(() => {
    listSpy.mockReset();
    entrySpy.mockReset();
    summarySpy.mockReset();
    languagesSpy.mockReset();
    channelNameSpy.mockReset();
    channelNameSpy.mockResolvedValue(new Map([[CHANNEL_ID, 'B2B'], [OTHER_CHANNEL_ID, 'B2C']]));
    listSpy.mockResolvedValue({ items: [messageRow(), pluralRow()], total: 2, page: 1, pageSize: 25 });
    summarySpy.mockResolvedValue(SUMMARY);
    languagesSpy.mockResolvedValue(LANGUAGES);
    entrySpy.mockResolvedValue(messageEntry());
  });

  it('lists keys with their English and target-language text, module and source (FR-020)', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('actions.submit.label')).toBeTruthy());
    expect(screen.getByRole('heading', { name: 'Translations' })).toBeTruthy();
    expect(screen.getByText('Send request')).toBeTruthy();
    expect(screen.getAllByText('Poproś o wycenę').length).toBeGreaterThan(0);
    // The plural group shows its `other` form and says it is plural; its source is an overlay.
    expect(screen.getByText('{count} items')).toBeTruthy();
    expect(screen.getAllByText('Plural').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Overlay').length).toBeGreaterThan(0);
    // Where each text comes from.
    expect(screen.getAllByText('Changed here').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Overlay text').length).toBeGreaterThan(0);
    // The first request: the admin's language is English, so Polish is the language edited.
    expect(lastQuery()).toMatchObject({ surface: 'platform', scope: 'instance', languages: ['en', 'pl'] });
  });

  it('names the overlay module that wrote a text, and keeps the old wording when the id is absent', async () => {
    const row = pluralRow();
    row.overlayModuleIds = ['example_overlay', 'ovl_b'];
    row.perLanguage = {
      ...row.perLanguage,
      pl: {
        ...row.perLanguage.pl!,
        inheritedFrom: { layer: 'overlay', language: 'pl', moduleId: 'example_overlay' },
      },
    };
    listSpy.mockResolvedValue({ items: [row], total: 1, page: 1, pageSize: 25 });
    const entry = pluralEntry();
    entry.source = 'overlay';
    entry.overlayModuleIds = ['example_overlay', 'ovl_b'];
    entry.perLanguage = {
      ...entry.perLanguage,
      pl: {
        ...entry.perLanguage.pl!,
        inheritedFrom: { layer: 'overlay', language: 'pl', moduleId: 'example_overlay' },
        chain: [
          {
            layer: 'overlay',
            language: 'pl',
            forms: entry.perLanguage.pl!.effective!,
            moduleId: 'example_overlay',
          },
        ],
      },
    };
    entrySpy.mockResolvedValue(entry);
    renderPage();
    expect(await screen.findByText('Overlay example_overlay')).toBeTruthy();
    expect(screen.getByText('Overlay ovl_b')).toBeTruthy();
    expect(screen.getByText('Overlay text example_overlay')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit minicart.item_count' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Overlay example_overlay')).toBeTruthy();
    expect(within(dialog).getByText('Overlay ovl_b')).toBeTruthy();
    expect(within(dialog).getByText('Overlay text example_overlay')).toBeTruthy();
  });

  it('searches by key and text (FR-021)', async () => {
    renderPage();
    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search keys and texts' }), { target: { value: 'zapytanie' } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ q: 'zapytanie', page: 1 }));
  });

  it('filters by module, surface and what to show (FR-021, FR-043)', async () => {
    renderPage();
    // Modules are named, not shown by id.
    await waitFor(() => expect(screen.getByRole('option', { name: 'Quote requests' })).toBeTruthy());
    fireEvent.change(screen.getByRole('combobox', { name: 'Module' }), { target: { value: 'quote_requests' } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ namespace: 'quote_requests' }));

    fireEvent.change(screen.getByRole('combobox', { name: 'Surface' }), { target: { value: 'storefront' } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ surface: 'storefront' }));

    const show = screen.getByRole('combobox', { name: 'Show' });
    expect(within(show).getByRole('option', { name: 'Missing in Polski' })).toBeTruthy();
    fireEvent.change(show, { target: { value: 'missingIn:pl' } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ filter: 'missingIn:pl' }));
    fireEvent.change(show, { target: { value: 'overridden' } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ filter: 'overridden' }));
    fireEvent.change(show, { target: { value: 'source:overlay' } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ filter: 'source:overlay' }));
  });

  // Issue #2480 — the names come with the summary, which the screen's own read code serves.
  it('opens narrowed by a link, and as usual by one naming a language that is not offered (#4011)', async () => {
    const other = LANGUAGES.find((entry) => entry.code !== 'en')!.code;
    const { unmount } = renderPage(undefined, `/settings/translations?language=${other}&filter=missing&namespace=quote_requests`);
    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    expect(listSpy.mock.calls[0]![0]).toMatchObject({ languages: ['en', other], filter: `missingIn:${other}`, namespace: 'quote_requests' });
    unmount();
    listSpy.mockClear();
    renderPage(undefined, '/settings/translations?language=xx&filter=missing');
    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    expect(listSpy.mock.calls[0]![0]).toMatchObject({ filter: '' });
  });

  it('names the modules for a role holding translations:read alone', async () => {
    summarySpy.mockResolvedValue({ ...SUMMARY, moduleNames: { quote_requests: 'Zapytania ofertowe', carts: 'Koszyki' } });
    renderPage(['translations:read']);
    const filter = await screen.findByRole('combobox', { name: 'Module' });
    await waitFor(() => expect(within(filter).getByRole('option', { name: 'Zapytania ofertowe' })).toBeTruthy());
    expect(within(filter).getByRole('option', { name: 'Koszyki' })).toBeTruthy();
    expect(within(filter).queryByRole('option', { name: 'quote_requests' })).toBeNull();
  });

  // Issue #2519 — the storefront's catalogue is a namespace of its own, not a module, so the summary
  // names no `storefront`; the filter shows it under the storefront surface's own label.
  it('names the storefront namespace in the module filter, not by its raw id', async () => {
    const withStorefront = {
      ...SUMMARY,
      languages: SUMMARY.languages.map((entry) => ({
        ...entry,
        completeness: { ...entry.completeness, byModule: { ...entry.completeness.byModule, storefront: 0.5 } },
      })),
    };
    summarySpy.mockResolvedValue(withStorefront);
    renderPage(['translations:read']);
    const filter = await screen.findByRole('combobox', { name: 'Module' });
    await waitFor(() => expect(within(filter).getByRole('option', { name: EN.core!['translations.surface.storefront']! })).toBeTruthy());
    expect(within(filter).queryByRole('option', { name: 'storefront' })).toBeNull();
  });

  it('offers every translation language with its native label and completeness (FR-010, FR-012)', async () => {
    renderPage();
    const picker = await screen.findByRole('combobox', { name: 'Language' });
    await waitFor(() => expect(within(picker).getAllByRole('option')).toHaveLength(LANGUAGES.length));
    expect(within(picker).getByRole('option', { name: /Deutsch.*12\s?%/ })).toBeTruthy();
    expect(within(picker).getByRole('option', { name: /Polski.*98\s?%/ })).toBeTruthy();
    fireEvent.change(picker, { target: { value: 'de' } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ languages: ['en', 'de'] }));
  });

  it('switches the scope to one active sales channel and says what channel wording reaches (FR-022)', async () => {
    renderPage();
    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    const scope = screen.getByLabelText('Scope');
    expect(scope.getAttribute('data-active-only')).toBe('true');
    fireEvent.change(scope, { target: { value: CHANNEL_ID } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ scope: CHANNEL_ID }));
    expect(screen.getByText(/The admin always shows the instance wording/)).toBeTruthy();
  });

  it('counts the overrides needing attention and filters the list by them (FR-043)', async () => {
    renderPage();
    const chip = await screen.findByRole('button', { name: /Needs review.*3/ });
    expect(screen.getByRole('button', { name: /Incompatible.*1/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Orphaned.*2/ })).toBeTruthy();
    fireEvent.click(chip);
    await waitFor(() => expect(lastQuery()).toMatchObject({ filter: 'status:base_changed' }));
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });

  it('reports completeness overall, per surface and per module (FR-012)', async () => {
    renderPage();
    await waitFor(() => expect(summarySpy).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: 'Completeness' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Overall')).toBeTruthy();
    expect(within(dialog).getByText('Admin and API')).toBeTruthy();
    expect(within(dialog).getByText('Carts')).toBeTruthy();
    expect(within(dialog).getByText(/90\s?%/)).toBeTruthy();
  });

  it('opens the editor for a row', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit actions.submit.label' }));
    await waitFor(() => expect(entrySpy).toHaveBeenCalledWith({
      surface: 'platform',
      namespace: 'quote_requests',
      key: 'actions.submit.label',
      scope: 'instance',
    }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('names the channel in the editor’s title at channel scope', async () => {
    renderPage();
    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Scope'), { target: { value: CHANNEL_ID } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ scope: CHANNEL_ID }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit actions.submit.label' }));
    expect(await screen.findByRole('dialog', { name: 'Edit translation: Polski · B2B' })).toBeTruthy();
  });

  it('offers View, not Edit, to a reader without translations:write', async () => {
    renderPage(['translations:read']);
    expect(await screen.findByRole('button', { name: 'View actions.submit.label' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit actions.submit.label' })).toBeNull();
  });

  it('marks an empty cell as missing for a screen reader', async () => {
    listSpy.mockResolvedValue({
      items: [messageRow({ perLanguage: { en: { effective: { other: 'Send request' }, inheritedFrom: { layer: 'default', language: 'en' } }, pl: { effective: null, inheritedFrom: null } } })],
      total: 1,
      page: 1,
      pageSize: 25,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('actions.submit.label')).toBeTruthy());
    expect(document.querySelector('.sr-only')?.textContent).toBe('Missing');
  });

  describe('orphans of every channel, listed at the instance scope (WP-3 `override.salesChannelId`)', () => {
    it('names the channel an orphan belongs to, and says when that channel is gone', async () => {
      listSpy.mockResolvedValue({
        items: [orphanRow(OTHER_CHANNEL_ID, 'quote_requests.old.label'), orphanRow('00000000-0000-4000-8000-0000000000dd', 'quote_requests.gone.label')],
        total: 2,
        page: 1,
        pageSize: 25,
      });
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: /Orphaned.*2/ }));
      await waitFor(() => expect(lastQuery()).toMatchObject({ filter: 'status:orphaned', scope: 'instance' }));
      expect(await screen.findByText('B2C')).toBeTruthy();
      expect(screen.getByText('Deleted sales channel')).toBeTruthy();
    });

    it('opens an orphan with its stored text and Delete only, for its own channel', async () => {
      listSpy.mockResolvedValue({ items: [orphanRow(OTHER_CHANNEL_ID, 'quote_requests.old.label')], total: 1, page: 1, pageSize: 25 });
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Edit old.label' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit translation: Polski · B2C' });
      expect(within(dialog).getByText('Stara etykieta')).toBeTruthy();
      expect(within(dialog).queryByRole('textbox')).toBeNull();
      expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
      // An orphan has no entry to read: no reference and no chain.
      expect(entrySpy).not.toHaveBeenCalled();
    });
  });

  it('tells a reader without translations:read, and asks for nothing', async () => {
    renderPage(['orders:read']);
    expect(await screen.findByText('You do not have permission to view translations.')).toBeTruthy();
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('has no axe violations', async () => {
    const { container } = renderPage();
    await waitFor(() => expect(screen.getByText('actions.submit.label')).toBeTruthy());
    await expectNoAxeViolations(container);
  });
});
