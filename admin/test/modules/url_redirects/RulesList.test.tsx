import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, type InitialEntry } from 'react-router-dom';
import { URL_REDIRECT_HEALTH, type UrlRedirectRule } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/213-url-redirects/` T064 (US1, US5; `contracts/admin-api.md` §1, research R-20) — the
 * rule list at `/url-redirects`: the kit's data table, every filter of `GET /rules` (the
 * read-only "Kept by products and blog" origins included, whose rows are not editable), the sort
 * by hits and by last hit, bulk enable / disable / delete, the health badge and the tier marker
 * from the module's enum labels, and an entity target shown by its address (`resolvedTarget`), the
 * one the operator may not see included, never by its id. The bundle is empty, so every string
 * renders as its `url_redirects.<key>` placeholder.
 *
 * PR-5a shapes (T154 – T156): a former key kept by products or blog is a row of its own origin
 * (`product`, `blog`) with the health `kept_by_owner` and an id that is no rule's, so it is neither
 * selectable nor a link, whatever the origin filter says.
 *
 * T067 (designer review): six columns — the redirect type heads the new address, the last hit
 * sits under the hits; the bulk delete asks through the kit dialog and every bulk action returns
 * focus to the results; the pressed bulk button says it is busy.
 */

const MODULE = 'url_redirects';
const k = (key: string): string => `${MODULE}.${key}`;
const SELECT_PAGE = 'core.common.rowSelection.selectAll';

const CHANNEL_A = '00000000-0000-4000-8000-0000000000c1';
const CHANNEL_B = '00000000-0000-4000-8000-0000000000c2';
const RULE_1 = '00000000-0000-4000-8000-0000000000a1';
const RULE_2 = '00000000-0000-4000-8000-0000000000a2';
const RULE_3 = '00000000-0000-4000-8000-0000000000a3';
const HIDDEN_PRODUCT = '00000000-0000-4000-8000-0000000000f9';
const VISIBLE_PRODUCT = '00000000-0000-4000-8000-0000000000f1';
const FORMER_KEY_ROW = '3f0c9a7e-5b21-8c4d-9e6f-0a1b2c3d4e5f';

function rule(overrides: Partial<UrlRedirectRule>): UrlRedirectRule {
  return {
    id: RULE_1,
    salesChannelId: CHANNEL_A,
    languageCode: null,
    matchType: 'exact',
    source: '/old-drill.html',
    sourceDisplay: '/old-drill.html',
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: 301,
    target: { kind: 'path', path: '/drills' },
    enabled: true,
    note: null,
    origin: 'manual',
    tier: 'public',
    importId: null,
    hitCount: 12,
    lastHitAt: '2026-12-10T10:00:00.000Z',
    version: 1,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    health: 'in_force',
    ...overrides,
  };
}

/** A former key products keep, as `GET /rules?origin=product` lists it (admin-api.md §1, T155). */
function formerKey(overrides: Partial<UrlRedirectRule> = {}): UrlRedirectRule {
  return rule({
    id: FORMER_KEY_ROW,
    origin: 'product',
    source: '/p/old-product-key',
    sourceDisplay: '/p/old-product-key',
    applies: 'if_not_found',
    statusCode: 308,
    target: { kind: 'entity', entityType: 'product', entityId: VISIBLE_PRODUCT },
    resolvedTarget: [{ languageCode: 'en', location: '/en/p/cordless-drill' }],
    tier: 'none',
    health: 'kept_by_owner',
    hitCount: 0,
    lastHitAt: null,
    ...overrides,
  });
}

const ROWS: UrlRedirectRule[] = [
  rule({ id: RULE_1 }),
  rule({
    id: RULE_2,
    source: '/restricted',
    sourceDisplay: '/restricted',
    target: { kind: 'entity', entityType: 'product', entityId: HIDDEN_PRODUCT },
    // The operator may not see this product: no `targetLabel`, its address all the same (T156).
    resolvedTarget: [{ languageCode: 'en', location: '/en/p/secret-drill' }],
    tier: 'lazy',
    health: 'in_force_lazy',
  }),
  rule({
    id: RULE_3,
    source: '/drill',
    sourceDisplay: '/drill',
    target: { kind: 'entity', entityType: 'product', entityId: VISIBLE_PRODUCT },
    resolvedTarget: [
      { languageCode: 'en', location: '/en/p/cordless-drill' },
      { languageCode: 'pl', location: '/pl/p/wiertarka' },
    ],
    statusCode: 410 as UrlRedirectRule['statusCode'],
    health: 'disabled',
    enabled: false,
  }),
];

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string; body?: unknown }>,
  rows: [] as unknown[],
  /** What `POST /rules/bulk/validate` answers; `null` makes it fail. */
  removalWarnings: [] as null | unknown[],
  refuseBulk: null as null | { status: number; code: string; details?: Record<string, unknown> },
  holdBulk: null as null | Promise<void>,
  channelsFail: false,
  /** Rule pages answered in order, one per request, before `rows` is used (the capped scans of admin-api.md §1). */
  pages: [] as Array<{ data: unknown[]; nextCursor: string | null }>,
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (url.startsWith('/api/v1/admin/url-redirects/rules')) {
          const page = state.pages.shift();
          return page ?? { data: state.rows, nextCursor: null };
        }
        if (url.startsWith('/api/v1/admin/url-redirects/channels')) {
          if (state.channelsFail) throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          return {
            data: [
              { salesChannelId: CHANNEL_A, code: 'retail', name: { en: 'Retail shop', pl: 'Sklep detaliczny' } },
              { salesChannelId: CHANNEL_B, code: 'wholesale', name: { en: 'Wholesale', pl: 'Hurt' } },
            ],
          };
        }
        if (url.startsWith('/api/v1/admin/sales-channels/')) return { languages: ['en', 'pl'] };
        if (url.startsWith('/api/v1/admin/sales-channels')) {
          return { items: [{ id: CHANNEL_A, code: 'retail', defaultLanguage: 'en' }], page: 1, pageSize: 100, total: 1 };
        }
        return { data: null };
      },
      post: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'POST', url, body });
        if (url.endsWith('/rules/bulk/validate')) {
          if (state.removalWarnings === null) throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          return { data: { warnings: state.removalWarnings } };
        }
        if (url.endsWith('/rules/bulk') && state.holdBulk) await state.holdBulk;
        if (url.endsWith('/rules/bulk') && state.refuseBulk) {
          const r = state.refuseBulk;
          state.refuseBulk = null;
          throw new actual.ApiError(r.status, { error: { code: r.code, message: 'Refused.', details: r.details } } as never);
        }
        if (url.endsWith('/rules/bulk')) return { data: { affected: (body as { ids: string[] }).ids.length } };
        return { data: null };
      },
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { RulesList } = await import('../../../../packages/modules/url_redirects/src/admin/pages/RulesList');

const WRITE = ['url_redirects:read', 'url_redirects:write'];

/** The address the list is at, as the browser would show it. */
function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function render(permissions: readonly string[] = WRITE, entry: InitialEntry = '/url-redirects') {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[entry]}>
        <RulesList />
        <LocationProbe />
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    {},
  );
}

const ruleGets = (): string[] => state.calls.filter((c) => c.method === 'GET' && c.url.includes('/url-redirects/rules')).map((c) => c.url);
const lastRuleQuery = (): URLSearchParams => new URLSearchParams(ruleGets().at(-1)?.split('?')[1] ?? '');
const rowOf = (text: string): HTMLElement => screen.getByText(text).closest('tr') as HTMLElement;

async function openMoreFilters(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: /common\.listToolbar\.moreFilters/ }));
}

describe('RulesList (T064)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.removalWarnings = [];
    state.calls.length = 0;
    state.rows = ROWS;
    state.refuseBulk = null;
    state.holdBulk = null;
    state.channelsFail = false;
    state.pages = [];
  });
  afterEach(() => cleanup());

  it('follows the cursor of an empty capped page on its own until a page holds a match', async () => {
    state.pages = [
      { data: [], nextCursor: 'c1' },
      { data: [ROWS[0]], nextCursor: null },
    ];
    render(WRITE, '/url-redirects?health=loop');
    await screen.findByText('/old-drill.html');
    expect(ruleGets()).toHaveLength(2);
    expect(lastRuleQuery().get('cursor')).toBe('c1');
    expect(screen.queryByText(k('list.empty.filtered'))).not.toBeInTheDocument();
  });

  it('offers to search further, not "no results", once the automatic follow-ups run out', async () => {
    state.pages = Array.from({ length: 21 }, (_, index) => ({ data: [], nextCursor: `c${index + 1}` }));
    render(WRITE, '/url-redirects?health=loop');
    const further = await screen.findByRole('button', { name: k('list.scan.further') });
    expect(screen.getByText(k('list.scan.notice'))).toBeInTheDocument();
    expect(screen.queryByText(k('list.empty.filtered'))).not.toBeInTheDocument();
    expect(ruleGets()).toHaveLength(21);

    state.pages = [{ data: [ROWS[0]], nextCursor: null }];
    fireEvent.click(further);
    await screen.findByText('/old-drill.html');
    expect(lastRuleQuery().get('cursor')).toBe('c21');
    expect(screen.queryByRole('button', { name: k('list.scan.further') })).not.toBeInTheDocument();
  });

  it('lists the rules in the kit table with redirect type, health and tier from the enum labels', async () => {
    render();
    await screen.findByText('/old-drill.html');
    const first = rowOf('/old-drill.html');
    expect(within(first).getByText(k('statusCode.short.301'))).toBeInTheDocument();
    expect(within(first).getByText(k('health.in_force'))).toBeInTheDocument();
    expect(within(first).getByText('12')).toBeInTheDocument();
    const lazy = rowOf('/restricted');
    expect(within(lazy).getByText(k('health.in_force_lazy'))).toBeInTheDocument();
    expect(within(rowOf('/drill')).getByText(k('health.disabled'))).toBeInTheDocument();
  });

  it('names the redirects a dropped one loops with, or says it leads to itself (#3280)', async () => {
    state.rows = [
      rule({ health: 'dropped_loop', tier: 'none', loopWith: [{ id: RULE_2, source: '/drills', languageCode: null }, { id: RULE_3, source: '/tools', languageCode: 'de' }] }),
      rule({ id: RULE_2, sourceDisplay: '/self', health: 'dropped_loop', tier: 'none', loopWith: [] }),
    ];
    render();
    await screen.findByText('/self');
    expect(rowOf('/old-drill.html').textContent).toContain(`${k('loop.with')} /drills, /tools (German)`);
    expect(within(rowOf('/self')).getByText(k('loop.self'))).toBeInTheDocument();
  });

  it('says what to do with a rule that can never redirect (#3689)', async () => {
    state.rows = [rule({ health: 'source_protected', tier: 'none' }), rule({ id: RULE_2, sourceDisplay: '/fine' })];
    render();
    await screen.findByText('/fine');
    expect(within(rowOf('/old-drill.html')).getByText(k('health.source_protected'))).toBeInTheDocument();
    expect(within(rowOf('/old-drill.html')).getByText(k('health.source_protected.hint'))).toBeInTheDocument();
    expect(within(rowOf('/fine')).queryByText(k('health.source_protected.hint'))).toBeNull();
  });

  it('shows an entity target by its address, the one the operator may not see included, never by its id', async () => {
    state.rows = [
      ROWS[1],
      rule({
        id: RULE_3,
        source: '/drill',
        sourceDisplay: '/drill',
        target: { kind: 'entity', entityType: 'product', entityId: VISIBLE_PRODUCT },
        resolvedTarget: [
          { languageCode: 'en', location: '/en/p/cordless-drill' },
          { languageCode: 'pl', location: '/pl/p/wiertarka' },
        ],
      }),
      rule({
        id: RULE_1,
        source: '/gone-product',
        sourceDisplay: '/gone-product',
        target: { kind: 'entity', entityType: 'landing_page', entityId: HIDDEN_PRODUCT },
        resolvedTarget: [{ languageCode: null, location: null }],
        health: 'target_missing',
      }),
    ];
    render();
    await screen.findByText('/restricted');
    const hidden = rowOf('/restricted');
    expect(within(hidden).getByText(k('entityType.product'))).toBeInTheDocument();
    expect(within(hidden).getByText('/en/p/secret-drill')).toBeInTheDocument();
    expect(hidden.textContent).not.toContain(HIDDEN_PRODUCT);
    expect(within(hidden).queryByText(k('target.hidden'))).toBeNull();
    const visible = rowOf('/drill');
    expect(within(visible).getByText('/en/p/cordless-drill')).toBeInTheDocument();
    expect(within(visible).getByText('/pl/p/wiertarka')).toBeInTheDocument();
    expect(visible.textContent).not.toContain(VISIBLE_PRODUCT);
    // A type with no label of its own is named as registered; an entity with no address says so.
    const missing = rowOf('/gone-product');
    expect(within(missing).getByText('landing_page')).toBeInTheDocument();
    expect(within(missing).getByText(k('target.noAddress'))).toBeInTheDocument();
    expect(missing.textContent).not.toContain(HIDDEN_PRODUCT);
  });

  it('names an entity target by the name its owner gives (targetLabel, T159) above its address, and a hidden one by its address only', async () => {
    state.rows = [
      ROWS[1],
      rule({
        id: RULE_3,
        source: '/drill',
        sourceDisplay: '/drill',
        target: { kind: 'entity', entityType: 'product', entityId: VISIBLE_PRODUCT },
        targetLabel: 'Cordless drill 18 V',
        resolvedTarget: [{ languageCode: 'en', location: '/en/p/cordless-drill' }],
      }),
      formerKey({ targetLabel: 'Cordless drill 18 V' }),
    ];
    render();
    await screen.findByText('/drill');
    const named = rowOf('/drill');
    const name = within(named).getByText('Cordless drill 18 V');
    const address = within(named).getByText('/en/p/cordless-drill');
    expect(name.compareDocumentPosition(address) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(rowOf('/p/old-product-key')).getByText('Cordless drill 18 V')).toBeInTheDocument();
    const hidden = rowOf('/restricted');
    expect(within(hidden).queryByText('Cordless drill 18 V')).toBeNull();
    expect(within(hidden).getByText('/en/p/secret-drill')).toBeInTheDocument();
  });

  it('asks the API with every filter of GET /rules', async () => {
    render();
    await screen.findByText('/old-drill.html');
    fireEvent.change(screen.getByLabelText(k('list.filter.channel')), { target: { value: CHANNEL_B } });
    await waitFor(() => expect(lastRuleQuery().get('channelId')).toBe(CHANNEL_B));
    fireEvent.change(screen.getByLabelText(k('list.filter.channel')), { target: { value: 'all' } });
    await waitFor(() => expect(lastRuleQuery().get('channelId')).toBe('all'));
    fireEvent.change(screen.getByLabelText(k('list.filter.origin')), { target: { value: 'import' } });
    await waitFor(() => expect(lastRuleQuery().get('origin')).toBe('import'));
    fireEvent.change(screen.getByLabelText(k('list.search')), { target: { value: 'drill' } });
    await waitFor(() => expect(lastRuleQuery().get('q')).toBe('drill'));

    await openMoreFilters();
    fireEvent.change(screen.getByLabelText(k('list.filter.matchType')), { target: { value: 'pattern' } });
    await waitFor(() => expect(lastRuleQuery().get('matchType')).toBe('pattern'));
    fireEvent.change(screen.getByLabelText(k('list.filter.statusCode')), { target: { value: '410' } });
    await waitFor(() => expect(lastRuleQuery().get('statusCode')).toBe('410'));
    fireEvent.change(screen.getByLabelText(k('list.filter.enabled')), { target: { value: 'false' } });
    await waitFor(() => expect(lastRuleQuery().get('enabled')).toBe('false'));
    fireEvent.change(screen.getByLabelText(k('list.filter.health')), { target: { value: 'target_missing' } });
    await waitFor(() => expect(lastRuleQuery().get('health')).toBe('target_missing'));
    fireEvent.change(screen.getByLabelText(k('list.filter.language')), { target: { value: 'pl' } });
    await waitFor(() => expect(lastRuleQuery().get('languageCode')).toBe('pl'));
    const query = lastRuleQuery();
    expect(query.get('channelId')).toBe('all');
    expect(query.get('origin')).toBe('import');
  });

  it('sorts by hits and by last hit, most first', async () => {
    render();
    await screen.findByText('/old-drill.html');
    fireEvent.change(screen.getByLabelText(k('list.sort.label')), { target: { value: 'hits' } });
    await waitFor(() => expect(lastRuleQuery().get('sort')).toBe('hits'));
    expect(lastRuleQuery().get('order')).toBe('desc');
    fireEvent.change(screen.getByLabelText(k('list.sort.label')), { target: { value: 'lastHitAt' } });
    await waitFor(() => expect(lastRuleQuery().get('sort')).toBe('lastHitAt'));
    expect(lastRuleQuery().get('order')).toBe('desc');
  });

  it('offers the product and blog former keys as a read-only origin, whose rows cannot be selected or opened', async () => {
    render();
    await screen.findByText('/old-drill.html');
    const origin = screen.getByLabelText(k('list.filter.origin'));
    const group = within(origin).getByRole('group', { name: k('origin.group.keptByOwners') });
    expect(within(group).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual(['product', 'blog']);
    state.rows = [formerKey()];
    fireEvent.change(origin, { target: { value: 'product' } });
    await waitFor(() => expect(lastRuleQuery().get('origin')).toBe('product'));
    const row = await screen.findByText('/p/old-product-key').then((cell) => cell.closest('tr') as HTMLElement);
    expect(within(row).queryByRole('checkbox')).toBeNull();
    expect(within(row).queryByRole('link')).toBeNull();
    expect(within(row).getByText(k('health.kept_by_owner'))).toBeInTheDocument();
    expect(within(row).getByText('/en/p/cordless-drill')).toBeInTheDocument();
    expect(screen.getByText(k('list.readOnlyOrigin'))).toBeInTheDocument();
  });

  it('keeps a row of an owner origin read-only by its own origin, not by the filter', async () => {
    state.rows = [rule({ id: RULE_1 }), formerKey({ origin: 'blog', source: '/blog/old-post', sourceDisplay: '/blog/old-post' })];
    render();
    await screen.findByText('/old-drill.html');
    const former = rowOf('/blog/old-post');
    expect(within(former).queryByRole('checkbox')).toBeNull();
    expect(within(former).queryByRole('link')).toBeNull();
    expect(screen.getByRole('link', { name: '/old-drill.html' })).toHaveAttribute('href', `/url-redirects/${RULE_1}`);
    // Selecting the page selects the rules only; a former key's id is no rule's and never reaches a bulk action.
    fireEvent.click(screen.getByRole('checkbox', { name: SELECT_PAGE }));
    fireEvent.click(within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k('bulk.enable') }));
    await waitFor(() => expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))).toHaveLength(1));
    expect(state.calls.find((c) => c.url.endsWith('/rules/bulk'))?.body).toEqual({ ids: [RULE_1], action: 'enable' });
  });

  // Issue #3869 — cards have no header, so the page's box stands in the bar above them.
  it("on a phone holds the page's box above the cards, and a bulk action takes what it ticked", async () => {
    setMobileViewport(true);
    state.rows = [rule({ id: RULE_1 }), formerKey({ origin: 'blog', source: '/blog/old-post', sourceDisplay: '/blog/old-post' })];
    render();
    await screen.findByText('/old-drill.html');
    const page = screen.getByRole('checkbox', { name: SELECT_PAGE });
    expect(page.closest('.b2b-responsive-card')).toBeNull();
    expect(screen.queryByRole('button', { name: k('bulk.enable') })).toBeNull();
    fireEvent.click(page);
    fireEvent.click(screen.getByRole('button', { name: k('bulk.enable') }));
    await waitFor(() => expect(state.calls.find((c) => c.url.endsWith('/rules/bulk'))?.body).toEqual({ ids: [RULE_1], action: 'enable' }));
  });

  it('offers every health value as a filter, the former keys\' one included', async () => {
    render();
    await screen.findByText('/old-drill.html');
    await openMoreFilters();
    const health = screen.getByLabelText(k('list.filter.health'));
    const values = within(health).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(values).toEqual(['', ...URL_REDIRECT_HEALTH]);
  });

  it('opens a rule from its source', async () => {
    render();
    await screen.findByText('/old-drill.html');
    expect(within(rowOf('/old-drill.html')).getByRole('link', { name: '/old-drill.html' })).toHaveAttribute('href', `/url-redirects/${RULE_1}`);
  });

  it('enables, disables and deletes the selected rules in one request each; the delete asks first', async () => {
    render();
    await screen.findByText('/old-drill.html');
    fireEvent.click(within(rowOf('/old-drill.html')).getByRole('checkbox'));
    fireEvent.click(within(rowOf('/drill')).getByRole('checkbox'));
    const bar = screen.getByTestId('url-redirects-bulk-bar');
    // The answer of the action before clears the selection.
    const selectAgain = async (): Promise<void> => {
      await waitFor(() => expect(within(rowOf('/old-drill.html')).getByRole('checkbox')).not.toBeChecked());
      fireEvent.click(within(rowOf('/old-drill.html')).getByRole('checkbox'));
    };

    fireEvent.click(within(bar).getByRole('button', { name: k('bulk.enable') }));
    await waitFor(() => expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))).toHaveLength(1));
    expect(state.calls.find((c) => c.url.endsWith('/rules/bulk'))?.body).toEqual({ ids: [RULE_1, RULE_3], action: 'enable' });

    await selectAgain();
    fireEvent.click(within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k('bulk.disable') }));
    await waitFor(() => expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))).toHaveLength(2));
    expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))[1]?.body).toEqual({ ids: [RULE_1], action: 'disable' });

    await selectAgain();
    fireEvent.click(within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k('bulk.delete') }));
    const dialog = await screen.findByRole('dialog');
    expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))).toHaveLength(2);
    expect(within(dialog).getByText(k('bulkDelete.confirm'))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: k('bulk.delete') }));
    await waitFor(() => expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))).toHaveLength(3));
    expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))[2]?.body).toEqual({ ids: [RULE_1], action: 'delete' });
  });

  describe('what a removal would leave behind (T140)', () => {
    const left = (source: string) => ({ code: 'KEEP_REMAINDER_CHAIN_LEFT', details: { ruleId: RULE_2, chain: [RULE_2, RULE_3], source } });
    const bulkCalls = () => state.calls.filter((c) => c.url.endsWith('/rules/bulk'));
    const press = async (action: 'disable' | 'delete') => {
      render();
      await screen.findByText('/old-drill.html');
      fireEvent.click(within(rowOf('/old-drill.html')).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k(`bulk.${action}`) }));
    };

    it('says it in the question of a delete, which can still be confirmed', async () => {
      state.removalWarnings = [left('/a')];
      await press('delete');
      const dialog = await screen.findByRole('dialog');
      expect(state.calls.find((c) => c.url.endsWith('/rules/bulk/validate'))?.body).toEqual({ ids: [RULE_1], action: 'delete' });
      expect(within(dialog).getByText(k('bulkDelete.confirm'))).toBeInTheDocument();
      expect(within(dialog).getByText(k('warnings.KEEP_REMAINDER_CHAIN_LEFT'))).toBeInTheDocument();
      expect(within(dialog).queryByText(k('removal.more'))).toBeNull();
      fireEvent.click(within(dialog).getByRole('button', { name: k('bulk.delete') }));
      await waitFor(() => expect(bulkCalls()).toHaveLength(1));
    });

    it('spells out three and counts the rest', async () => {
      state.removalWarnings = ['/a', '/b', '/c', '/d', '/e'].map(left);
      await press('delete');
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getAllByText(k('warnings.KEEP_REMAINDER_CHAIN_LEFT'))).toHaveLength(3);
      expect(within(dialog).getByText(k('removal.more'))).toBeInTheDocument();
    });

    it('asks before switching off only when something is left, and does nothing on Cancel', async () => {
      state.removalWarnings = [left('/a')];
      await press('disable');
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(k('bulk.disableConfirm'))).toBeInTheDocument();
      expect(within(dialog).getByText(k('warnings.KEEP_REMAINDER_CHAIN_LEFT'))).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: /common\.action\.cancel/ }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(bulkCalls()).toHaveLength(0);
      const button = within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k('bulk.disable') });
      fireEvent.click(button);
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: k('bulk.disable') }));
      await waitFor(() => expect(bulkCalls().map((c) => c.body)).toEqual([{ ids: [RULE_1], action: 'disable' }]));
    });

    it('a check that fails blocks neither: the delete says it was not checked, the switch-off runs', async () => {
      state.removalWarnings = null;
      await press('delete');
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(k('removal.notChecked'))).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: /common\.action\.cancel/ }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      fireEvent.click(within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k('bulk.disable') }));
      await waitFor(() => expect(bulkCalls().map((c) => c.body)).toEqual([{ ids: [RULE_1], action: 'disable' }]));
    });
  });

  it('says why a bulk action was refused', async () => {
    render();
    await screen.findByText('/old-drill.html');
    state.refuseBulk = {
      status: 409,
      code: 'URL_REDIRECT_LOOP',
      details: { ruleIds: [RULE_1, RULE_2], sources: [{ source: '/a', languageCode: 'de' }, { source: '/b', languageCode: null }], sourceList: '/a (de), /b' },
    };
    fireEvent.click(within(rowOf('/old-drill.html')).getByRole('checkbox'));
    fireEvent.click(within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k('bulk.disable') }));
    expect(await screen.findByText(k('errors.URL_REDIRECT_LOOP'))).toBeInTheDocument();
  });

  it('offers no selection and no New to an operator who may only read', async () => {
    render(['url_redirects:read']);
    await screen.findByText('/old-drill.html');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('link', { name: k('list.new') })).toBeNull();
  });

  it('links the channel status screen from its section tabs', async () => {
    render();
    await screen.findByText('/old-drill.html');
    expect(screen.getByRole('tab', { name: k('tabs.status') })).toHaveAttribute('href', '/url-redirects/status');
  });

  describe('designer review (T067)', () => {
    const resultsRegion = (): HTMLElement => screen.getByRole('table').closest('[tabindex="-1"]') as HTMLElement;
    const bulkBar = (): HTMLElement => screen.getByTestId('url-redirects-bulk-bar');

    it('S2: draws six columns, the redirect type over the new address and the last hit under the hits', async () => {
      state.rows = [rule({ id: RULE_1, hitCount: 12345 }), ROWS[2]];
      render();
      await screen.findByText('/old-drill.html');
      const headers = screen.getAllByRole('columnheader');
      expect(headers).toHaveLength(6);
      expect(headers.map((h) => h.textContent)).not.toContain(k('list.column.status'));
      expect(headers.map((h) => h.textContent)).not.toContain(k('list.column.lastHit'));
      const first = rowOf('/old-drill.html');
      expect(within(first).getByText(k('statusCode.short.301'))).toBeInTheDocument();
      expect(within(first).getByText('/drills')).toBeInTheDocument();
      expect(within(first).getByText('12,345')).toBeInTheDocument();
      expect(within(first).getByTestId('last-hit').textContent).not.toBe('');
      const gone = rowOf('/drill');
      expect(within(gone).getByText(k('statusCode.short.410'))).toBeInTheDocument();
      expect(within(gone).queryByText(k('target.gone'))).toBeNull();
    });

    it('shows the match type under the old address only when it is not exact', async () => {
      state.rows = [rule({ id: RULE_1 }), rule({ id: RULE_2, matchType: 'prefix', source: '/shop', sourceDisplay: '/shop' })];
      render();
      await screen.findByText('/old-drill.html');
      expect(within(rowOf('/old-drill.html')).queryByText(k('matchType.exact'))).toBeNull();
      expect(within(rowOf('/shop')).getByText(k('matchType.prefix'))).toBeInTheDocument();
    });

    it('names a channel it cannot read as unknown, never by its id', async () => {
      state.channelsFail = true;
      render();
      await screen.findByText('/old-drill.html');
      const row = rowOf('/old-drill.html');
      expect(within(row).getByText(k('channel.unknown'))).toBeInTheDocument();
      expect(row.textContent).not.toContain(CHANNEL_A);
    });

    it('M3: returns focus to the results once a bulk enable is done', async () => {
      render();
      await screen.findByText('/old-drill.html');
      fireEvent.click(within(rowOf('/old-drill.html')).getByRole('checkbox'));
      fireEvent.click(within(bulkBar()).getByRole('button', { name: k('bulk.enable') }));
      expect(await screen.findByText(k('bulk.done.enable'))).toBeInTheDocument();
      await waitFor(() => expect(resultsRegion()).toHaveFocus());
    });

    it('M3: deletes through the kit dialog, says a refusal inside it, and returns focus to the results', async () => {
      render();
      await screen.findByText('/old-drill.html');
      state.refuseBulk = {
        status: 409,
        code: 'URL_REDIRECT_LOOP',
        details: { ruleIds: [RULE_1], sources: [{ source: '/a', languageCode: null }], sourceList: '/a' },
      };
      fireEvent.click(within(rowOf('/old-drill.html')).getByRole('checkbox'));
      fireEvent.click(within(bulkBar()).getByRole('button', { name: k('bulk.delete') }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: k('bulk.delete') }));
      expect(await within(dialog).findByText(k('errors.URL_REDIRECT_LOOP'))).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: k('bulk.delete') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))).toHaveLength(2);
      expect(await screen.findByText(k('bulkDelete.done'))).toBeInTheDocument();
      await waitFor(() => expect(resultsRegion()).toHaveFocus());
    });

    it('S14: marks the pressed bulk button busy and changes its label while it runs', async () => {
      let release: () => void = () => undefined;
      state.holdBulk = new Promise<void>((done) => {
        release = done;
      });
      render();
      await screen.findByText('/old-drill.html');
      fireEvent.click(within(rowOf('/old-drill.html')).getByRole('checkbox'));
      const disable = within(bulkBar()).getByRole('button', { name: k('bulk.disable') });
      fireEvent.click(disable);
      await waitFor(() => expect(disable).toHaveAttribute('aria-busy', 'true'));
      expect(disable.textContent).not.toContain(k('bulk.disable'));
      expect(within(bulkBar()).getByRole('button', { name: k('bulk.enable') })).not.toHaveAttribute('aria-busy');
      state.holdBulk = null;
      release();
      expect(await screen.findByText(k('bulk.done.disable'))).toBeInTheDocument();
    });
  
    it('S3: names the tier only for a rule served to some signed-in buyers, in a short label', async () => {
      render();
      await screen.findByText('/old-drill.html');
      const first = rowOf('/old-drill.html');
      expect(within(first).queryByText(k('tier.public'))).toBeNull();
      const lazy = rowOf('/restricted');
      expect(within(lazy).getByText(k('list.tier.lazy'))).toBeInTheDocument();
      expect(within(lazy).queryByText(k('tier.lazy'))).toBeNull();
    });

    it('S4: reads the filters, the search and the sort from the address', async () => {
      render(WRITE, `/url-redirects?channelId=${CHANNEL_B}&origin=import&statusCode=410&q=drill&sort=hits`);
      await waitFor(() => expect(ruleGets()).not.toHaveLength(0));
      const query = new URLSearchParams(ruleGets()[0]?.split('?')[1] ?? '');
      expect(query.get('channelId')).toBe(CHANNEL_B);
      expect(query.get('origin')).toBe('import');
      expect(query.get('statusCode')).toBe('410');
      expect(query.get('q')).toBe('drill');
      expect(query.get('sort')).toBe('hits');
      expect(screen.getByLabelText(k('list.search'))).toHaveValue('drill');
      expect(screen.getByLabelText(k('list.sort.label'))).toHaveValue('hits');
    });

    it('S4: writes a changed filter and sort to the address, and the way back into each rule link', async () => {
      render();
      await screen.findByText('/old-drill.html');
      fireEvent.change(screen.getByLabelText(k('list.filter.origin')), { target: { value: 'import' } });
      fireEvent.change(screen.getByLabelText(k('list.sort.label')), { target: { value: 'hits' } });
      await waitFor(() => {
        const search = new URLSearchParams(screen.getByTestId('location').textContent?.split('?')[1] ?? '');
        expect(search.get('origin')).toBe('import');
        expect(search.get('sort')).toBe('hits');
      });
      await waitFor(() => expect(lastRuleQuery().get('sort')).toBe('hits'));
      const href = within(rowOf('/old-drill.html')).getByRole('link', { name: '/old-drill.html' }).getAttribute('href') ?? '';
      const returnTo = new URLSearchParams(href.split('?')[1] ?? '').get('returnTo') ?? '';
      expect(href.startsWith(`/url-redirects/${RULE_1}?`)).toBe(true);
      expect(returnTo.startsWith('/url-redirects?')).toBe(true);
      expect(new URLSearchParams(returnTo.split('?')[1]).get('origin')).toBe('import');
    });

    it('S4: says what the form saved or deleted, handed over with the navigation', async () => {
      render(WRITE, { pathname: '/url-redirects', state: { urlRedirectNotice: { kind: 'saved', source: '/old-drill.html' } } });
      expect(await screen.findByText(k('form.saved'))).toBeInTheDocument();
      cleanup();
      render(WRITE, { pathname: '/url-redirects', state: { urlRedirectNotice: { kind: 'deleted', source: '/gone' } } });
      expect(await screen.findByText(k('form.deleted'))).toBeInTheDocument();
    });
  });

  describe('the faults of issue #3214', () => {
    it('names a channel by its name, in the filter and in the row', async () => {
      render();
      await screen.findAllByText('Retail shop');
      const filter = screen.getByRole('combobox', { name: k('list.filter.channel') });
      expect([...(filter as HTMLSelectElement).options].map((option) => option.textContent).slice(2)).toEqual(['Retail shop', 'Wholesale']);
      expect(within(screen.getByRole('table')).getAllByText('Retail shop')).toHaveLength(ROWS.length);
      expect(screen.queryByText('retail')).toBeNull();
    });

    it("shows the channel on a rule's card on a phone", async () => {
      setMobileViewport(true);
      render();
      const link = await screen.findByRole('link', { name: '/old-drill.html' });
      const card = link.closest<HTMLElement>('.b2b-responsive-card')!;
      await within(card).findByText(/Retail shop/);
      expect(card.textContent).toContain(`${k('list.column.channel')}: Retail shop`);
    });

    it('says in the empty search box what it searches', async () => {
      render();
      const search = await screen.findByRole('searchbox', { name: k('list.search') });
      expect(search.getAttribute('placeholder')).toBe(k('list.search'));
    });
  });
});
