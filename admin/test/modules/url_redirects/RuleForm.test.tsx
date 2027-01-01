import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { UrlRedirectRule, UrlRedirectValidateResponse } from '@endora-commerce/contracts';
import { BreadcrumbTrailContext, type PageCrumbTrail } from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/213-url-redirects/` T065 (US1, US5; `contracts/admin-api.md` §1, §5) — the rule form at
 * `/url-redirects/new` and `/url-redirects/:id`: the four target kinds (a path, an address, an
 * entity, none for a 410), the entity picker per type with an id field for a type the admin has
 * no picker for, the debounced live check through `POST /rules/validate` with its refusals and
 * warnings, the shadowing and flattening confirmations, the version conflict, the query and
 * "applies" fields with their explanations, the 301 default and the prefill from
 * `?notFoundEntryId=`. A loop refusal is one sentence, which names its rules.
 * The bundle is empty, so every string renders as its `url_redirects.<key>` placeholder.
 *
 * T067 (designer review): a refusal about one field is shown at that field only; each issue says
 * in text whether it blocks saving; the live check says when it runs, finds nothing or fails; the
 * confirmations reset when what they confirmed changes; a version conflict reloads in place; the
 * delete sits in the "More" menu; a read-only operator gets a neutral title and a notice.
 *
 * PR-5a shapes (T156, T157): the entity types offered are the ones `GET /target-entity-types`
 * answers, a stored type besides; an entity target's address comes from the stored rule's
 * `resolvedTarget`, since the live check resolves only path and address targets.
 */

const MODULE = 'url_redirects';
const k = (key: string): string => `${MODULE}.${key}`;

const CHANNEL_A = '00000000-0000-4000-8000-0000000000c1';
const RULE_ID = '00000000-0000-4000-8000-0000000000a1';
const ENTRY_ID = '00000000-0000-4000-8000-0000000000e1';
const LANDING = '00000000-0000-4000-8000-0000000000b7';

const NO_ISSUES: UrlRedirectValidateResponse = { refusals: [], warnings: [], normalizedSource: '/old', resolvedTarget: [] };

const STORED: UrlRedirectRule = {
  id: RULE_ID,
  salesChannelId: CHANNEL_A,
  languageCode: null,
  matchType: 'exact',
  source: '/old-drill.html',
  sourceDisplay: '/old-drill.html',
  queryHandling: 'ignore',
  applies: 'always',
  statusCode: 302,
  target: { kind: 'path', path: '/drills' },
  enabled: true,
  note: null,
  origin: 'manual',
  tier: 'public',
  importId: null,
  hitCount: 0,
  lastHitAt: null,
  version: 4,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  health: 'in_force',
  // `GET /rules/:id` carries the target's address for every rule (admin-api.md §1, T156).
  resolvedTarget: [{ languageCode: null, location: '/drills' }],
};

/** What `GET /target-entity-types` answers by default: the registered types, ordered; no category until spec 214. */
const REGISTERED_TYPES = ['blog_category', 'blog_post', 'cms_page', 'product'];

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string; body?: unknown }>,
  validate: null as unknown,
  removalWarnings: [] as unknown[],
  holdRemoval: null as null | Deferred,
  /** Set: the next validate request fails with this — an `ApiError` status, or a network error for 0. */
  failValidate: null as null | number,
  holdValidate: null as null | Deferred,
  holdSave: null as null | Deferred,
  holdRule: null as null | Deferred,
  stored: null as unknown,
  refuseSave: null as null | { status: number; code: string; details?: Record<string, unknown> },
  channelsFail: false,
  languagesFail: false,
  /** What the global search offers: `hold` keeps the capability read pending. */
  searchTypes: [] as string[] | 'hold',
  searchFails: false,
  /** What `GET /target-entity-types` answers; `fail` makes it fail. */
  entityTypes: [] as string[] | 'fail',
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
  const refuse = (): void => {
    const r = state.refuseSave;
    if (r) {
      state.refuseSave = null;
      throw new actual.ApiError(r.status, { error: { code: r.code, message: 'Refused.', details: r.details } } as never);
    }
  };
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (url.startsWith('/api/v1/admin/url-redirects/channels')) {
          if (state.channelsFail) throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          return { data: [{ salesChannelId: CHANNEL_A, code: 'retail', name: { en: 'Retail shop', pl: 'Sklep detaliczny' } }] };
        }
        if (url.startsWith('/api/v1/admin/url-redirects/target-entity-types')) {
          if (state.entityTypes === 'fail') throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          return { data: state.entityTypes.map((entityType) => ({ entityType })) };
        }
        if (url.startsWith(`/api/v1/admin/url-redirects/rules/${RULE_ID}`)) {
          if (state.holdRule) await state.holdRule.promise;
          return { data: state.stored };
        }
        if (url.startsWith('/api/v1/admin/sales-channels')) {
          if (state.languagesFail) throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          if (url.startsWith('/api/v1/admin/sales-channels/')) return { languages: ['en', 'pl'] };
          return { items: [{ id: CHANNEL_A, code: 'retail', defaultLanguage: 'en' }], page: 1, pageSize: 100, total: 1 };
        }
        if (url.startsWith('/api/v1/admin/global-search/capability')) {
          if (state.searchTypes === 'hold') return new Promise(() => undefined);
          return { data: { entityTypes: state.searchTypes.map((entityType) => ({ entityType })) } };
        }
        if (url.startsWith('/api/v1/admin/global-search')) {
          if (state.searchFails) throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          return { data: { groups: [] } };
        }
        if (url.startsWith('/api/v1/admin/catalog/products')) return { items: [], data: [], total: 0 };
        return { data: null };
      },
      post: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'POST', url, body });
        if (url.endsWith('/rules/bulk/validate')) {
          if (state.holdRemoval) await state.holdRemoval.promise;
          return { data: { warnings: state.removalWarnings } };
        }
        if (url.endsWith('/rules/validate')) {
          if (state.holdValidate) await state.holdValidate.promise;
          const fail = state.failValidate;
          if (fail !== null) {
            state.failValidate = null;
            if (fail === 0) throw new TypeError('Failed to fetch');
            throw new actual.ApiError(fail, { error: { code: 'INTERNAL', message: 'Broken.' } } as never);
          }
          return { data: state.validate };
        }
        if (state.holdSave) await state.holdSave.promise;
        refuse();
        return { data: { ...STORED, ...(body as object) } };
      },
      patch: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'PATCH', url, body });
        if (state.holdSave) await state.holdSave.promise;
        refuse();
        return { data: { ...STORED, ...(body as object), version: 5 } };
      },
      put: vi.fn(),
      delete: vi.fn(async (url: string) => {
        state.calls.push({ method: 'DELETE', url });
        return undefined;
      }),
    },
  };
});

const { RuleForm } = await import('../../../../packages/modules/url_redirects/src/admin/pages/RuleForm');

const WRITE = ['url_redirects:read', 'url_redirects:write', 'catalog:read'];

/** The list the form returns to: its address and what the form handed it. */
function ListProbe() {
  const location = useLocation();
  return (
    <>
      <p>LIST</p>
      <output data-testid="list-search">{location.search}</output>
      <output data-testid="list-state">{JSON.stringify(location.state ?? null)}</output>
    </>
  );
}

let trail: PageCrumbTrail | null = null;
const trails: (PageCrumbTrail | null)[] = [];
const setTrail = (update: (now: PageCrumbTrail | null) => PageCrumbTrail | null): void => {
  trail = update(trail);
  trails.push(trail);
};

function render(path: string, permissions: readonly string[] = WRITE, bundle: Record<string, Record<string, string>> = {}) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <BreadcrumbTrailContext.Provider value={setTrail}>
          <Routes>
            <Route path="/url-redirects" element={<ListProbe />} />
            <Route path="/url-redirects/new" element={<RuleForm validateDebounceMs={0} />} />
            <Route path="/url-redirects/:id" element={<RuleForm validateDebounceMs={0} />} />
          </Routes>
        </BreadcrumbTrailContext.Provider>
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    bundle,
  );
}

/** A field's control, never the help button beside its label, which the label names too. */
const field = (key: string): HTMLElement => screen.getByLabelText(k(key), { exact: false, selector: ':not(button)' });
/** The text of everything a control is described by — where `FormField` puts its error. */
const descriptionOf = (element: HTMLElement): string =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
const checkRegion = (): Promise<HTMLElement> => screen.findByRole('region', { name: k('form.check.title') });
const validations = (): Array<Record<string, unknown>> =>
  state.calls.filter((c) => c.url.endsWith('/rules/validate')).map((c) => c.body as Record<string, unknown>);
const saves = (): Array<{ method: string; url: string; body?: unknown }> =>
  state.calls.filter((c) => (c.method === 'POST' && c.url.endsWith('/url-redirects/rules')) || c.method === 'PATCH');

async function fillPathRule(): Promise<void> {
  fireEvent.change(field('form.field.source'), { target: { value: '/old' } });
  fireEvent.change(field('form.field.targetPath'), { target: { value: '/new' } });
}

function clickSave(): void {
  fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
}

describe('RuleForm (T065)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.validate = NO_ISSUES;
    state.removalWarnings = [];
    state.stored = STORED;
    state.refuseSave = null;
    state.failValidate = null;
    state.holdValidate = null;
    state.holdSave = null;
    state.holdRule = null;
    state.channelsFail = false;
    state.languagesFail = false;
    state.searchTypes = [];
    state.entityTypes = REGISTERED_TYPES;
    state.searchFails = false;
    state.holdRemoval = null;
    trail = null;
    trails.length = 0;
  });
  afterEach(() => cleanup());

  it('names each empty required field on save, sends nothing, and clears a field once filled', async () => {
    render('/url-redirects/new');
    const source = await screen.findByRole('textbox', { name: new RegExp(k('form.field.source')) });
    const target = screen.getByRole('textbox', { name: new RegExp(k('form.field.targetPath')) });
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(source).toHaveFocus());
    expect(source).toHaveAccessibleDescription(/common\.validation\.required/);
    expect(target).toHaveAccessibleDescription(/common\.validation\.required/);
    expect(state.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/rules'))).toEqual([]);
    fireEvent.change(source, { target: { value: '/old' } });
    expect(source).not.toHaveAccessibleDescription(/common\.validation\.required/);
    expect(target).toHaveAccessibleDescription(/common\.validation\.required/);
  });

  it.each(['product', 'cms_page'])('moves the focus to the picker when only the %s is missing', async (type) => {
    render('/url-redirects/new');
    fireEvent.change(await screen.findByRole('textbox', { name: new RegExp(k('form.field.source')) }), { target: { value: '/old' } });
    fireEvent.change(field('form.field.targetKind'), { target: { value: 'entity' } });
    await waitFor(() => expect(within(field('form.field.entityType')).getAllByRole('option').length).toBeGreaterThan(1));
    fireEvent.change(field('form.field.entityType'), { target: { value: type } });
    const picker = await screen.findByRole('combobox', { name: new RegExp(`${k('form.field.entity')}(?!Type)`) });
    fireEvent.click(screen.getByRole('button', { name: k('form.save') }));
    await waitFor(() => expect(picker).toHaveFocus());
    expect(picker.closest('[role=group]')).toHaveAccessibleDescription(/common\.validation\.required/);
  });

  it('starts a new rule at 301 with a path target, on all channels, and saves it', async () => {
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    expect((field('form.field.statusCode') as HTMLSelectElement).value).toBe('301');
    expect((field('form.field.targetKind') as HTMLSelectElement).value).toBe('path');
    await fillPathRule();
    clickSave();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toMatchObject({
      salesChannelId: null,
      languageCode: null,
      matchType: 'exact',
      source: '/old',
      queryHandling: 'ignore',
      applies: 'always',
      statusCode: 301,
      target: { kind: 'path', path: '/new' },
      enabled: true,
    });
    expect(await screen.findByText('LIST')).toBeInTheDocument();
  });

  it('offers the path, address and entity targets, and none only for a 410', async () => {
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    const kinds = (): string[] => within(field('form.field.targetKind')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(kinds()).toEqual(['path', 'url', 'entity']);
    fireEvent.change(field('form.field.targetKind'), { target: { value: 'url' } });
    expect(field('form.field.targetUrl')).toBeInTheDocument();
    fireEvent.change(field('form.field.statusCode'), { target: { value: '410' } });
    await waitFor(() => expect(screen.queryByLabelText(k('form.field.targetKind'), { exact: false })).toBeNull());
    expect(screen.queryByLabelText(k('form.field.targetPath'), { exact: false })).toBeNull();
    expect(screen.getByText(k('form.target.gone'))).toBeInTheDocument();
    fireEvent.change(field('form.field.source'), { target: { value: '/discontinued-range' } });
    clickSave();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toMatchObject({ statusCode: 410, target: { kind: 'none' } });
  });

  it('explains the query handling and the "applies" choices', async () => {
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    expect(screen.getByText(k('form.hint.queryHandling.ignore'))).toBeInTheDocument();
    fireEvent.change(field('form.field.queryHandling'), { target: { value: 'match' } });
    expect(screen.getByText(k('form.hint.queryHandling.match'))).toBeInTheDocument();
    expect(screen.getByText(k('form.hint.applies.always'))).toBeInTheDocument();
    fireEvent.change(field('form.field.applies'), { target: { value: 'if_not_found' } });
    expect(screen.getByText(k('form.hint.applies.if_not_found'))).toBeInTheDocument();
  });

  it('says in the help of the old address how it is normalised, and in the hint only its shape', async () => {
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    expect(descriptionOf(field('form.field.source'))).toContain(k('form.hint.source'));
    fireEvent.click(screen.getByLabelText(k('form.field.source'), { exact: false, selector: 'button' }));
    expect(await screen.findByText(k('form.help.source'))).toBeInTheDocument();
  });

  it('says that a rule without a language covers one address, not every language', async () => {
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    expect(descriptionOf(field('form.field.language'))).toContain(k('form.hint.language'));
    fireEvent.click(screen.getByLabelText(k('form.field.language'), { exact: false, selector: 'button' }));
    expect(await screen.findByText(k('form.help.language'))).toBeInTheDocument();
  });

  it('checks the rule live through POST /rules/validate and shows its refusals and warnings', async () => {
    state.validate = {
      refusals: [{ code: 'URL_REDIRECT_SOURCE_PROTECTED', details: { segment: 'api' } }],
      warnings: [{ code: 'LAZY_RULE_OVER_LIVE_PAGE' }, { code: 'TARGET_MOVED', details: { ruleId: null } }],
      normalizedSource: '/old',
      resolvedTarget: [{ languageCode: null, location: '/new' }],
    };
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    await waitFor(() => expect(validations().at(-1)).toMatchObject({ source: '/old', target: { kind: 'path', path: '/new' }, statusCode: 301 }));
    const check = await checkRegion();
    await waitFor(() => expect(descriptionOf(field('form.field.source'))).toContain(k('errors.URL_REDIRECT_SOURCE_PROTECTED')));
    expect(within(check).getByText(k('warnings.LAZY_RULE_OVER_LIVE_PAGE'))).toBeInTheDocument();
    expect(within(check).getByText(k('warnings.TARGET_MOVED'))).toBeInTheDocument();
  });

  it('fills a warning\'s sentence from its details: the prefixed source and the language (T153)', async () => {
    state.validate = {
      refusals: [],
      warnings: [
        {
          code: 'LAZY_RULE_BEHIND_LANGUAGE_REDIRECT',
          details: { salesChannelId: CHANNEL_A, prefixedSource: '/en/old', languageCode: 'en-US' },
        },
      ],
      normalizedSource: '/old',
      resolvedTarget: [],
    };
    render('/url-redirects/new', WRITE, {
      [MODULE]: { 'warnings.LAZY_RULE_BEHIND_LANGUAGE_REDIRECT': 'Use {prefixedSource} or the language {languageCode}.' },
    });
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    const check = await checkRegion();
    expect(await within(check).findByText('Use /en/old or the language en-US.')).toBeInTheDocument();
  });

  it('describes a loop once, in its sentence (issue #3131)', async () => {
    state.validate = {
      refusals: [
        {
          code: 'URL_REDIRECT_LOOP',
          details: {
            ruleIds: [null, RULE_ID],
            sources: [{ source: '/sommer', languageCode: 'de' }, { source: '/summer', languageCode: null }],
            sourceList: '/sommer (de), /summer',
          },
        },
      ],
      warnings: [],
      normalizedSource: '/sommer',
      resolvedTarget: [],
    };
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    const check = await screen.findByRole('region', { name: k('form.check.title') });
    expect(await within(check).findByText(k('errors.URL_REDIRECT_LOOP'))).toBeInTheDocument();
    expect(within(within(check).getByText(k('errors.URL_REDIRECT_LOOP')).closest('li')!).queryByRole('list')).toBeNull();
    expect(check.textContent).not.toContain('[object Object]');
  });

  it('does not repeat a refusal the check already lists when the save is refused for it (issue #3131)', async () => {
    const loop = { ruleIds: [RULE_ID], sources: [{ source: '/a', languageCode: null }], sourceList: '/a' };
    state.validate = { refusals: [{ code: 'URL_REDIRECT_LOOP', details: loop }], warnings: [], normalizedSource: '/old', resolvedTarget: [] };
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    await screen.findByText(k('errors.URL_REDIRECT_LOOP'));
    state.refuseSave = { status: 409, code: 'URL_REDIRECT_LOOP', details: loop };
    clickSave();
    expect(await screen.findByText(k('form.saveRefusedAbove'))).toBeInTheDocument();
    expect(screen.getAllByText(k('errors.URL_REDIRECT_LOOP'))).toHaveLength(1);
  });

  it('says a loop already exists when the refusal is marked preexisting (T143)', async () => {
    state.validate = {
      refusals: [
        {
          code: 'URL_REDIRECT_LOOP',
          details: { ruleIds: [RULE_ID], sources: [{ source: '/a', languageCode: null }], sourceList: '/a', preexisting: true, code: 'preexisting' },
        },
      ],
      warnings: [],
      normalizedSource: '/old',
      resolvedTarget: [],
    };
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    expect(await screen.findByText(k('errors.URL_REDIRECT_LOOP.preexisting'))).toBeInTheDocument();
  });

  it('asks to confirm hiding a live page, and sends the confirmation with the check and the save', async () => {
    state.validate = { refusals: [{ code: 'URL_REDIRECT_SHADOWS_LIVE_PAGE' }], warnings: [], normalizedSource: '/old', resolvedTarget: [] };
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    const confirm = await screen.findByRole('checkbox', { name: k('form.confirmShadowing') });
    state.validate = NO_ISSUES;
    fireEvent.click(confirm);
    await waitFor(() => expect(validations().at(-1)).toMatchObject({ confirmShadowing: true }));
    clickSave();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toMatchObject({ confirmShadowing: true });
  });

  it('tells a chain once, and explains a former key of a product (issue #3210)', async () => {
    const chain = (ids: (string | null)[]) => ({ code: 'URL_REDIRECT_CHAIN', details: { chain: ids } });
    const former = { code: 'URL_REDIRECT_CHAIN', details: { code: 'former_key', formerKey: true, chain: [null] } };
    state.validate = { refusals: [chain([null, RULE_ID]), chain([RULE_ID, null, RULE_ID]), former], warnings: [], normalizedSource: '/old', resolvedTarget: [] };
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    expect(await screen.findAllByText(k('errors.URL_REDIRECT_CHAIN'))).toHaveLength(1);
    expect(screen.getByText(k('errors.URL_REDIRECT_CHAIN.former_key'))).toBeInTheDocument();
  });

  it('offers to flatten a chain, and offers nothing for a chain no flattening removes', async () => {
    state.validate = { refusals: [{ code: 'URL_REDIRECT_CHAIN', details: { chain: [null, RULE_ID] } }], warnings: [], normalizedSource: '/old', resolvedTarget: [] };
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    const flatten = await screen.findByRole('checkbox', { name: k('form.flattenChains') });
    fireEvent.click(flatten);
    clickSave();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toMatchObject({ flattenChains: true });
    cleanup();

    state.validate = {
      refusals: [{ code: 'URL_REDIRECT_CHAIN', details: { chain: [null, RULE_ID], unflattenable: 'keep_remainder', code: 'keep_remainder' } }],
      warnings: [],
      normalizedSource: '/old',
      resolvedTarget: [],
    };
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    await fillPathRule();
    expect(await screen.findByText(k('errors.URL_REDIRECT_CHAIN.keep_remainder'))).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: k('form.flattenChains') })).toBeNull();
  });

  it('edits a stored rule with its version, checks it under its id, and reports a version conflict', async () => {
    render(`/url-redirects/${RULE_ID}`);
    await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/old-drill.html'));
    expect((field('form.field.statusCode') as HTMLSelectElement).value).toBe('302');
    expect((field('form.field.targetPath') as HTMLInputElement).value).toBe('/drills');
    fireEvent.change(field('form.field.targetPath'), { target: { value: '/drills-new' } });
    await waitFor(() => expect(validations().at(-1)).toMatchObject({ id: RULE_ID, target: { kind: 'path', path: '/drills-new' } }));
    state.refuseSave = { status: 409, code: 'URL_REDIRECT_VERSION_CONFLICT', details: { ruleId: RULE_ID, version: 5 } };
    clickSave();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toMatchObject({ method: 'PATCH', url: `/api/v1/admin/url-redirects/rules/${RULE_ID}` });
    expect(saves()[0]?.body).toMatchObject({ expectedVersion: 4, statusCode: 302 });
    expect(await screen.findByText(k('errors.URL_REDIRECT_VERSION_CONFLICT'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: k('form.reload') })).toBeInTheDocument();
  });

  it('picks a product through the kit picker, which reads only what the catalogue lets the operator see', async () => {
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    fireEvent.change(field('form.field.targetKind'), { target: { value: 'entity' } });
    expect((field('form.field.entityType') as HTMLSelectElement).value).toBe('product');
    expect(screen.getByRole('combobox', { name: k('form.field.entity') })).toBeInTheDocument();
  });

  it('offers the entity types GET /target-entity-types answers, not a list of its own', async () => {
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    fireEvent.change(field('form.field.targetKind'), { target: { value: 'entity' } });
    expect(state.calls.some((c) => c.method === 'GET' && c.url === '/api/v1/admin/url-redirects/target-entity-types')).toBe(true);
    await waitFor(() =>
      expect(within(field('form.field.entityType')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual(REGISTERED_TYPES),
    );
    // A type with a label of its own is named by it; the rest as registered.
    const product = within(field('form.field.entityType')).getByRole('option', { name: k('entityType.product') });
    expect((product as HTMLOptionElement).value).toBe('product');
  });

  // Issue #3215 — the type `filter_landing_pages` registers was shown as its code.
  it('names a filter landing page', async () => {
    state.entityTypes = [...REGISTERED_TYPES, 'filter_landing_page'];
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    fireEvent.change(field('form.field.targetKind'), { target: { value: 'entity' } });
    expect(await within(field('form.field.entityType')).findByRole('option', { name: k('entityType.filter_landing_page') })).toHaveValue('filter_landing_page');
  });

  it('picks the first registered type for a new entity target when products are not registered', async () => {
    state.entityTypes = ['cms_page', 'landing_page'];
    render('/url-redirects/new');
    await screen.findByRole('heading', { name: k('pages.newRule.title') });
    fireEvent.change(field('form.field.targetKind'), { target: { value: 'entity' } });
    await waitFor(() => expect((field('form.field.entityType') as HTMLSelectElement).value).toBe('cms_page'));
    expect(within(field('form.field.entityType')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual([
      'cms_page',
      'landing_page',
    ]);
    expect(within(field('form.field.entityType')).getByRole('option', { name: 'landing_page' })).toBeInTheDocument();
  });

  it('keeps a stored type no module registers now, and says when the types cannot be read', async () => {
    state.entityTypes = 'fail';
    state.stored = { ...STORED, target: { kind: 'entity', entityType: 'landing_page', entityId: LANDING }, resolvedTarget: [{ languageCode: 'en', location: null }] };
    render(`/url-redirects/${RULE_ID}`);
    await waitFor(() => expect((field('form.field.entityType') as HTMLSelectElement).value).toBe('landing_page'));
    await waitFor(() => expect(descriptionOf(field('form.field.entityType'))).toContain(k('form.entityTypes.failed')));
  });

  it('falls back to an id field showing the stored address for a type the admin has no picker for', async () => {
    state.entityTypes = [...REGISTERED_TYPES, 'landing_page'];
    state.stored = {
      ...STORED,
      target: { kind: 'entity', entityType: 'landing_page', entityId: LANDING },
      resolvedTarget: [{ languageCode: 'en', location: '/en/spring-sale' }],
    };
    // The live check resolves path and address targets only: an entity's address is the stored rule's.
    state.validate = { ...NO_ISSUES, resolvedTarget: [{ languageCode: null, location: null }] };
    render(`/url-redirects/${RULE_ID}`);
    await waitFor(() => expect((field('form.field.entityType') as HTMLSelectElement).value).toBe('landing_page'));
    await waitFor(() => expect((field('form.field.entityId') as HTMLInputElement).value).toBe(LANDING));
    expect(await screen.findByText('/en/spring-sale')).toBeInTheDocument();
    // Another entity is not the stored one: its address is not known until it is saved.
    fireEvent.change(field('form.field.entityId'), { target: { value: '00000000-0000-4000-8000-0000000000b8' } });
    await waitFor(() => expect(screen.queryByText('/en/spring-sale')).toBeNull());
  });

  it('shows a stored blog target in its search picker by the name its owner gives (targetLabel, T159)', async () => {
    state.searchTypes = ['blog.post'];
    state.stored = {
      ...STORED,
      target: { kind: 'entity', entityType: 'blog_post', entityId: LANDING },
      targetLabel: 'Spring launch',
      resolvedTarget: [{ languageCode: 'en', location: '/en/blog/spring-launch' }],
    };
    render(`/url-redirects/${RULE_ID}`);
    const picker = (): HTMLInputElement => screen.getByRole('combobox', { name: k('form.field.entity') }) as HTMLInputElement;
    await waitFor(() => expect(picker()).not.toBeDisabled());
    await waitFor(() => expect(picker().value).toBe('Spring launch'));
    expect(picker().value).not.toContain(LANDING);
  });

  it('shows a stored blog target the operator may not see without a name, never by its id', async () => {
    state.searchTypes = ['blog.post'];
    state.stored = {
      ...STORED,
      target: { kind: 'entity', entityType: 'blog_post', entityId: LANDING },
      resolvedTarget: [{ languageCode: 'en', location: '/en/blog/spring-launch' }],
    };
    render(`/url-redirects/${RULE_ID}`);
    const picker = (): HTMLInputElement => screen.getByRole('combobox', { name: k('form.field.entity') }) as HTMLInputElement;
    await waitFor(() => expect(picker()).not.toBeDisabled());
    expect(picker().value).toBe('');
    expect(await screen.findByText('/en/blog/spring-launch')).toBeInTheDocument();
  });

  it('prefills from the not-found log and sends the entry with the save', async () => {
    render(`/url-redirects/new?notFoundEntryId=${ENTRY_ID}&source=%2Fmissing-page&channelId=${CHANNEL_A}`);
    await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/missing-page'));
    await waitFor(() => expect((field('form.field.channel') as HTMLSelectElement).value).toBe(CHANNEL_A));
    fireEvent.change(field('form.field.targetPath'), { target: { value: '/new' } });
    clickSave();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toMatchObject({ notFoundEntryId: ENTRY_ID, salesChannelId: CHANNEL_A, source: '/missing-page' });
  });

  it('shows a stored rule read-only to an operator who may only read', async () => {
    render(`/url-redirects/${RULE_ID}`, ['url_redirects:read']);
    await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/old-drill.html'));
    expect(field('form.field.source')).toBeDisabled();
    expect(screen.queryByRole('button', { name: k('form.save') })).toBeNull();
  });


  describe('designer review (T067)', () => {
    it('M1: shows a refusal about one field at that field, wired to it, and not again in the list', async () => {
      state.validate = {
        refusals: [
          { code: 'URL_REDIRECT_SOURCE_TAKEN' },
          { code: 'URL_REDIRECT_TARGET_OFFSITE' },
          { code: 'URL_REDIRECT_LANGUAGE_NOT_SERVED' },
          { code: 'URL_REDIRECT_LIMIT_REACHED' },
        ],
        warnings: [],
        normalizedSource: '/old',
        resolvedTarget: [],
      };
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      await fillPathRule();
      const source = field('form.field.source');
      await waitFor(() => expect(source).toHaveAttribute('aria-invalid', 'true'));
      expect(descriptionOf(source)).toContain(k('errors.URL_REDIRECT_SOURCE_TAKEN'));
      expect(field('form.field.targetPath')).toHaveAttribute('aria-invalid', 'true');
      expect(descriptionOf(field('form.field.targetPath'))).toContain(k('errors.URL_REDIRECT_TARGET_OFFSITE'));
      expect(field('form.field.language')).toHaveAttribute('aria-invalid', 'true');
      expect(descriptionOf(field('form.field.language'))).toContain(k('errors.URL_REDIRECT_LANGUAGE_NOT_SERVED'));
      const check = await checkRegion();
      expect(within(check).getByText(k('errors.URL_REDIRECT_LIMIT_REACHED'))).toBeInTheDocument();
      for (const code of ['URL_REDIRECT_SOURCE_TAKEN', 'URL_REDIRECT_TARGET_OFFSITE', 'URL_REDIRECT_LANGUAGE_NOT_SERVED']) {
        expect(within(check).queryByText(k(`errors.${code}`))).toBeNull();
        expect(screen.getAllByText(k(`errors.${code}`))).toHaveLength(1);
      }
    });

    it.each(['query_without_match', 'match_without_query'])('shows %s at Query string, in the opened advanced section (#3349)', async (reason) => {
      state.validate = { ...NO_ISSUES, refusals: [{ code: 'URL_REDIRECT_SOURCE_INVALID', details: { reason } }], normalizedSource: null };
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      expect(document.querySelector('details')).not.toHaveAttribute('open');
      await fillPathRule();
      const query = field('form.field.queryHandling');
      await waitFor(() => expect(query).toHaveAttribute('aria-invalid', 'true'));
      expect(descriptionOf(query)).toContain(k(`errors.URL_REDIRECT_SOURCE_INVALID.${reason}`));
      // An effect opens the section, after the render that marks the field.
      await waitFor(() => expect(document.querySelector('details')).toHaveAttribute('open'));
      expect(field('form.field.source')).not.toHaveAttribute('aria-invalid', 'true');
    });

    it('moves focus to Query string when a save is refused for it, though its section is folded (#3349)', async () => {
      state.refuseSave = { status: 422, code: 'URL_REDIRECT_SOURCE_INVALID', details: { reason: 'query_without_match' } };
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      await fillPathRule();
      await userEvent.click(screen.getByRole('button', { name: k('form.save') }));
      await waitFor(() => expect(field('form.field.queryHandling')).toHaveFocus());
      expect(document.querySelector('details')).toHaveAttribute('open');
    });

    it('M1: shows a missing entity at the entity picker', async () => {
      state.validate = { refusals: [{ code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND' }], warnings: [], normalizedSource: '/old', resolvedTarget: [] };
      state.stored = { ...STORED, target: { kind: 'entity', entityType: 'landing_page', entityId: LANDING } };
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect(field('form.field.entityId')).toHaveAttribute('aria-invalid', 'true'));
      expect(descriptionOf(field('form.field.entityId'))).toContain(k('errors.URL_REDIRECT_TARGET_ENTITY_NOT_FOUND'));
      expect(within(await checkRegion()).queryByText(k('errors.URL_REDIRECT_TARGET_ENTITY_NOT_FOUND'))).toBeNull();
    });

    it('M1: puts a save refused for one field at that field, once, and moves focus there', async () => {
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      await fillPathRule();
      await waitFor(() => expect(validations()).not.toHaveLength(0));
      state.refuseSave = { status: 409, code: 'URL_REDIRECT_SOURCE_TAKEN' };
      clickSave();
      const source = field('form.field.source');
      await waitFor(() => expect(source).toHaveAttribute('aria-invalid', 'true'));
      expect(descriptionOf(source)).toContain(k('errors.URL_REDIRECT_SOURCE_TAKEN'));
      expect(screen.getAllByText(k('errors.URL_REDIRECT_SOURCE_TAKEN'))).toHaveLength(1);
      await waitFor(() => expect(source).toHaveFocus());
    });

    it('M2: says in text whether each issue blocks saving or only warns', async () => {
      state.validate = {
        refusals: [{ code: 'URL_REDIRECT_LIMIT_REACHED' }],
        warnings: [{ code: 'TARGET_MOVED' }],
        normalizedSource: '/old',
        resolvedTarget: [],
      };
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      await fillPathRule();
      const check = await checkRegion();
      const items = await within(check).findAllByRole('listitem');
      expect(items[0]?.textContent).toContain(k('issue.refusalPrefix'));
      expect(items[0]?.textContent).toContain(k('errors.URL_REDIRECT_LIMIT_REACHED'));
      expect(items[1]?.textContent).toContain(k('issue.warningPrefix'));
      expect(items[1]?.textContent).toContain(k('warnings.TARGET_MOVED'));
    });

    it('S5: offers the delete in the "More" menu, confirmed before it runs', async () => {
      state.removalWarnings = [{ code: 'KEEP_REMAINDER_CHAIN_LEFT', details: { source: '/a' } }];
      const user = userEvent.setup();
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/old-drill.html'));
      expect(screen.queryByRole('button', { name: k('form.delete.action') })).toBeNull();
      await user.click(screen.getByRole('button', { name: /common\.action\.more/ }));
      await user.click(await screen.findByRole('menuitem', { name: k('form.delete.action') }));
      const dialog = await screen.findByRole('dialog');
      // What the delete would leave behind is said in the question (T140).
      expect(state.calls.find((c) => c.url.endsWith('/rules/bulk/validate'))?.body).toEqual({ ids: [RULE_ID], action: 'delete' });
      expect(within(dialog).getByText(k('form.delete.confirm'))).toBeInTheDocument();
      expect(within(dialog).getByText(k('warnings.KEEP_REMAINDER_CHAIN_LEFT'))).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: k('form.delete.action') }));
      await waitFor(() => expect(state.calls.some((c) => c.method === 'DELETE')).toBe(true));
      expect(await screen.findByText('LIST')).toBeInTheDocument();
    });

    it('shows that the delete is being checked, and gives the focus back to the menu', async () => {
      const held = deferred();
      state.holdRemoval = held;
      const user = userEvent.setup();
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/old-drill.html'));
      const more = screen.getByRole('button', { name: /common\.action\.more/ });
      await user.click(more);
      await user.click(await screen.findByRole('menuitem', { name: k('form.delete.action') }));
      await waitFor(() => expect(more).toHaveAttribute('aria-busy', 'true'));
      expect(screen.queryByRole('dialog')).toBeNull();
      held.resolve();
      await screen.findByRole('dialog');
      expect(more).not.toHaveAttribute('aria-busy');
      await user.keyboard('{Escape}');
      await waitFor(() => expect(more).toHaveFocus());
    });

    it('S6: reloads after a version conflict with the form kept on screen, then focuses the first field', async () => {
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/old-drill.html'));
      fireEvent.change(field('form.field.targetPath'), { target: { value: '/drills-new' } });
      state.refuseSave = { status: 409, code: 'URL_REDIRECT_VERSION_CONFLICT', details: { ruleId: RULE_ID, version: 5 } };
      clickSave();
      const reload = await screen.findByRole('button', { name: k('form.reload') });
      const source = field('form.field.source');
      state.stored = { ...STORED, version: 5, target: { kind: 'path', path: '/drills-elsewhere' } };
      fireEvent.click(reload);
      await waitFor(() => expect((field('form.field.targetPath') as HTMLInputElement).value).toBe('/drills-elsewhere'));
      expect(source.isConnected).toBe(true);
      expect(document.querySelector('[data-slot="detail-skeleton"]')).toBeNull();
      await waitFor(() => expect(source).toHaveFocus());
      clickSave();
      await waitFor(() => expect(saves()).toHaveLength(2));
      expect(saves()[1]?.body).toMatchObject({ expectedVersion: 5 });
    });

    it('S7: drops a confirmation once what it confirmed changes', async () => {
      state.validate = { refusals: [{ code: 'URL_REDIRECT_SHADOWS_LIVE_PAGE' }], warnings: [], normalizedSource: '/old', resolvedTarget: [] };
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      await fillPathRule();
      fireEvent.click(await screen.findByRole('checkbox', { name: k('form.confirmShadowing') }));
      await waitFor(() => expect(validations().at(-1)).toMatchObject({ confirmShadowing: true }));
      fireEvent.change(field('form.field.source'), { target: { value: '/older' } });
      await waitFor(() => expect(validations().at(-1)).toMatchObject({ source: '/older' }));
      expect(validations().at(-1)).not.toHaveProperty('confirmShadowing');
      expect(screen.getByRole('checkbox', { name: k('form.confirmShadowing') })).not.toBeChecked();

      fireEvent.click(screen.getByRole('checkbox', { name: k('form.confirmShadowing') }));
      await waitFor(() => expect(validations().at(-1)).toMatchObject({ confirmShadowing: true }));
      fireEvent.change(field('form.field.targetPath'), { target: { value: '/newer' } });
      await waitFor(() => expect(validations().at(-1)).toMatchObject({ target: { kind: 'path', path: '/newer' } }));
      expect(validations().at(-1)).not.toHaveProperty('confirmShadowing');
    });

    it('S7: disables the confirmations while saving', async () => {
      state.validate = { refusals: [{ code: 'URL_REDIRECT_SHADOWS_LIVE_PAGE' }], warnings: [], normalizedSource: '/old', resolvedTarget: [] };
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      await fillPathRule();
      const confirm = await screen.findByRole('checkbox', { name: k('form.confirmShadowing') });
      fireEvent.click(confirm);
      const hold = deferred();
      state.holdSave = hold;
      clickSave();
      await waitFor(() => expect(saves()).toHaveLength(1));
      expect(screen.getByRole('checkbox', { name: k('form.confirmShadowing') })).toBeDisabled();
      hold.resolve();
      expect(await screen.findByText('LIST')).toBeInTheDocument();
    });

    it('S8: says while the check runs, when it finds nothing, and when it could not run', async () => {
      const hold = deferred();
      state.holdValidate = hold;
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      const check = await checkRegion();
      await fillPathRule();
      expect(await within(check).findByText(k('form.check.running'))).toBeInTheDocument();
      state.holdValidate = null;
      hold.resolve();
      expect(await within(check).findByText(k('form.check.clear'))).toBeInTheDocument();

      state.failValidate = 500;
      fireEvent.change(field('form.field.targetPath'), { target: { value: '/newer' } });
      expect(await within(check).findByText(k('form.check.failed'))).toBeInTheDocument();
      expect(within(check).queryByText(k('form.check.clear'))).toBeNull();

      state.failValidate = 0;
      fireEvent.change(field('form.field.targetPath'), { target: { value: '/newest' } });
      await waitFor(() => expect(validations().at(-1)).toMatchObject({ target: { kind: 'path', path: '/newest' } }));
      expect(await within(check).findByText(k('form.check.failed'))).toBeInTheDocument();
      expect(within(check).queryByText(k('form.check.clear'))).toBeNull();
    });

    it('S9: gives a read-only operator a neutral title and says why nothing can be changed', async () => {
      render(`/url-redirects/${RULE_ID}`, ['url_redirects:read']);
      expect(await screen.findByRole('heading', { name: k('pages.viewRule.title') })).toBeInTheDocument();
      expect((await screen.findByText(k('form.readOnly'))).closest('[role="status"]')).not.toBeNull();
      expect(screen.getByRole('switch', { name: k('form.field.enabled') })).toBeDisabled();
      expect(screen.queryByRole('button', { name: /common\.action\.more/ })).toBeNull();
    });

    it('S10: turns the redirect on and off with a switch', async () => {
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      const toggle = screen.getByRole('switch', { name: k('form.field.enabled') });
      expect(toggle).toHaveAttribute('aria-checked', 'true');
      expect(descriptionOf(toggle)).toContain(k('form.hint.enabled'));
      fireEvent.click(toggle);
      await fillPathRule();
      clickSave();
      await waitFor(() => expect(saves()).toHaveLength(1));
      expect(saves()[0]?.body).toMatchObject({ enabled: false });
    });

    it('S11: asks for the old address first, then the match type, channel and language; the query and "applies" fold away', async () => {
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      const order = ['form.field.source', 'form.field.matchType', 'form.field.channel', 'form.field.language'].map(field);
      for (let i = 1; i < order.length; i += 1) {
        expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
      const advanced = field('form.field.queryHandling').closest('details');
      expect(advanced).not.toBeNull();
      expect(advanced).toBe(field('form.field.applies').closest('details'));
      expect(advanced?.open).toBe(false);
      expect(within(advanced as HTMLElement).getByText(k('form.section.advanced'))).toBeInTheDocument();
    });

    it('S11: opens the advanced matching of a rule that uses it', async () => {
      state.stored = { ...STORED, applies: 'if_not_found' };
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/old-drill.html'));
      expect(field('form.field.applies').closest('details')?.open).toBe(true);
    });

    it('S16: holds a disabled picker while the search types load, not the id field', async () => {
      state.searchTypes = 'hold';
      state.stored = { ...STORED, target: { kind: 'entity', entityType: 'blog_post', entityId: LANDING } };
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect((field('form.field.entityType') as HTMLSelectElement).value).toBe('blog_post'));
      expect(screen.queryByLabelText(k('form.field.entityId'), { exact: false })).toBeNull();
      expect(screen.getByRole('combobox', { name: k('form.field.entity') })).toBeDisabled();
    });

    it('S16: says a failed search failed, rather than that nothing was found', async () => {
      state.searchTypes = ['blog.post'];
      state.searchFails = true;
      state.stored = { ...STORED, target: { kind: 'entity', entityType: 'blog_post', entityId: LANDING } };
      render(`/url-redirects/${RULE_ID}`);
      const picker = (): HTMLElement => screen.getByRole('combobox', { name: k('form.field.entity') });
      await waitFor(() => expect(picker()).not.toBeDisabled());
      fireEvent.change(picker(), { target: { value: 'spring' } });
      await waitFor(() => expect(descriptionOf(picker())).toContain(k('form.entity.searchFailed')), { timeout: 2000 });
      expect(picker()).toHaveAttribute('aria-invalid', 'true');
    });

    it('offers the channels by their names, not their codes (issue #3214)', async () => {
      render('/url-redirects/new');
      await screen.findByRole('option', { name: 'Retail shop' });
      expect((field('form.field.channel') as HTMLSelectElement).textContent).not.toContain('retail');
    });

    it('names a channel it cannot read as unknown, never by its id', async () => {
      state.channelsFail = true;
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect((field('form.field.channel') as HTMLSelectElement).value).toBe(CHANNEL_A));
      const channel = field('form.field.channel') as HTMLSelectElement;
      expect(channel.selectedOptions[0]?.textContent).toBe(k('channel.unknown'));
      expect(channel.textContent).not.toContain(CHANNEL_A);
    });

    it('explains the free-text language field when the channel languages cannot be read', async () => {
      state.languagesFail = true;
      render('/url-redirects/new');
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      await waitFor(() => expect(descriptionOf(field('form.field.language'))).toContain(k('form.hint.languageFreeText')));
    });

    it('never sets an empty breadcrumb while the rule loads', async () => {
      const hold = deferred();
      state.holdRule = hold;
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect(trails.length).toBeGreaterThan(0));
      hold.resolve();
      await waitFor(() => expect(trail?.crumbs[0]?.label).toBe('/old-drill.html'));
      for (const entry of trails) {
        if (entry !== null) expect(entry.crumbs.every((crumb) => crumb.label !== '')).toBe(true);
      }
    });
  
    it('S4: hands the saved address to the list, at the address it was opened from', async () => {
      const back = `/url-redirects?sort=hits&channelId=${CHANNEL_A}`;
      render(`/url-redirects/${RULE_ID}?returnTo=${encodeURIComponent(back)}`);
      await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/old-drill.html'));
      expect(screen.getByRole('link', { name: /common\.action\.cancel/ })).toHaveAttribute('href', back);
      fireEvent.change(field('form.field.targetPath'), { target: { value: '/drills-new' } });
      clickSave();
      await screen.findByText('LIST');
      expect(screen.getByTestId('list-search').textContent).toBe(`?sort=hits&channelId=${CHANNEL_A}`);
      expect(JSON.parse(screen.getByTestId('list-state').textContent ?? 'null')).toEqual({
        urlRedirectNotice: { kind: 'saved', source: '/old-drill.html' },
      });
    });

    it('S4: hands the deleted address to the list', async () => {
      const user = userEvent.setup();
      render(`/url-redirects/${RULE_ID}`);
      await waitFor(() => expect((field('form.field.source') as HTMLInputElement).value).toBe('/old-drill.html'));
      await user.click(screen.getByRole('button', { name: /common\.action\.more/ }));
      await user.click(await screen.findByRole('menuitem', { name: k('form.delete.action') }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: k('form.delete.action') }));
      await screen.findByText('LIST');
      expect(JSON.parse(screen.getByTestId('list-state').textContent ?? 'null')).toEqual({
        urlRedirectNotice: { kind: 'deleted', source: '/old-drill.html' },
      });
    });

    it('S4: ignores a way back that leaves the application', async () => {
      render(`/url-redirects/new?returnTo=${encodeURIComponent('//elsewhere.example/x')}`);
      await screen.findByRole('heading', { name: k('pages.newRule.title') });
      expect(screen.getByRole('link', { name: /common\.action\.cancel/ })).toHaveAttribute('href', '/url-redirects');
    });
  });
});
