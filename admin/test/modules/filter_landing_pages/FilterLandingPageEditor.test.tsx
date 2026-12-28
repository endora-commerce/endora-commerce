import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { AdminFilterLandingPage, AdminZoneProps, FilterLandingPageValidateResponse } from '@endora-commerce/contracts';
import { zoneComponent } from '@endora-commerce/admin-kit/contributions';
import { BreadcrumbTrailContext, type PageCrumbTrail } from '@endora-commerce/admin-kit/components';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import en from '../../../../packages/modules/filter_landing_pages/i18n/en.json' with { type: 'json' };
import pl from '../../../../packages/modules/filter_landing_pages/i18n/pl.json' with { type: 'json' };
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';
import { DRILLS, HOLDER, PAGE_1, RETAIL, WHOLESALE, page, version } from './fixtures';

/**
 * `specs/218-filter-landing-pages/` T031 (US5, FR-001 – FR-005, FR-041; `contracts/admin-api.md`
 * §2) — the landing page editor at `/filter-landing-pages/new` and `/filter-landing-pages/:id`:
 *
 * - the page's channel, category, code and filters, and one version per language of the channel
 *   behind the kit's language tabs;
 * - the live check, sent once per settled change and never with the Page Builder documents, whose
 *   older answers are dropped; it shows each version's address, an approximate product count and
 *   the warnings, and places each refusal under the field it concerns, naming the holding page;
 * - one save (`POST`, or `PUT` with `expectedVersion`) whose refusals are placed the same way —
 *   a Page Builder refusal by its language and content area;
 * - the two content areas as the `filter_landing_page.content.editor` zone, mounted per language
 *   and area, and the editor's own sentence when nothing fills it;
 * - the true sentences about a changed address and a deletion: a changed address is redirected by
 *   URL redirects while that module is on, a deleted page's addresses answer "not found" (PR-6);
 * - the confirmation of a save at an address where a URL redirects rule starts (T072/T073): the
 *   `428` names the rules, the operator confirms, and the same save goes again with them accepted;
 * - read-only for an operator without `:write`.
 */

const MODULE = 'filter_landing_pages';
const k = (key: string): string => `${MODULE}.${key}`;

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string; body?: unknown }>,
  stored: null as unknown,
  /** What each validate answers, in order; the last one repeats. */
  validate: [] as unknown[],
  holdValidate: [] as Array<Deferred | null>,
  refuseSave: null as null | { status: number; code: string; message?: string; details?: Record<string, unknown> },
  refuseDelete: null as null | { status: number; code: string },
  /** Reads by address prefix: held until resolved, and failing. */
  holdGet: [] as Array<[string, Deferred]>,
  failGet: [] as string[],
}));

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const fixtures = await import('./fixtures');
  const refuse = (): void => {
    const r = state.refuseSave;
    if (r) {
      state.refuseSave = null;
      throw new actual.ApiError(r.status, { error: { code: r.code, message: r.message ?? 'Refused.', details: r.details } } as never);
    }
  };
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        for (const [prefix, held] of state.holdGet) if (url.startsWith(prefix)) await held.promise;
        if (state.failGet.some((prefix) => url.startsWith(prefix))) throw new Error('no answer');
        if (url.startsWith('/api/v1/admin/filter-landing-pages/filterable-attributes')) return { data: fixtures.ATTRIBUTES };
        if (url === '/api/v1/admin/filter-landing-pages/sales-channels') return { data: fixtures.CHANNELS };
        if (url === '/api/v1/admin/filter-landing-pages/categories') return { data: fixtures.CATEGORIES };
        if (url.startsWith(`/api/v1/admin/filter-landing-pages/${fixtures.PAGE_1}`)) return { data: state.stored };
        // Any other module's read is refused, as it is for a role with these codes alone.
        if (!url.startsWith('/api/v1/admin/filter-landing-pages')) throw new Error(`not this module's read: ${url}`);
        return { data: null };
      },
      post: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'POST', url, body });
        if (url.endsWith('/validate')) {
          const index = state.calls.filter((c) => c.url.endsWith('/validate')).length - 1;
          const hold = state.holdValidate[index];
          if (hold) await hold.promise;
          const answer = state.validate[Math.min(index, state.validate.length - 1)];
          return { data: answer };
        }
        refuse();
        return { data: fixtures.page({ id: fixtures.PAGE_1, version: 1 }) };
      },
      put: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'PUT', url, body });
        refuse();
        return { data: state.stored };
      },
      patch: vi.fn(),
      delete: async (url: string) => {
        state.calls.push({ method: 'DELETE', url });
        if (state.refuseDelete) throw new actual.ApiError(state.refuseDelete.status, { error: { code: state.refuseDelete.code, message: 'No.' } } as never);
        return undefined;
      },
    },
  };
});

const { FilterLandingPageEditor } = await import('../../../../packages/modules/filter_landing_pages/src/admin/pages/FilterLandingPageEditor');

const WRITE = ['filter_landing_pages:read', 'filter_landing_pages:write', 'cms.read'];
const READ = ['filter_landing_pages:read', 'cms.read'];

/**
 * A stand-in for the CMS canvas: shows what it was seeded with and reports an edit. It renders a
 * form of its own, as the Page Builder's field panel does.
 */
function FakeCanvas(props: AdminZoneProps<'filter_landing_page.content.editor'>) {
  return (
    <form onSubmit={(event) => event.preventDefault()}>
      <textarea
        aria-label={`canvas ${props.slot} ${props.language}`}
        defaultValue={JSON.stringify(props.data)}
        onChange={(event) => props.onChange(JSON.parse(event.target.value) as unknown)}
      />
    </form>
  );
}
const CANVAS = [{ moduleId: 'cms', contributions: { zones: [zoneComponent('filter_landing_page.content.editor', async () => ({ default: FakeCanvas }))] } }];

function ListProbe() {
  const location = useLocation();
  return <output data-testid="list">{JSON.stringify({ path: `${location.pathname}${location.search}`, state: location.state })}</output>;
}

let trail: PageCrumbTrail | null = null;
const setTrail = (update: (now: PageCrumbTrail | null) => PageCrumbTrail | null): void => {
  trail = update(trail);
};

function render(
  path: string,
  options: { permissions?: readonly string[]; contributions?: typeof CANVAS | []; bundle?: Bundle; language?: 'en' | 'pl' } = {},
) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <BreadcrumbTrailContext.Provider value={setTrail}>
          <Routes>
            <Route path="/filter-landing-pages" element={<ListProbe />} />
            <Route path="/filter-landing-pages/new" element={<FilterLandingPageEditor checkDelayMs={0} />} />
            <Route path="/filter-landing-pages/:id" element={<FilterLandingPageEditor checkDelayMs={0} />} />
          </Routes>
        </BreadcrumbTrailContext.Provider>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: options.permissions ?? WRITE }),
        presence: modulePresence({ present: ['cms', 'filter_landing_pages'] }),
        contributions: options.contributions ?? CANVAS,
      },
    ),
    options.bundle ?? {},
    { language: options.language ?? 'en' },
  );
}

type CheckData = FilterLandingPageValidateResponse['data'];

function check(overrides: Partial<CheckData> = {}): CheckData {
  return {
    paths: [
      { languageCode: 'pl-PL', path: '/c/wiertarki/bosch' },
      { languageCode: 'en-US', path: '/en/c/drills/bosch' },
    ],
    refusals: [],
    warnings: [],
    matchingProducts: [
      { languageCode: 'pl-PL', count: 12, categoryCount: 40, approximate: true },
      { languageCode: 'en-US', count: 11, categoryCount: 38, approximate: true },
    ],
    ...overrides,
  };
}

const validateCalls = () => state.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/validate'));
const field = (key: string): HTMLElement => screen.getByLabelText(k(key), { exact: false });
/** What a control is described by — where `FormField` puts its hint and its error. */
const descriptionOf = (element: HTMLElement): string =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

/** The tabs of the language strip — the content areas have a strip of their own. */
const languageTabs = (): HTMLElement[] => within(screen.getByRole('tablist', { name: /contentLanguageTabs/ })).getAllByRole('tab');
/** The language version's panel, named by its tab. */
const languagePanel = (language: string): HTMLElement => screen.getByRole('tabpanel', { name: language });

/**
 * Enter in a single-line field, answered as a browser answers it (HTML § implicit submission): the
 * default button of the field's form owner is clicked. user-event looks for that button only among
 * the form's descendants, which misses a Save associated through `form=`; this follows the owner.
 */
function pressEnter(element: HTMLElement): void {
  const notPrevented = fireEvent.keyDown(element, { key: 'Enter', code: 'Enter' });
  if (!notPrevented || !(element instanceof HTMLInputElement) || element.form === null) return;
  const submit = [...element.form.elements].find(
    (control): control is HTMLButtonElement => control instanceof HTMLButtonElement && control.type === 'submit',
  );
  if (submit !== undefined && !submit.disabled) fireEvent.click(submit);
}

async function openStored(stored: AdminFilterLandingPage = page(), options: Parameters<typeof render>[1] = {}) {
  state.stored = stored;
  render(`/filter-landing-pages/${stored.id}`, options);
  await screen.findByDisplayValue(stored.code);
}

async function pick(combobox: HTMLElement, option: string) {
  await userEvent.setup().click(combobox);
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${option}`) }));
}

describe('FilterLandingPageEditor (218 T031)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.stored = page();
    state.validate = [check()];
    state.holdValidate = [];
    state.refuseSave = null;
    state.refuseDelete = null;
    state.holdGet = [];
    state.failGet = [];
    trail = null;
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('creates a page: channel, category, an attribute and its values, a version per channel language — one POST without anything it did not fill', async () => {
    render('/filter-landing-pages/new');
    fireEvent.change(await screen.findByLabelText(k('form.field.channel'), { exact: false }), { target: { value: RETAIL } });
    await screen.findByRole('option', { name: 'Retail shop' });
    fireEvent.change(field('form.field.channel'), { target: { value: RETAIL } });
    // Channel and category are fixed once the page exists: the new form says so before it is too late.
    expect(descriptionOf(field('form.field.channel'))).toContain(k('form.hint.fixed'));
    expect(descriptionOf(screen.getByRole('combobox', { name: k('form.field.category') }))).toContain(k('form.hint.fixed'));
    // The code is proposed from the heading, and the hint says so.
    expect(descriptionOf(field('form.field.code'))).toContain(k('form.hint.codeProposed'));
    await pick(screen.getByRole('combobox', { name: k('form.field.category') }), 'Drills');
    fireEvent.click(screen.getByRole('button', { name: k('filters.add') }));
    fireEvent.change(screen.getByLabelText(k('filters.attribute'), { exact: false }), { target: { value: 'brand' } });
    await pick(screen.getByRole('combobox', { name: k('filters.values') }), 'Bosch');

    // The channel's default language opens with a version; the other offers to add one.
    await screen.findAllByRole('tab');
    expect(languageTabs().map((tab) => tab.textContent)).toEqual(['pl-PL', 'en-US']);
    fireEvent.change(field('form.field.heading'), { target: { value: 'Wiertarki Bosch' } });
    // The address and the code follow the heading of a new page.
    expect((field('form.field.slug') as HTMLInputElement).value).toBe('wiertarki-bosch');
    expect((field('form.field.code') as HTMLInputElement).value).toBe('wiertarki-bosch');
    fireEvent.change(field('form.field.title'), { target: { value: 'Wiertarki Bosch – sklep' } });

    fireEvent.click(screen.getByRole('tab', { name: 'en-US' }));
    expect(screen.getByText(k('version.none'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: k('version.add') }));
    fireEvent.change(field('form.field.heading'), { target: { value: 'Bosch drills' } });
    fireEvent.change(field('form.field.title'), { target: { value: 'Bosch drills' } });

    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(state.calls.some((c) => c.method === 'POST' && c.url === '/api/v1/admin/filter-landing-pages')).toBe(true));
    const sent = state.calls.find((c) => c.method === 'POST' && c.url === '/api/v1/admin/filter-landing-pages')!.body;
    expect(sent).toEqual({
      salesChannelId: RETAIL,
      categoryId: DRILLS,
      code: 'wiertarki-bosch',
      filters: [{ attributeKey: 'brand', values: ['bosch'] }],
      isActive: true,
      position: 0,
      acceptedRedirectWarnings: [],
      languages: [
        { languageCode: 'pl-PL', slug: 'wiertarki-bosch', title: 'Wiertarki Bosch – sklep', metaDescription: null, heading: 'Wiertarki Bosch', introContent: null, footerContent: null },
        { languageCode: 'en-US', slug: 'bosch-drills', title: 'Bosch drills', metaDescription: null, heading: 'Bosch drills', introContent: null, footerContent: null },
      ],
    });
    await waitFor(() => expect(screen.getByTestId('list').textContent).toContain('"kind":"saved"'));
  });

  it('refuses to send a page with an empty required field, saying so under the field', async () => {
    await openStored();
    fireEvent.change(field('form.field.title'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(descriptionOf(field('form.field.title'))).toContain(k('form.required')));
    expect(state.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('checks once per settled change, without the Page Builder documents, and drops an older answer', async () => {
    state.stored = page({ languages: [version({ introContent: { root: { props: {} }, content: [] } }), version({ languageCode: 'en-US', slug: 'bosch', path: '/en/c/drills/bosch' })] });
    state.validate = [check(), check({ paths: [{ languageCode: 'pl-PL', path: '/c/wiertarki/stale' }] }), check({ paths: [{ languageCode: 'pl-PL', path: '/c/wiertarki/bosch-pro' }] })];
    const second = deferred();
    state.holdValidate = [null, second];
    await openStored(state.stored as AdminFilterLandingPage);
    await waitFor(() => expect(validateCalls()).toHaveLength(1));
    // One request for the page, with every version and no document.
    const first = validateCalls()[0]!.body as { id: string; languages: Array<Record<string, unknown>> };
    expect(first.id).toBe(PAGE_1);
    expect(first.languages.map((l) => l.languageCode)).toEqual(['pl-PL', 'en-US']);
    expect(first.languages.every((l) => l['introContent'] === null && l['footerContent'] === null)).toBe(true);

    // A canvas edit is not a change the check judges.
    fireEvent.change(await screen.findByLabelText('canvas intro pl-PL'), { target: { value: '{"root":{"props":{"x":1}},"content":[]}' } });
    await new Promise((done) => setTimeout(done, 20));
    expect(validateCalls()).toHaveLength(1);

    // The second answer is held; the third request overtakes it.
    fireEvent.change(field('form.field.slug'), { target: { value: 'bosch-x' } });
    await waitFor(() => expect(validateCalls()).toHaveLength(2));
    fireEvent.change(field('form.field.slug'), { target: { value: 'bosch-pro' } });
    await waitFor(() => expect(validateCalls()).toHaveLength(3));
    expect(await screen.findByText('/c/wiertarki/bosch-pro')).toBeInTheDocument();
    await act(async () => {
      second.resolve();
      await second.promise;
    });
    expect(screen.queryByText('/c/wiertarki/stale')).toBeNull();
    expect(screen.getByText('/c/wiertarki/bosch-pro')).toBeInTheDocument();
  });

  it.each([
    ['pl-PL', [version({ languageCode: 'en-US', path: '/en/c/drills/bosch' }), version()]],
    ['en-US', [version({ languageCode: 'en-US', path: '/en/c/drills/bosch' })]],
  ])('opens on %s, the first language in the channel\'s order that the page has', async (language, languages) => {
    await openStored(page({ languages }));
    await waitFor(() => expect(screen.getByRole('tab', { name: language }).getAttribute('aria-selected')).toBe('true'));
  });

  it('shows each version its address and an approximate product count with the warnings', async () => {
    state.validate = [
      check({
        warnings: [
          { code: 'LANDING_NO_MATCHING_PRODUCTS', languageCode: 'en-US' },
          { code: 'LANDING_DUPLICATES_CATEGORY', languageCode: 'pl-PL' },
        ],
      }),
    ];
    await openStored();
    const panel = await screen.findByRole('tabpanel', { name: 'pl-PL' });
    await waitFor(() => expect(within(panel).getByText(k('check.products'))).toBeInTheDocument());
    expect(within(panel).getByText(k('check.productsApproximate'))).toBeInTheDocument();
    expect(within(panel).getByText('/c/wiertarki/bosch')).toBeInTheDocument();
    const duplicates = within(panel).getByText(k('warning.LANDING_DUPLICATES_CATEGORY'));
    // A warning is not told apart by its colour alone: it carries the warning icon.
    expect(duplicates.closest('li')?.querySelector('svg')).not.toBeNull();
    expect(within(panel).queryByText(k('warning.LANDING_NO_MATCHING_PRODUCTS'))).toBeNull();
    // The other language's warning is named in this panel, below the fields, before its tab is opened.
    expect(within(panel).getByText(k('check.languagesWithWarnings'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'en-US' }));
    expect(within(languagePanel('en-US')).getByText(k('warning.LANDING_NO_MATCHING_PRODUCTS'))).toBeInTheDocument();
  });

  it('places each refusal of the check under its field, naming the holding page', async () => {
    state.validate = [
      check({
        refusals: [
          { code: 'FILTER_LANDING_PAGE_SLUG_TAKEN', field: 'languages.1.slug', details: { holderId: HOLDER, holderCode: 'drills-bosch-2', languageCode: 'en-US' } },
          { code: 'FILTER_LANDING_PAGE_DUPLICATE_FILTERS', field: 'filters', details: { holderId: HOLDER, holderCode: 'drills-bosch-2' } },
          { code: 'FILTER_LANDING_PAGE_FILTER_INVALID', field: 'filters.0.values.0', details: { attributeKey: 'brand', value: 'bosch', reason: 'value_missing' } },
        ],
      }),
    ];
    // A bundle that interpolates, so the holder's code shows.
    const bundle = {
      [MODULE]: {
        'errors.FILTER_LANDING_PAGE_SLUG_TAKEN': 'slug held by {holderCode}',
        'errors.FILTER_LANDING_PAGE_DUPLICATE_FILTERS': 'filters held by {holderCode}',
        'refusal.filter.value_missing': '{attribute}={value} missing',
      },
    };
    await openStored(page(), { bundle });
    await waitFor(() => expect(screen.getByText('filters held by drills-bosch-2')).toBeInTheDocument());
    // The filter refusal names the attribute and the value as the field above shows them.
    expect(screen.getByText('Brand=Bosch missing')).toBeInTheDocument();
    const values = screen.getByRole('combobox', { name: k('filters.values') });
    expect(values.getAttribute('aria-invalid')).toBe('true');
    expect(descriptionOf(values)).toContain('Brand=Bosch missing');
    // The en-US version is the second one sent: its refusal waits in its tab.
    expect(screen.queryByText('slug held by drills-bosch-2')).toBeNull();
    expect(screen.getByText(k('check.languagesWithRefusals'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'en-US' }));
    expect(descriptionOf(field('form.field.slug'))).toContain('slug held by drills-bosch-2');
  });

  it('places a save refusal by its field, and a Page Builder refusal by its language and content area', async () => {
    await openStored();
    state.refuseSave = { status: 422, code: 'PAGE_BUILDER_BLOCK_CSS_INVALID', details: { field: 'languages.1.footerContent', blockType: 'Hero', reason: 'unknown_property', construct: 'colr' } };
    fireEvent.change(field('form.field.title'), { target: { value: 'Wiertarki Bosch!' } });
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    // The editor opens the language the refusal concerns, and says it at that area.
    await waitFor(() => expect(screen.getByRole('tab', { name: 'en-US' }).getAttribute('aria-selected')).toBe('true'));
    // …and the content area it concerns, one canvas being on screen at a time.
    expect(screen.getByRole('tab', { name: k('content.footer') }).getAttribute('aria-selected')).toBe('true');
    const footer = screen.getByRole('tabpanel', { name: k('content.footer') });
    expect(within(footer).getByText(k('refusal.blockCss'))).toBeInTheDocument();

    state.refuseSave = { status: 404, code: 'ASSET_NOT_FOUND', details: { field: 'languages.0.introContent' } };
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'pl-PL' }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.getByRole('tab', { name: k('content.intro') }).getAttribute('aria-selected')).toBe('true');
    expect(within(screen.getByRole('tabpanel', { name: k('content.intro') })).getByText(k('refusal.assetNotFound'))).toBeInTheDocument();
  });

  it('updates with the version it read, and offers a reload after a conflict', async () => {
    await openStored();
    fireEvent.change(field('form.field.title'), { target: { value: 'Wiertarki Bosch 2' } });
    state.refuseSave = { status: 409, code: 'FILTER_LANDING_PAGE_VERSION_CONFLICT' };
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    const reload = await screen.findByRole('button', { name: k('form.reload') });
    const put = state.calls.find((c) => c.method === 'PUT')!;
    expect(put.url).toBe(`/api/v1/admin/filter-landing-pages/${PAGE_1}`);
    expect(put.body).toMatchObject({ expectedVersion: 3, code: 'drills-bosch' });
    expect(put.body).not.toHaveProperty('salesChannelId');
    expect(put.body).not.toHaveProperty('categoryId');

    state.stored = page({ version: 4, languages: [version({ title: 'Changed elsewhere' })] });
    // The unsaved title would be lost, so the editor asks; declined, nothing is read again.
    fireEvent.click(reload);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(k('form.reload.message'))).toBeInTheDocument();
    await userEvent.setup().click(within(dialog).getByRole('button', { name: /common\.action\.cancel/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(field('form.field.title')).toHaveValue('Wiertarki Bosch 2');
    fireEvent.click(screen.getByRole('button', { name: k('form.reload') }));
    await userEvent.setup().click(within(await screen.findByRole('dialog')).getByRole('button', { name: k('form.reload.action') }));
    expect(await screen.findByDisplayValue('Changed elsewhere')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    expect(state.calls.filter((c) => c.method === 'PUT')[1]!.body).toMatchObject({ expectedVersion: 4 });
  });

  it('says what becomes of the old address once the URL key changes', async () => {
    await openStored();
    expect(screen.queryByText(k('version.slugChanged'))).toBeNull();
    fireEvent.change(field('form.field.slug'), { target: { value: 'bosch-pro' } });
    expect(await screen.findByText(k('version.slugChanged'))).toBeInTheDocument();
  });

  const SHADOW_RULE = '77777777-7777-4777-8777-777777777777';
  const shadowRefusal = (applies: 'always' | 'if_not_found') => ({
    status: 428,
    code: 'FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED',
    details: { shadows: [{ languageCode: 'pl-PL', path: '/c/wiertarki/bosch-pro', ruleId: SHADOW_RULE, applies }] },
  });

  it('asks before saving at an address where a redirect rule starts, then saves again with the rule accepted (T073)', async () => {
    await openStored();
    fireEvent.change(field('form.field.slug'), { target: { value: 'bosch-pro' } });
    state.refuseSave = shadowRefusal('always');
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(k('form.redirectShadows.title'))).toBeInTheDocument();
    expect(within(dialog).getByText(k('form.redirectShadows.body'))).toBeInTheDocument();
    expect(within(dialog).getByText(k('form.redirectShadows.always'))).toBeInTheDocument();
    expect(within(dialog).getByText(k('form.redirectShadows.alwaysException'))).toBeInTheDocument();
    const puts = () => state.calls.filter((c) => c.method === 'PUT');
    expect(puts()).toHaveLength(1);
    expect(puts()[0]!.body).toMatchObject({ acceptedRedirectWarnings: [] });
    await userEvent.setup().click(within(dialog).getByRole('button', { name: k('form.redirectShadows.confirm') }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]!.body).toMatchObject({ acceptedRedirectWarnings: [SHADOW_RULE], expectedVersion: 3 });
    await waitFor(() => expect(screen.getByTestId('list').textContent).toContain('"kind":"saved"'));
  });

  it('saves nothing when the operator does not confirm the redirect rules, and says so', async () => {
    await openStored();
    fireEvent.change(field('form.field.slug'), { target: { value: 'bosch-pro' } });
    state.refuseSave = shadowRefusal('if_not_found');
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(k('form.redirectShadows.if_not_found'))).toBeInTheDocument();
    expect(within(dialog).queryByText(k('form.redirectShadows.alwaysException'))).toBeNull();
    await userEvent.setup().click(within(dialog).getByRole('button', { name: k('form.redirectShadows.cancel') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    expect(await screen.findByText(k('form.redirectShadows.cancelled'))).toBeInTheDocument();
    expect(field('form.field.slug')).toHaveValue('bosch-pro');
  });

  it('confirms a deletion saying its addresses will answer "not found" with no redirect made, then goes back to the list', async () => {
    await openStored();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /common\.action\.more/ }));
    await user.click(await screen.findByRole('menuitem', { name: k('form.delete.action') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(k('form.delete.confirm'))).toBeInTheDocument();
    expect(within(dialog).getByText(k('form.delete.addresses'))).toBeInTheDocument();
    expect(within(dialog).getByText('/c/wiertarki/bosch')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: k('form.delete.action') }));
    await waitFor(() => expect(screen.getByTestId('list').textContent).toContain('"kind":"deleted"'));
    expect(state.calls.some((c) => c.method === 'DELETE' && c.url.endsWith(PAGE_1))).toBe(true);
  });

  it('asks before leaving with unsaved changes', async () => {
    await openStored();
    fireEvent.change(field('form.field.title'), { target: { value: 'Something else' } });
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('link', { name: /common\.action\.cancel/ }));
    expect(ask).toHaveBeenCalled();
    expect(screen.queryByTestId('list')).toBeNull();
  });

  it('mounts the content zone per language and area, seeded with the stored document, and saves an edit with the page', async () => {
    const intro = { root: { props: {} }, content: [{ type: 'Text', props: { id: 'a' } }] };
    await openStored(page({ languages: [version({ introContent: intro }), version({ languageCode: 'en-US', path: '/en/c/drills/bosch' })] }));
    const canvas = await screen.findByLabelText('canvas intro pl-PL');
    expect((canvas as HTMLTextAreaElement).value).toBe(JSON.stringify(intro));
    // One canvas at a time: the other area waits behind its tab.
    expect(screen.queryByLabelText('canvas footer pl-PL')).toBeNull();
    // The canvas's own forms are not nested in one of the editor's: HTML forbids it.
    expect(document.querySelectorAll('form form')).toHaveLength(0);
    fireEvent.click(screen.getByRole('tab', { name: 'en-US' }));
    expect(await screen.findByLabelText('canvas intro en-US')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: k('content.footer') }));
    fireEvent.change(await screen.findByLabelText('canvas footer en-US'), { target: { value: '{"root":{"props":{}},"content":[]}' } });
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(state.calls.some((c) => c.method === 'PUT')).toBe(true));
    const languages = (state.calls.find((c) => c.method === 'PUT')!.body as { languages: Array<Record<string, unknown>> }).languages;
    expect(languages[0]!['introContent']).toEqual(intro);
    expect(languages[1]!['footerContent']).toEqual({ root: { props: {} }, content: [] });
  });

  it('says so when nothing fills the content areas, and still saves the rest', async () => {
    await openStored(page(), { contributions: [] });
    expect(await screen.findByText(k('content.noEditor'))).toBeInTheDocument();
    expect(screen.queryByLabelText('canvas intro pl-PL')).toBeNull();
    fireEvent.change(field('form.field.title'), { target: { value: 'Wiertarki Bosch 3' } });
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(state.calls.some((c) => c.method === 'PUT')).toBe(true));
  });

  it('is read-only for an operator without the write permission, its code the last crumb', async () => {
    await openStored(page(), { permissions: READ });
    await waitFor(() => expect(trail?.crumbs.at(-1)?.label).toBe('drills-bosch'));
    expect(screen.getByText(k('form.readOnly'))).toBeInTheDocument();
    // Read-only, not disabled: the values stay legible and can be selected and copied.
    for (const key of ['form.field.title', 'form.field.code', 'form.field.heading', 'form.field.slug', 'form.field.metaDescription']) {
      expect(field(key)).toHaveAttribute('readonly');
      expect(field(key)).not.toBeDisabled();
    }
    // No canvas whose edits could not be saved: one sentence says who may edit the content.
    expect(screen.getByText(k('content.readOnly'))).toBeInTheDocument();
    expect(screen.queryByLabelText('canvas intro pl-PL')).toBeNull();
    expect(screen.queryByLabelText('canvas footer pl-PL')).toBeNull();
    expect(document.querySelector('form')).toBeNull();
    expect(screen.queryByRole('button', { name: k('form.save') })).toBeNull();
    expect(screen.queryByRole('button', { name: k('filters.add') })).toBeNull();
    expect(screen.queryByRole('button', { name: /common\.action\.more/ })).toBeNull();
  });

  it("waits for the channel's languages, so the tabs never move into another order (issue #3214)", async () => {
    // The stored versions arrive by language code; the channel offers Polish first.
    const held = deferred();
    state.holdGet = [['/api/v1/admin/filter-landing-pages/sales-channels', held]];
    const stored = page();
    await openStored({ ...stored, languages: [...stored.languages].sort((a, b) => a.languageCode.localeCompare(b.languageCode)) });
    expect(screen.queryByRole('tab', { name: 'en-US' })).toBeNull();
    expect(screen.getByText(k('version.loading'))).toBeInTheDocument();
    held.resolve();
    await screen.findByRole('tab', { name: 'pl-PL' });
    expect(languageTabs().map((tab) => tab.textContent)).toEqual(['pl-PL', 'en-US']);
    expect(screen.getByRole('tab', { name: 'pl-PL' }).getAttribute('aria-selected')).toBe('true');
  });

  it('links the category to its error, and a refused save focuses it (T038 B1)', async () => {
    render('/filter-landing-pages/new');
    fireEvent.change(await screen.findByLabelText(k('form.field.channel'), { exact: false }), { target: { value: RETAIL } });
    await screen.findByRole('option', { name: 'Retail shop' });
    fireEvent.change(field('form.field.channel'), { target: { value: RETAIL } });
    await screen.findAllByRole('tab');
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    const category = screen.getByRole('combobox', { name: k('form.field.category') });
    await waitFor(() => expect(category.getAttribute('aria-invalid')).toBe('true'));
    expect(descriptionOf(category)).toContain(k('form.required'));
    expect(category.getAttribute('aria-required')).toBe('true');
    // The category is the first input that says why, so focus lands on it.
    await waitFor(() => expect(document.activeElement).toBe(category));
    expect(state.calls.some((c) => c.method === 'POST' && c.url === '/api/v1/admin/filter-landing-pages')).toBe(false);
  });

  it('saves once on Enter in a single-line field, through a form that holds no canvas (T038)', async () => {
    await openStored();
    await screen.findByLabelText('canvas intro pl-PL');
    const title = field('form.field.title') as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'Wiertarki Bosch – nowe' } });
    pressEnter(title);
    await waitFor(() => expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    // The fields are associated with a form of their own that contains neither a field nor a canvas.
    const form = title.form!;
    expect(form).not.toBeNull();
    expect(form.contains(title)).toBe(false);
    expect(form.contains(screen.getByLabelText('canvas intro pl-PL'))).toBe(false);
    expect(document.querySelectorAll('form form')).toHaveLength(0);
    for (const key of ['form.field.code', 'form.field.position', 'form.field.heading', 'form.field.slug']) {
      expect((field(key) as HTMLInputElement).form).toBe(form);
    }
    await waitFor(() => expect(screen.getByTestId('list').textContent).toContain('"kind":"saved"'));
    expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('does not save on Enter in the meta description, the category picker or the filter values', async () => {
    await openStored();
    pressEnter(field('form.field.metaDescription'));
    for (const combobox of [screen.getByRole('combobox', { name: k('filters.values') })]) {
      expect((combobox as HTMLInputElement).form).toBeNull();
      pressEnter(combobox);
    }
    cleanup();
    render('/filter-landing-pages/new');
    const pickers = await screen.findAllByRole('combobox', { name: k('form.field.category') });
    for (const picker of pickers) {
      expect((picker as HTMLInputElement).form).toBeNull();
      pressEnter(picker);
    }
    await new Promise((done) => setTimeout(done, 20));
    expect(state.calls.some((c) => c.method === 'PUT' || (c.method === 'POST' && !c.url.endsWith('/validate')))).toBe(false);
  });

  it('says what the check found in its status line, and announces check results politely (T038 S1)', async () => {
    await openStored();
    const clean = await screen.findByText(k('check.done.clean'));
    expect(clean.closest('[role="status"]')).not.toBeNull();
    cleanup();

    state.validate = [
      check({
        refusals: [{ code: 'FILTER_LANDING_PAGE_LIMIT_REACHED', field: '', details: { limit: 500 } }],
        warnings: [{ code: 'LANDING_DUPLICATES_CATEGORY', languageCode: 'pl-PL' }],
      }),
    ];
    await openStored();
    const issues = await screen.findByText(k('check.done.issues'));
    expect(issues.closest('[role="status"]')).not.toBeNull();
    // A refusal of the page as a whole, found while typing, does not interrupt.
    const limit = screen.getByText(k('errors.FILTER_LANDING_PAGE_LIMIT_REACHED'));
    expect(limit.closest('[role="status"]')).not.toBeNull();
    // The only assertive region is the save bar's, mounted empty for a save refusal.
    expect(screen.queryAllByRole('alert').filter((alert) => alert.textContent !== '')).toEqual([]);
  });

  it('names what a save would still refuse instead of saying "no problems" (#3132)', async () => {
    // One text per language of the page: the empty field is in the version whose tab is not open.
    await openStored(page({ languages: [version(), version({ languageCode: 'en-US', title: '' })] }), {
      bundle: { [MODULE]: en as Record<string, string>, core: {} },
      language: 'en',
    });
    const outcome = await screen.findByText(en['check.done.addressesClean']);
    const line = outcome.closest('[role="status"]')!;
    expect(line.textContent).toContain('Before you save, complete: English (United States) – Page title.');
    expect(line.textContent).not.toContain(en['check.done.clean']);

    // Emptied in the open version, it is named at once; filled in again, the line says "no problems" only when nothing is left.
    const title = () => screen.getByRole('textbox', { name: /^Page title/ });
    fireEvent.change(title(), { target: { value: ' ' } });
    await waitFor(() => expect(line.textContent?.match(/Page title/g)).toHaveLength(2));
    fireEvent.change(title(), { target: { value: 'Wiertarki' } });
    await waitFor(() => expect(line.textContent?.match(/Page title/g)).toHaveLength(1));
    expect(screen.queryByText(en['check.done.clean'])).toBeNull();
  });

  it('keeps the last answer on screen, marked busy, while the next check runs (T038 S2)', async () => {
    state.validate = [check(), check({ paths: [{ languageCode: 'pl-PL', path: '/c/wiertarki/bosch-x' }] })];
    const second = deferred();
    state.holdValidate = [null, second];
    await openStored();
    const address = await screen.findByText('/c/wiertarki/bosch');
    fireEvent.change(field('form.field.slug'), { target: { value: 'bosch-x' } });
    await waitFor(() => expect(validateCalls()).toHaveLength(2));
    // The previous address and count stay, inside a region marked busy: never shown as the new answer.
    expect(screen.getByText('/c/wiertarki/bosch')).toBe(address);
    expect(address.closest('[aria-busy="true"]')).not.toBeNull();
    expect(within(languagePanel('pl-PL')).getByText(k('check.products')).closest('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText(k('version.addressPending'))).toBeNull();
    await act(async () => {
      second.resolve();
      await second.promise;
    });
    const next = await screen.findByText('/c/wiertarki/bosch-x');
    expect(next.closest('[aria-busy="true"]')).toBeNull();
  });

  it('drops the last answer when the draft no longer says enough to be checked', async () => {
    await openStored();
    await screen.findByText(k('check.products'));
    fireEvent.change(field('form.field.code'), { target: { value: '' } });
    // Nothing will answer for this draft, so the last answer is not kept as if one would.
    await waitFor(() => expect(screen.queryByText(k('check.products'))).toBeNull());
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(screen.getByText(k('check.idle'))).toBeInTheDocument();
  });

  it('asks before a channel change drops versions, and keeps those the new channel offers (T038 S6)', async () => {
    render('/filter-landing-pages/new');
    fireEvent.change(await screen.findByLabelText(k('form.field.channel'), { exact: false }), { target: { value: RETAIL } });
    await screen.findByRole('option', { name: 'Retail shop' });
    fireEvent.change(field('form.field.channel'), { target: { value: RETAIL } });
    // The tab comes with the channel's languages, the default language's version just after it.
    fireEvent.change(await screen.findByLabelText(k('form.field.heading'), { exact: false }), { target: { value: 'Wiertarki Bosch' } });
    fireEvent.click(screen.getByRole('tab', { name: 'en-US' }));
    fireEvent.click(screen.getByRole('button', { name: k('version.add') }));
    fireEvent.change(field('form.field.heading'), { target: { value: 'Bosch drills' } });

    // Wholesale offers English only: the Polish version would be lost, so the editor asks.
    fireEvent.change(field('form.field.channel'), { target: { value: WHOLESALE } });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(k('form.channelChange.message'))).toBeInTheDocument();
    await userEvent.setup().click(within(dialog).getByRole('button', { name: /common\.action\.cancel/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((field('form.field.channel') as HTMLSelectElement).value).toBe(RETAIL);
    expect(languageTabs().map((tab) => tab.textContent)).toContain('pl-PL');

    fireEvent.change(field('form.field.channel'), { target: { value: WHOLESALE } });
    const again = await screen.findByRole('dialog');
    await userEvent.setup().click(within(again).getByRole('button', { name: k('form.channelChange.action') }));
    await waitFor(() => expect((field('form.field.channel') as HTMLSelectElement).value).toBe(WHOLESALE));
    await waitFor(() => expect(languageTabs().map((tab) => tab.textContent)).toEqual(['en-US']));
    // The English version, which Wholesale offers, kept what was typed in it.
    expect((field('form.field.heading') as HTMLInputElement).value).toBe('Bosch drills');
  });

  it('changes the channel of a new page without asking while nothing would be lost', async () => {
    render('/filter-landing-pages/new');
    fireEvent.change(await screen.findByLabelText(k('form.field.channel'), { exact: false }), { target: { value: RETAIL } });
    await screen.findByRole('option', { name: 'Retail shop' });
    fireEvent.change(field('form.field.channel'), { target: { value: RETAIL } });
    await screen.findAllByRole('tab', { name: 'pl-PL' });
    fireEvent.change(field('form.field.channel'), { target: { value: WHOLESALE } });
    await waitFor(() => expect((field('form.field.channel') as HTMLSelectElement).value).toBe(WHOLESALE));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('restores a removed stored version with its stored values (T038 S6)', async () => {
    const footer = { root: { props: {} }, content: [{ type: 'Text', props: { id: 'f' } }] };
    await openStored(page({ languages: [version(), version({ languageCode: 'en-US', title: 'Bosch drills', heading: 'Bosch drills', path: '/en/c/drills/bosch', footerContent: footer })] }));
    fireEvent.click(screen.getByRole('tab', { name: 'en-US' }));
    // The removal sits by the language tabs, not after the canvases.
    const remove = screen.getByRole('button', { name: k('version.remove') });
    expect(languagePanel('en-US').contains(remove)).toBe(false);
    fireEvent.click(remove);
    expect(screen.getByText(k('version.removed'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: k('version.add') })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: k('version.restore') }));
    expect((field('form.field.heading') as HTMLInputElement).value).toBe('Bosch drills');
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(state.calls.some((c) => c.method === 'PUT')).toBe(true));
    const languages = (state.calls.find((c) => c.method === 'PUT')!.body as { languages: Array<Record<string, unknown>> }).languages;
    expect(languages.map((l) => l['languageCode'])).toEqual(['pl-PL', 'en-US']);
    expect(languages[1]).toMatchObject({ title: 'Bosch drills', heading: 'Bosch drills', footerContent: footer });
  });

  it('shows one canvas at a time and keeps the other area\'s unsaved edits (T038 S7)', async () => {
    await openStored();
    const intro = await screen.findByLabelText('canvas intro pl-PL');
    expect(screen.queryByLabelText('canvas footer pl-PL')).toBeNull();
    const edited = '{"root":{"props":{"edited":true}},"content":[]}';
    fireEvent.change(intro, { target: { value: edited } });
    fireEvent.click(screen.getByRole('tab', { name: k('content.footer') }));
    expect(await screen.findByLabelText('canvas footer pl-PL')).toBeInTheDocument();
    expect(screen.queryByLabelText('canvas intro pl-PL')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: k('content.intro') }));
    expect(((await screen.findByLabelText('canvas intro pl-PL')) as HTMLTextAreaElement).value).toBe(edited);
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(state.calls.some((c) => c.method === 'PUT')).toBe(true));
    const languages = (state.calls.find((c) => c.method === 'PUT')!.body as { languages: Array<Record<string, unknown>> }).languages;
    expect(languages[0]!['introContent']).toEqual(JSON.parse(edited));
  });

  it('shows a stored page\'s channel and category as text, not as disabled controls (T038 S8)', async () => {
    await openStored();
    await waitFor(() => expect(screen.getByText('Retail shop')).toBeInTheDocument());
    expect(screen.getByText('Drills')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: k('form.field.category') })).toBeNull();
    expect(screen.queryByLabelText(k('form.field.channel'), { selector: 'select' })).toBeNull();
  });

  it('places a save refusal on the position under that field (T038 O2)', async () => {
    await openStored();
    state.refuseSave = { status: 422, code: 'VALIDATION_FAILED', message: 'Position is out of range.', details: { field: 'position' } };
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(descriptionOf(field('form.field.position'))).toContain(`${k('form.saveFailed')} (VALIDATION_FAILED)`));
    // The server's own sentence is not in the operator's language.
    expect(document.body.textContent).not.toContain('Position is out of range.');
  });

  it('shows the page\'s state and why it is not served in the header (T038 O6)', async () => {
    await openStored(page({ state: 'needs_attention', stateReasons: ['value_missing'] }));
    expect(screen.getByText(k('state.needs_attention'))).toBeInTheDocument();
    expect(screen.getByText(k('stateReason.value_missing'))).toBeInTheDocument();
  });

  it('separates the deletion from the address list, and shows the list\'s lead-in only above addresses (T038 S10)', async () => {
    await openStored(page({ languages: [version({ path: null, servable: false })] }));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /common\.action\.more/ }));
    await user.click(await screen.findByRole('menuitem', { name: k('form.delete.action') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(k('form.delete.confirm'))).toBeInTheDocument();
    expect(within(dialog).getByText(k('form.delete.noAddress'))).toBeInTheDocument();
    expect(within(dialog).queryByText(k('form.delete.addresses'))).toBeNull();
  });

  const ENGLISH = { bundle: { [MODULE]: en as Record<string, string>, core: {} } };
  const GONE = page({ salesChannelId: '00000000-0000-4000-8000-0000000000ff', categoryId: '00000000-0000-4000-8000-0000000000fe', filters: [{ attributeKey: 'brand', values: ['bosch', 'festool'] }] });
  const READS = ['/api/v1/admin/filter-landing-pages/sales-channels', '/api/v1/admin/filter-landing-pages/categories', '/api/v1/admin/filter-landing-pages/filterable-attributes'];

  it('says nothing about a name while it loads, and calls it missing only once the read answered', async () => {
    const held = deferred();
    state.holdGet = READS.map((prefix) => [prefix, held]);
    await openStored(GONE, ENGLISH);
    for (const text of [/Unknown channel/, /Category not found/, /no longer offered/, /could not be read/]) expect(screen.queryByText(text)).toBeNull();
    await act(async () => held.resolve());
    expect(await screen.findByText('Unknown channel')).toBeInTheDocument();
    expect(screen.getByText('Category not found')).toBeInTheDocument();
    expect(screen.getByText('festool (no longer offered)')).toBeInTheDocument();
    expect(screen.getByText('Bosch')).toBeInTheDocument();
  });

  it('shows the stored ids and codes, saying the names could not be read, after a failed read', async () => {
    state.failGet = READS;
    await openStored(GONE, ENGLISH);
    expect(await screen.findByText(`${GONE.salesChannelId} (name could not be read)`)).toBeInTheDocument();
    expect(screen.getByText(`${GONE.categoryId} (name could not be read)`)).toBeInTheDocument();
    expect(screen.getByText(en['filters.unread'])).toBeInTheDocument();
    expect(screen.getByText('festool')).toBeInTheDocument();
    for (const text of [/Unknown channel/, /Category not found/, /no longer/]) expect(screen.queryByText(text)).toBeNull();
  });

  it('reads the channels again on request, after a failed read', async () => {
    state.failGet = [READS[0]!];
    await openStored(page(), ENGLISH);
    expect(await screen.findByText(en['version.languagesUnread'])).toBeInTheDocument();
    state.failGet = [];
    fireEvent.click(screen.getByRole('button', { name: 'core.common.action.retry' }));
    expect(await screen.findByText('Retail shop')).toBeInTheDocument();
    expect(screen.queryByText(en['version.languagesUnread'])).toBeNull();
  });

  /** A new page on the retail channel with a heading in its default language. */
  async function openNewWithHeading() {
    render('/filter-landing-pages/new');
    await screen.findByRole('option', { name: 'Retail shop' });
    fireEvent.change(field('form.field.channel'), { target: { value: RETAIL } });
    fireEvent.change(await screen.findByLabelText(k('form.field.heading'), { exact: false }), { target: { value: 'Wiertarki Bosch' } });
  }

  it('asks before a channel change that would drop a version with content, and drops one without', async () => {
    await openNewWithHeading();
    fireEvent.change(field('form.field.channel'), { target: { value: WHOLESALE } });
    expect(within(await screen.findByRole('dialog')).getByText(k('form.channelChange.message'))).toBeInTheDocument();
    expect(field('form.field.channel')).toHaveValue(RETAIL);
  });

  it('describes a subcategory by the categories above it', async () => {
    render('/filter-landing-pages/new', ENGLISH);
    const category = await screen.findByRole('combobox', { name: en['form.field.category'] });
    fireEvent.click(category);
    fireEvent.change(category, { target: { value: 'saw' } });
    expect((await screen.findByRole('option', { name: /Saws/ })).textContent).toContain('Drills');
  });

  describe('"Open in shop"', () => {
    const link = () => screen.queryByRole('link', { name: `${en['version.openInShop']} ${en['version.newTab']}` });

    it('leads to the address served now, whatever URL key is being typed', async () => {
      await openStored(page(), ENGLISH);
      await waitFor(() => expect(link()).toHaveAttribute('href', 'https://shop.example/c/wiertarki/bosch'));
      expect(link()).toHaveAttribute('target', '_blank');
      expect(link()).toHaveAttribute('rel', 'noopener noreferrer');
      fireEvent.change(screen.getByLabelText(en['form.field.slug'], { exact: false }), { target: { value: 'bosch-2' } });
      expect(link()).toHaveAttribute('href', 'https://shop.example/c/wiertarki/bosch');
    });

    it.each([
      ['a version that is not served', page({ languages: [version({ path: null, servable: false })] })],
      ['a channel with no configured shop address', page({ salesChannelId: WHOLESALE, languages: [version({ languageCode: 'en-US' })] })],
    ])('is absent for %s', async (_name, stored) => {
      await openStored(stored, ENGLISH);
      await screen.findByText(/Retail shop|Wholesale/);
      expect(link()).toBeNull();
    });
  });

  it('drops a save refusal once its field changes', async () => {
    await openStored();
    state.refuseSave = { status: 409, code: 'FILTER_LANDING_PAGE_CODE_TAKEN', details: { field: 'code' } };
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(descriptionOf(field('form.field.code'))).toContain(k('errors.FILTER_LANDING_PAGE_CODE_TAKEN')));
    fireEvent.change(field('form.field.title'), { target: { value: 'Another field' } });
    expect(descriptionOf(field('form.field.code'))).toContain(k('errors.FILTER_LANDING_PAGE_CODE_TAKEN'));
    fireEvent.change(field('form.field.code'), { target: { value: 'drills-bosch-2' } });
    expect(descriptionOf(field('form.field.code'))).not.toContain(k('errors.FILTER_LANDING_PAGE_CODE_TAKEN'));
    expect(field('form.field.code')).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('drops the form\'s own refusal once its field is filled in', async () => {
    await openStored();
    fireEvent.change(field('form.field.title'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(descriptionOf(field('form.field.title'))).toContain(k('form.required')));
    fireEvent.change(field('form.field.title'), { target: { value: 'Wiertarki' } });
    expect(descriptionOf(field('form.field.title'))).not.toContain(k('form.required'));
  });

  it('keeps a filter refusal with its row when a row above it is removed', async () => {
    await openStored(page({ filters: [{ attributeKey: 'brand', values: ['bosch'] }, { attributeKey: 'cordless', values: ['true'] }, { attributeKey: 'voltage', values: ['18'] }] }));
    // Three rows, the second refused.
    state.refuseSave = { status: 422, code: 'FILTER_LANDING_PAGE_FILTER_INVALID', details: { field: 'filters.1.values.0', reason: 'value_missing', attributeKey: 'cordless', value: 'true' } };
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    const refused = () => screen.getAllByRole('group').filter((row) => within(row).queryByText(k('refusal.filter.value_missing')) !== null);
    await waitFor(() => expect(refused()).toHaveLength(1));
    fireEvent.click(screen.getAllByRole('button', { name: k('filters.remove') })[0]!);
    expect(refused()).toHaveLength(1);
    expect(within(refused()[0]!).getByLabelText(k('filters.attribute'), { exact: false })).toHaveValue('cordless');
    fireEvent.click(within(refused()[0]!).getByRole('button', { name: k('filters.remove') }));
    expect(refused()).toHaveLength(0);
  });

  it('drops the refusal of a document once its canvas reports an edit', async () => {
    await openStored();
    state.refuseSave = { status: 404, code: 'ASSET_NOT_FOUND', details: { field: 'languages.0.introContent' } };
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await screen.findByText(k('refusal.assetNotFound'));
    fireEvent.change(await screen.findByLabelText('canvas intro pl-PL'), { target: { value: '{"content":[]}' } });
    expect(screen.queryByText(k('refusal.assetNotFound'))).toBeNull();
  });

  it('says a failure it has no words for in the operator\'s language, with the code for support', async () => {
    await openStored(page(), ENGLISH);
    state.refuseSave = { status: 500, code: 'INTERNAL_ERROR', message: 'relation "x" does not exist' };
    fireEvent.click(screen.getByRole('button', { name: en['form.save'] }));
    expect(await screen.findByText(`${en['form.saveFailed']} (INTERNAL_ERROR)`)).toBeInTheDocument();
    state.refuseSave = { status: 409, code: 'SOMETHING_NEW', message: 'Server words.' };
    fireEvent.click(screen.getByRole('button', { name: en['form.save'] }));
    expect(await screen.findByText(`${en['form.saveFailed']} (SOMETHING_NEW)`)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/does not exist|Server words/);
  });

  it('gives the matching product count once', async () => {
    await openStored(page(), ENGLISH);
    expect(await screen.findAllByText(/Matching products/)).toHaveLength(1);
  });

  it('is entirely Polish for a Polish operator', async () => {
    await openStored(page(), { bundle: { [MODULE]: pl as Record<string, string>, core: {} }, language: 'pl' });
    await waitFor(() => expect(screen.getByText('/c/wiertarki/bosch')).toBeInTheDocument());
    expect(document.body.textContent).not.toContain(`${MODULE}.`);
  });
});
