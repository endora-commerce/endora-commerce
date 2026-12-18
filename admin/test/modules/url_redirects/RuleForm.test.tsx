import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { UrlRedirectRule, UrlRedirectValidateResponse } from '@endora-commerce/contracts';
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
 * `?notFoundEntryId=`. A loop refusal names each rule by its source and language, in cycle order.
 * The bundle is empty, so every string renders as its `url_redirects.<key>` placeholder.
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
};

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string; body?: unknown }>,
  validate: null as unknown,
  stored: null as unknown,
  refuseSave: null as null | { status: number; code: string; details?: Record<string, unknown> },
}));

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
        if (url.startsWith('/api/v1/admin/url-redirects/channels')) return { data: [{ salesChannelId: CHANNEL_A, code: 'retail' }] };
        if (url.startsWith(`/api/v1/admin/url-redirects/rules/${RULE_ID}`)) return { data: state.stored };
        if (url.startsWith('/api/v1/admin/sales-channels/')) return { languages: ['en', 'pl'] };
        if (url.startsWith('/api/v1/admin/sales-channels')) {
          return { items: [{ id: CHANNEL_A, code: 'retail', defaultLanguage: 'en' }], page: 1, pageSize: 100, total: 1 };
        }
        if (url.startsWith('/api/v1/admin/catalog/products')) return { items: [], data: [], total: 0 };
        return { data: null };
      },
      post: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'POST', url, body });
        if (url.endsWith('/rules/validate')) return { data: state.validate };
        refuse();
        return { data: { ...STORED, ...(body as object) } };
      },
      patch: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'PATCH', url, body });
        refuse();
        return { data: { ...STORED, ...(body as object), version: 5 } };
      },
      put: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { RuleForm } = await import('../../../../packages/modules/url_redirects/src/admin/pages/RuleForm');

const WRITE = ['url_redirects:read', 'url_redirects:write', 'catalog:read'];

function render(path: string, permissions: readonly string[] = WRITE) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/url-redirects" element={<p>LIST</p>} />
          <Route path="/url-redirects/new" element={<RuleForm validateDebounceMs={0} />} />
          <Route path="/url-redirects/:id" element={<RuleForm validateDebounceMs={0} />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    {},
  );
}

const field = (key: string): HTMLElement => screen.getByLabelText(k(key), { exact: false });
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
    state.stored = STORED;
    state.refuseSave = null;
  });
  afterEach(() => cleanup());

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
    fireEvent.change(field('form.field.statusCode'), { target: { value: '410' } });
    await waitFor(() => expect(screen.queryByLabelText(k('form.field.targetKind'), { exact: false })).toBeNull());
    expect(screen.queryByLabelText(k('form.field.targetPath'), { exact: false })).toBeNull();
    expect(screen.getByText(k('form.target.gone'))).toBeInTheDocument();
    fireEvent.change(field('form.field.source'), { target: { value: '/discontinued-range' } });
    clickSave();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toMatchObject({ statusCode: 410, target: { kind: 'none' } });

    fireEvent.change(field('form.field.statusCode'), { target: { value: '301' } });
    fireEvent.change(field('form.field.targetKind'), { target: { value: 'url' } });
    expect(field('form.field.targetUrl')).toBeInTheDocument();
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
    const check = await screen.findByRole('region', { name: k('form.check.title') });
    expect(await within(check).findByText(k('errors.URL_REDIRECT_SOURCE_PROTECTED'))).toBeInTheDocument();
    expect(within(check).getByText(k('warnings.LAZY_RULE_OVER_LIVE_PAGE'))).toBeInTheDocument();
    expect(within(check).getByText(k('warnings.TARGET_MOVED'))).toBeInTheDocument();
  });

  it('names each rule of a loop by its source followed by its language, in cycle order', async () => {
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
    const loop = within(check).getByRole('list', { name: k('refusal.loopSources') });
    expect(within(loop).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['/sommer de', '/summer']);
    expect(check.textContent).not.toContain('[object Object]');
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
    expect(within(field('form.field.entityType')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual(
      expect.arrayContaining(['product', 'category', 'cms_page', 'blog_post', 'blog_category']),
    );
    expect(screen.getByRole('combobox', { name: k('form.field.entity') })).toBeInTheDocument();
  });

  it('falls back to an id field showing the resolved address for a type the admin has no picker for', async () => {
    state.stored = { ...STORED, target: { kind: 'entity', entityType: 'landing_page', entityId: LANDING } };
    state.validate = { ...NO_ISSUES, resolvedTarget: [{ languageCode: 'en', location: '/en/spring-sale' }] };
    render(`/url-redirects/${RULE_ID}`);
    await waitFor(() => expect((field('form.field.entityType') as HTMLSelectElement).value).toBe('landing_page'));
    expect((field('form.field.entityId') as HTMLInputElement).value).toBe(LANDING);
    expect(await screen.findByText('/en/spring-sale')).toBeInTheDocument();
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
});
