// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { apiBaseUrl, onUnauthorized } from '@endora-commerce/admin-kit/lib';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * Spec 216, US2 (T086; FR-015, FR-018, FR-040, FR-045; coordinator ruling 2026-12-23, option A;
 * `contracts/products-csv-seo.md` §6) — the products export's choice of columns. *Catalog only* is
 * the default, preselected, and sends no `columns` (today's file); *Catalog and SEO* sends
 * `columns=all` and *SEO only* `columns=seo`. While `seo` is off there is no choice: the export is the
 * catalog file, as before. A `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` is a sentence offering the partial
 * exports as buttons. Other entities' exports are unchanged.
 *
 * Design review of PR-4a: the two fetched exports go through the kit's `getBlob`, so a 401 reaches
 * the sign-in listeners; the button stays focusable (`aria-disabled`) while the file is prepared and
 * a second press does nothing; one status region, mounted empty, announces the start and the end;
 * the file is named on the client by its columns and the local date; other failures are worded by
 * the module's `errorMessage`; the column counts take the language's plural forms.
 */

const getSpy = vi.fn();
const presence = { seo: true };

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    },
    // An operator who may export but not edit profiles: the page asks for no profile list.
    useAuth: () => ({ hasPermission: (): boolean => false }),
    useModulePresence: () => ({ isPresent: (id: string): boolean => (id === 'seo' ? presence.seo : true) }),
  };
});

const errorMessageSpy = vi.fn();
vi.mock('../components/import-profiles-api.js', async () => {
  const actual = await vi.importActual<typeof import('../components/import-profiles-api.js')>('../components/import-profiles-api.js');
  return {
    ...actual,
    errorMessage: (...args: Parameters<typeof actual.errorMessage>): string => {
      errorMessageSpy(...args);
      return actual.errorMessage(...args);
    },
  };
});

const { default: ImportExportPage } = await import('./ImportExportPage.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

function tr(key: string, values: Record<string, string | number> = {}, bundle: Record<string, string> = enBundle): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing import_export key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => String(values[name] ?? `{${name}}`));
}

/** The form of a plural group `key.<category>` the language's rules pick for `count`. */
function trPlural(key: string, count: number, values: Record<string, string | number> = {}, language: 'en' | 'pl' = 'en'): string {
  const category = new Intl.PluralRules(language).select(count);
  return tr(`${key}.${category}`, { count, ...values }, language === 'pl' ? plBundle : enBundle);
}

const ENTITIES = [
  { name: 'products', exportHeader: ['sku'], importHeader: ['sku'], canExport: true, canImport: false },
  { name: 'categories', exportHeader: ['id'], importHeader: ['id'], canExport: true, canImport: false },
];

const EXPORT = `${apiBaseUrl}/api/v1/admin/export/products.csv`;

/** The server's own sentences, which the screen passes on as they came. */
const TOO_MANY = 'too many';
const SERVER_SENTENCE = 'Boom.';
const EXPIRED = 'Session expired.';

const fetchSpy = vi.fn();
/** Every anchor the page clicked to start a download: its address and its file name. */
let clicked: Array<{ href: string; download: string }> = [];

/** The file name the server would give; the client names the fetched exports itself. */
function csvResponse(): Response {
  return new Response('\uFEFFsku,seo:title\nA,Drill\n', {
    status: 200,
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="products-2026-12-23.csv"' },
  });
}

function tooManyColumns(columns: number): Response {
  return new Response(
    JSON.stringify({ error: { code: 'IMPORT_EXPORT_TOO_MANY_COLUMNS', message: TOO_MANY, details: { columns, limit: 500 } } }),
    { status: 422, headers: { 'Content-Type': 'application/json' } },
  );
}

async function renderPage(language: 'en' | 'pl' = 'en'): Promise<HTMLElement> {
  render(
    <TranslationProvider language={language} initialBundle={{ import_export: language === 'pl' ? plBundle : enBundle }}>
      <MemoryRouter><ImportExportPage /></MemoryRouter>
    </TranslationProvider>,
  );
  await waitFor(() => expect(document.querySelector('[data-entity="products"]')).not.toBeNull());
  return document.querySelector<HTMLElement>('[data-entity="products"]')!;
}

function radio(card: HTMLElement, key: string, bundle: Record<string, string> = enBundle): HTMLInputElement {
  return within(card).getByRole('radio', { name: tr(key, {}, bundle) }) as HTMLInputElement;
}

beforeEach(() => {
  presence.seo = true;
  clicked = [];
  getSpy.mockReset();
  getSpy.mockResolvedValue({ data: { entities: ENTITIES } });
  fetchSpy.mockReset();
  fetchSpy.mockImplementation(() => Promise.resolve(csvResponse()));
  vi.stubGlobal('fetch', fetchSpy);
  URL.createObjectURL = vi.fn(() => 'blob:export');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, download: this.download });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ImportExportPage — the products export column choice', () => {
  it('offers the three choices with Catalog only preselected', async () => {
    const card = await renderPage();
    const group = within(card).getByRole('radiogroup', { name: tr('export.columns.legend') });
    expect(within(group).getAllByRole('radio').map((r) => (r as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      tr('export.columns.catalog'),
      tr('export.columns.all'),
      tr('export.columns.seo'),
    ]);
    expect(radio(card, 'export.columns.catalog').checked).toBe(true);
    expect(radio(card, 'export.columns.all').checked).toBe(false);
    expect(radio(card, 'export.columns.seo').checked).toBe(false);
  });

  it('exports Catalog only without the columns parameter, as a plain download', async () => {
    const user = userEvent.setup();
    const card = await renderPage();
    await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
    expect(clicked).toEqual([{ href: EXPORT, download: '' }]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('exports Catalog and SEO with columns=all', async () => {
    const user = userEvent.setup();
    const card = await renderPage();
    await user.click(radio(card, 'export.columns.all'));
    await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(fetchSpy).toHaveBeenCalledWith(`${EXPORT}?columns=all`, expect.objectContaining({ credentials: 'include' }));
    expect(clicked[0]?.href).toBe('blob:export');
  });

  it('exports SEO only with columns=seo', async () => {
    const user = userEvent.setup();
    const card = await renderPage();
    await user.click(radio(card, 'export.columns.seo'));
    await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(fetchSpy).toHaveBeenCalledWith(`${EXPORT}?columns=seo`, expect.objectContaining({ credentials: 'include' }));
  });

  it('moves between the choices with the arrow keys', async () => {
    const user = userEvent.setup();
    const card = await renderPage();
    radio(card, 'export.columns.catalog').focus();
    await user.keyboard('{ArrowDown}');
    expect(radio(card, 'export.columns.all').checked).toBe(true);
    expect(document.activeElement).toBe(radio(card, 'export.columns.all'));
  });

  it('offers no choice while seo is off: the export is the catalog file, as before', async () => {
    presence.seo = false;
    const card = await renderPage();
    expect(within(card).queryByRole('radiogroup')).toBeNull();
    expect(within(card).queryByRole('radio')).toBeNull();
    const link = within(card).getByRole('link', { name: tr('exportCsv') });
    expect(link.getAttribute('href')).toBe(EXPORT);
  });

  it('offers no choice on another entity', async () => {
    await renderPage();
    const categories = document.querySelector<HTMLElement>('[data-entity="categories"]')!;
    expect(within(categories).queryByRole('radiogroup')).toBeNull();
    expect(within(categories).getByRole('link', { name: tr('exportCsv') }).getAttribute('href')).toBe(
      `${apiBaseUrl}/api/v1/admin/export/categories.csv`,
    );
  });

  it('words a 422 IMPORT_EXPORT_TOO_MANY_COLUMNS and offers the two partial exports as buttons', async () => {
    fetchSpy.mockImplementationOnce(() => Promise.resolve(tooManyColumns(612)));
    const user = userEvent.setup();
    const card = await renderPage();
    await user.click(radio(card, 'export.columns.all'));
    await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toContain(trPlural('export.tooManyColumns', 612, { limit: 500 }));
    expect(alert.textContent).toContain('612 columns');
    expect(clicked).toEqual([]);

    await user.click(within(alert).getByRole('button', { name: tr('export.instead.seo') }));
    await waitFor(() => expect(fetchSpy).toHaveBeenLastCalledWith(`${EXPORT}?columns=seo`, expect.anything()));
    await waitFor(() => expect(clicked).toHaveLength(1));
    // The partial export also becomes the selected choice, so what is shown is what was sent.
    expect(radio(card, 'export.columns.seo').checked).toBe(true);
    expect(within(card).queryByRole('alert')).toBeNull();
    // The sentence and its buttons are gone: focus is on the export button, not lost to the page.
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: tr('exportCsv') }));
  });

  it('the catalog-only button of the 422 sentence downloads the catalog file', async () => {
    fetchSpy.mockImplementationOnce(() => Promise.resolve(tooManyColumns(612)));
    const user = userEvent.setup();
    const card = await renderPage();
    await user.click(radio(card, 'export.columns.all'));
    await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
    const alert = await within(card).findByRole('alert');
    await user.click(within(alert).getByRole('button', { name: tr('export.instead.catalog') }));
    expect(clicked).toEqual([{ href: EXPORT, download: '' }]);
    expect(radio(card, 'export.columns.catalog').checked).toBe(true);
  });

  it('an SEO-only export refused for its width offers the catalog-only export alone', async () => {
    fetchSpy.mockImplementationOnce(() => Promise.resolve(tooManyColumns(733)));
    const user = userEvent.setup();
    const card = await renderPage();
    await user.click(radio(card, 'export.columns.seo'));
    await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toContain(trPlural('export.tooManySeoColumns', 733, { limit: 500 }));
    expect(within(alert).getByRole('button', { name: tr('export.instead.catalog') })).not.toBeNull();
    expect(within(alert).queryByRole('button', { name: tr('export.instead.seo') })).toBeNull();
  });

  it('words any other failure through the module errorMessage, with the server sentence', async () => {
    fetchSpy.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ error: { code: 'INTERNAL', message: SERVER_SENTENCE } }), { status: 500 })),
    );
    const user = userEvent.setup();
    const card = await renderPage();
    await user.click(radio(card, 'export.columns.all'));
    await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toBe(`${tr('export.error')} ${SERVER_SENTENCE}`);
    expect(errorMessageSpy).toHaveBeenCalledWith(expect.objectContaining({ status: 500 }), expect.any(Function), 'export.error');
  });

  it('sends an expired session on Catalog and SEO to the sign-in listeners', async () => {
    fetchSpy.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: EXPIRED } }), { status: 401 })),
    );
    const listener = vi.fn();
    const stop = onUnauthorized(listener);
    try {
      const user = userEvent.setup();
      const card = await renderPage();
      await user.click(radio(card, 'export.columns.all'));
      await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
      await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
      expect(clicked).toEqual([]);
    } finally {
      stop();
    }
  });

  it('names the fetched files by their columns and the local date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Late in the evening, local time: the name carries the local date, not the UTC one.
    vi.setSystemTime(new Date(2026, 11, 23, 23, 30));
    try {
      const user = userEvent.setup();
      const card = await renderPage();
      await user.click(radio(card, 'export.columns.all'));
      await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
      await waitFor(() => expect(clicked).toHaveLength(1));
      await user.click(radio(card, 'export.columns.seo'));
      await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
      await waitFor(() => expect(clicked).toHaveLength(2));
      expect(clicked.map((c) => c.download)).toEqual(['products-catalog-seo-2026-12-23.csv', 'products-seo-2026-12-23.csv']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the button focusable and inert while the file is prepared, and announces start and end', async () => {
    let release: (r: Response) => void = () => undefined;
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    const user = userEvent.setup();
    const card = await renderPage();
    // The status region is there, empty, before anything happens, so its first text is announced.
    const status = within(card).getByTestId('products-export-status');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe('');

    await user.click(radio(card, 'export.columns.all'));
    const button = within(card).getByRole('button', { name: tr('exportCsv') });
    await user.click(button);
    const busy = within(card).getByRole('button', { name: tr('export.preparing') }) as HTMLButtonElement;
    expect(busy).toBe(button);
    expect(busy.disabled).toBe(false);
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(busy);
    expect(status.textContent).toBe(tr('export.status.started'));

    // A second press while the file is prepared does nothing.
    await user.click(busy);
    await user.keyboard('{Enter}');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    release(csvResponse());
    await waitFor(() => expect(status.textContent).toBe(tr('export.status.done')));
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(within(card).getByTestId('products-export-status')).toBe(status);
  });

  it('words the choice and the 422 sentence in Polish', async () => {
    fetchSpy.mockImplementationOnce(() => Promise.resolve(tooManyColumns(612)));
    const user = userEvent.setup();
    const card = await renderPage('pl');
    expect(within(card).getByRole('radiogroup', { name: tr('export.columns.legend', {}, plBundle) })).not.toBeNull();
    for (const key of ['export.columns.catalog', 'export.columns.all', 'export.columns.seo']) {
      expect(tr(key, {}, plBundle)).not.toBe(tr(key));
      expect(radio(card, key, plBundle)).not.toBeNull();
    }
    await user.click(radio(card, 'export.columns.all', plBundle));
    await user.click(within(card).getByRole('button', { name: tr('exportCsv', {}, plBundle) }));
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toContain(trPlural('export.tooManyColumns', 612, { limit: 500 }, 'pl'));
    expect(within(alert).getByRole('button', { name: tr('export.instead.catalog', {}, plBundle) })).not.toBeNull();
    expect(within(alert).getByRole('button', { name: tr('export.instead.seo', {}, plBundle) })).not.toBeNull();
  });

  it('takes the Polish plural forms of the column count', async () => {
    const forms: Array<[number, string, 'all' | 'seo']> = [
      [502, '502 kolumny', 'all'],
      [505, '505 kolumn', 'all'],
      [501, '501 kolumn', 'seo'],
      [522, '522 kolumny', 'seo'],
    ];
    for (const [count, words, choice] of forms) {
      fetchSpy.mockImplementationOnce(() => Promise.resolve(tooManyColumns(count)));
      const user = userEvent.setup();
      const card = await renderPage('pl');
      await user.click(radio(card, choice === 'all' ? 'export.columns.all' : 'export.columns.seo', plBundle));
      await user.click(within(card).getByRole('button', { name: tr('exportCsv', {}, plBundle) }));
      const alert = await within(card).findByRole('alert');
      expect(alert.textContent).toContain(words);
      cleanup();
    }
  });

  it('has no axe violations with the choice and the 422 sentence shown', async () => {
    fetchSpy.mockImplementationOnce(() => Promise.resolve(tooManyColumns(612)));
    const user = userEvent.setup();
    const card = await renderPage();
    await user.click(radio(card, 'export.columns.all'));
    await user.click(within(card).getByRole('button', { name: tr('exportCsv') }));
    await within(card).findByRole('alert');
    const result = await axe.run(document.body, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});

/**
 * Spec 216, US4 (T092; `contracts/admin-api.md` §1, §3; `contracts/seo-meta-sheet.md` §8) — the
 * `seo-meta` card: its import is the checked, two-step flow (`SeoMetaImport`, whose own test covers
 * the steps), never the one-step upload; its export is the one file the sheet has, with no column
 * choice — the server writes it UTF-8 with a byte order mark.
 */
describe('the SEO metadata sheet card (T092)', () => {
  // The slug is kebab-case (`check:naming` holds route segments to it): `seo-meta`.
  const SHEET = { name: 'seo-meta', exportHeader: ['entity_type', 'id', 'key', 'language'], importHeader: ['entity_type', 'language'], canExport: true, canImport: true };

  async function renderSheet(): Promise<HTMLElement> {
    getSpy.mockResolvedValue({ data: { entities: [SHEET] } });
    render(
      <TranslationProvider language="en" initialBundle={{ import_export: enBundle }}>
        <MemoryRouter><ImportExportPage /></MemoryRouter>
      </TranslationProvider>,
    );
    await waitFor(() => expect(document.querySelector('[data-entity="seo-meta"]')).not.toBeNull());
    return document.querySelector<HTMLElement>('[data-entity="seo-meta"]')!;
  }

  it('names the card and offers the checked import, not the one-step upload', async () => {
    const card = await renderSheet();
    // The card's label, `entity.seo-meta`, ships with the backend half of the sheet.
    expect(within(card).getByRole('heading')).toBeTruthy();
    expect(within(card).getByLabelText(tr('seoMeta.checkFile'))).toBeTruthy();
    expect(within(card).queryByText(tr('importCsv'))).toBeNull();
  });

  it('exports the sheet as one plain download, with no column choice', async () => {
    const card = await renderSheet();
    expect(within(card).queryByRole('radiogroup')).toBeNull();
    expect(within(card).getByRole('link', { name: tr('exportCsv') }).getAttribute('href')).toBe(`${apiBaseUrl}/api/v1/admin/export/seo-meta.csv`);
  });
});

/** Issue #3130 — a screen that sends its operator here names the card: `/import-export#<entity>`. */
describe('the card the address names', () => {
  const scrolled: string[] = [];
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = original;
  });

  async function open(address: string): Promise<void> {
    render(
      <MemoryRouter initialEntries={[address]}>
        <TranslationProvider language="en" initialBundle={{ import_export: enBundle }}>
          <ImportExportPage />
        </TranslationProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(document.querySelector('[data-entity="categories"]')).not.toBeNull());
  }

  /**
   * The card scrolls and takes focus in an effect that runs after it is in the document, so its presence
   * proves nothing about the effect. This lets every pending effect run before a test reads the result.
   */
  async function settle(): Promise<void> {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it('is scrolled to and takes focus once the cards are there', async () => {
    await open('/import-export#categories');
    await waitFor(() => expect(scrolled).toEqual(['categories']));
    expect((document.activeElement as HTMLElement).dataset['entity']).toBe('categories');
  });

  // The cases below read "nothing happened". They mean something only if the effect has had its chance by
  // then, so this one holds `settle()` to that: without waiting further, the addressed card has already acted.
  it('has scrolled and taken focus by the time the page has settled', async () => {
    await open('/import-export#categories');
    await settle();
    expect(scrolled).toEqual(['categories']);
    expect((document.activeElement as HTMLElement).dataset['entity']).toBe('categories');
  });

  it.each(['/import-export', '/import-export#gone'])('is none for %s: the page opens at its top', async (address) => {
    await open(address);
    await settle();
    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });
});
