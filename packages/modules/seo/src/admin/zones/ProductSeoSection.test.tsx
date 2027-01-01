// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { ScopeRef, ScopedFieldView, ScopedWriteOp, SeoDirectiveStatus } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * `specs/220-page-robots-canonical/` T036 (FR-001, FR-004, FR-006, FR-007; `directives-api.md` §3) —
 * the product editor's SEO tab gains an *Indexing* group: the robots directive and the canonical page
 * at the editor scope, staged through `onStage` and saved with the product; the noindex warning from
 * the staged and in-force values; the canonical's own checks before staging (a §1 problem, the
 * product itself) shown inline; an unfinished canonical choice staged as nothing; where the canonical
 * applies, per channel and language; read-only without write.
 */

const PRODUCT = '33333333-3333-4333-8333-333333333301';
const RETAIL = '11111111-1111-4111-8111-111111111101';
const TARGET = '22222222-2222-4222-8222-222222222201';
const TARGET_NAME = 'Drill 1-pack';

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
    useAuth: () => ({ hasPermission: () => true }),
    useModulePresence: () => ({ isPresent: () => true }),
  };
});

const { ProductSeoSection } = await import('./ProductSeoSection.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

function tr(key: string, values: Record<string, string> = {}, bundle: Record<string, string> = enBundle): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing seo key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => values[name] ?? `{${name}}`);
}

const view = (value: string | null, source: ScopedFieldView<string>['source']): ScopedFieldView<string> =>
  ({ value, source, levels: ['G', 'C', 'CL'], supportedHere: true, required: false }) as ScopedFieldView<string>;

const META = { title: view(null, 'absent'), description: view(null, 'absent'), ogTitle: view(null, 'absent'), ogDescription: view(null, 'absent'), ogImageUrl: view(null, 'absent') };
const NAME = 'Drill';
const RESOLVED = { title: NAME, description: '', openGraph: { title: NAME, description: '', image: null } };

const GLOBAL_LABEL = 'All sales channels';
const CHANNEL_LABEL = 'Retail';
const GLOBAL: ScopeRef = { level: 'global' };
const CHANNEL: ScopeRef = { level: 'channel', channelId: RETAIL };

function statusOf(canonical: SeoDirectiveStatus['canonical']): SeoDirectiveStatus[] {
  return [{ channelId: RETAIL, languageCode: 'pl-PL', canonical, excluded: canonical.state === 'active', isHome: false }];
}

interface Directives {
  robots: ScopedFieldView<string>;
  canonical: ScopedFieldView<string>;
  status: SeoDirectiveStatus[];
}

function serve(directives: Directives | null): void {
  getSpy.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/admin/seo/meta/product/')) {
      return {
        data: {
          scope: GLOBAL,
          scoped: META,
          resolved: RESOLVED,
          ...(directives ? { directives: { scoped: { robots: directives.robots, canonical: directives.canonical }, status: directives.status } } : {}),
        },
      };
    }
    if (url.startsWith('/api/v1/admin/sales-channels')) {
      return { items: [{ id: RETAIL, code: 'retail', name: { 'en-US': 'Retail' } }], total: 1, page: 1, pageSize: 100 };
    }
    if (url === `/api/v1/admin/catalog/products/${TARGET}`) {
      return { data: { id: TARGET, sku: 'D-1', name: TARGET_NAME, status: 'active', type: 'simple' } };
    }
    if (url === '/api/v1/admin/catalog/categories') {
      return { data: [{ id: TARGET, name: { 'en-US': TARGET_NAME }, slug: 'drills', parentId: null }] };
    }
    return { data: [], nextCursor: null };
  });
}

interface RenderOptions {
  scope?: ScopeRef;
  staged?: Map<string, ScopedWriteOp<string>>;
  readOnly?: boolean;
  errors?: Record<string, string>;
  version?: string;
  language?: 'en' | 'pl';
}

function props(onStage: (field: string, op: ScopedWriteOp<string> | undefined) => void, options: RenderOptions = {}) {
  return {
    productId: PRODUCT,
    scope: options.scope ?? CHANNEL,
    scopeLabel: options.scope?.level === 'global' ? GLOBAL_LABEL : CHANNEL_LABEL,
    parentScopeLabel: options.scope?.level === 'global' ? null : GLOBAL_LABEL,
    view: null,
    staged: options.staged ?? new Map<string, ScopedWriteOp<string>>(),
    onStage,
    readOnly: options.readOnly ?? false,
    errors: options.errors ?? {},
    version: options.version ?? '1',
  };
}

function renderSection(onStage = vi.fn(), options: RenderOptions = {}) {
  const language = options.language ?? 'en';
  const result = render(
    <TranslationProvider language={language} initialBundle={{ seo: language === 'pl' ? plBundle : enBundle }}>
      <ProductSeoSection {...props(onStage, options)} />
    </TranslationProvider>,
  );
  const rerender = (next: RenderOptions) =>
    result.rerender(
      <TranslationProvider language={language} initialBundle={{ seo: language === 'pl' ? plBundle : enBundle }}>
        <ProductSeoSection {...props(onStage, next)} />
      </TranslationProvider>,
    );
  return { ...result, onStage, rerender };
}

async function group(): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { name: tr('directives.productTab.title') });
  return heading.closest('section') ?? (heading.parentElement as HTMLElement);
}

beforeEach(() => {
  getSpy.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('ProductSeoSection — Indexing (220 T036)', () => {
  it('shows the robots directive and the canonical page with where they come from, and where it applies', async () => {
    serve({
      robots: view('NOINDEX, FOLLOW', 'inherited_global'),
      canonical: view(`product:${TARGET}`, 'set'),
      status: statusOf({ state: 'inactive', reason: 'target_unavailable', target: { entityType: 'product', entityId: TARGET } }),
    });
    renderSection();
    const indexing = await group();
    const robots = within(indexing).getByLabelText(tr('directives.robots.label')) as HTMLSelectElement;
    // Not set here: the value in force comes from all sales channels, and says which it is.
    expect(robots.value).toBe('');
    expect(within(indexing).getByText(tr('directives.source.inherited_global'))).toBeTruthy();
    expect(within(indexing).getByText(tr('directives.productTab.inForce', { value: tr('directives.robots.choice.noindexFollow') }))).toBeTruthy();
    expect((within(indexing).getByLabelText(tr('directives.canonical.kind.label')) as HTMLSelectElement).value).toBe('product');
    const item = await within(indexing).findByText(/Retail · pl-PL/);
    expect(item.closest('li')!.textContent).toContain(
      tr('directives.status.inactiveReason', { reason: tr('directives.reason.target_unavailable') }),
    );
  });

  it('stages a robots choice, and Not set as inherit over an own value', async () => {
    serve({ robots: view('NOINDEX, FOLLOW', 'set'), canonical: view(null, 'absent'), status: [] });
    const { onStage } = renderSection();
    const robots = within(await group()).getByLabelText(tr('directives.robots.label'));
    await userEvent.selectOptions(robots, tr('directives.robots.choice.indexNofollow'));
    expect(onStage).toHaveBeenLastCalledWith('robots', { op: 'set', value: 'INDEX, NOFOLLOW' });
    await userEvent.selectOptions(robots, tr('directives.robots.choice.inherit'));
    expect(onStage).toHaveBeenLastCalledWith('robots', { op: 'inherit' });
  });

  it('at Global, where nothing is inherited, Not set stages the neutral value and says so', async () => {
    serve({ robots: view('NOINDEX, FOLLOW', 'set'), canonical: view('/pl/c/x', 'set'), status: [] });
    const { onStage } = renderSection(vi.fn(), { scope: GLOBAL });
    const indexing = await group();
    expect(within(indexing).getByText(tr('directives.productTab.globalNeutral'))).toBeTruthy();
    await userEvent.selectOptions(within(indexing).getByLabelText(tr('directives.robots.label')), tr('directives.robots.choice.inherit'));
    expect(onStage).toHaveBeenLastCalledWith('robots', { op: 'set', value: 'INDEX, FOLLOW' });
    await userEvent.selectOptions(within(indexing).getByLabelText(tr('directives.canonical.kind.label')), tr('directives.canonical.kind.inherit'));
    expect(onStage).toHaveBeenLastCalledWith('canonical', { op: 'set', value: 'self' });
    expect(onStage).not.toHaveBeenCalledWith(expect.anything(), { op: 'inherit' });
  });

  it('stages a canonical path, and never an unfinished choice over the stored one', async () => {
    serve({ robots: view(null, 'absent'), canonical: view(`product:${TARGET}`, 'set'), status: [] });
    const { onStage } = renderSection();
    const indexing = await group();
    const kind = within(indexing).getByLabelText(tr('directives.canonical.kind.label'));
    await userEvent.selectOptions(kind, tr('directives.canonical.kind.category'));
    expect(onStage).not.toHaveBeenCalledWith('canonical', { op: 'inherit' });
    await userEvent.selectOptions(kind, tr('directives.canonical.kind.path'));
    await userEvent.type(within(indexing).getByLabelText(tr('directives.canonical.path.label')), '/pl/c/x');
    expect(onStage).toHaveBeenLastCalledWith('canonical', { op: 'set', value: '/pl/c/x' });
    expect(onStage).not.toHaveBeenCalledWith('canonical', { op: 'inherit' });
  });

  it('checks a canonical before staging it: its problem shows inline and nothing is staged', async () => {
    serve({ robots: view(null, 'absent'), canonical: view(null, 'absent'), status: [] });
    const { onStage } = renderSection();
    const indexing = await group();
    await userEvent.selectOptions(within(indexing).getByLabelText(tr('directives.canonical.kind.label')), tr('directives.canonical.kind.path'));
    await userEvent.type(within(indexing).getByLabelText(tr('directives.canonical.path.label')), '/pl/c/x?a');
    expect(within(indexing).getByText(tr('directives.problem.has_query'))).toBeTruthy();
    expect(onStage).not.toHaveBeenCalledWith('canonical', expect.objectContaining({ op: 'set', value: '/pl/c/x?a' }));
  });

  it('refuses the product itself inline', async () => {
    serve({ robots: view(null, 'absent'), canonical: view(null, 'absent'), status: [] });
    renderSection(vi.fn(), { staged: new Map([['canonical', { op: 'set', value: `product:${PRODUCT}` }]]) });
    expect(within(await group()).getByText(tr('directives.problem.target_self'))).toBeTruthy();
  });

  it('warns when the page is noindex and names a canonical page, from staged and in-force values', async () => {
    serve({ robots: view(null, 'absent'), canonical: view('/pl/c/x', 'inherited_channel'), status: [] });
    const { rerender } = renderSection();
    const indexing = await group();
    expect(within(indexing).queryByText(tr('directives.warning.noindexCanonical'))).toBeNull();
    rerender({ staged: new Map([['robots', { op: 'set', value: 'NOINDEX, NOFOLLOW' }]]) });
    expect(await within(indexing).findByText(tr('directives.warning.noindexCanonical'))).toBeTruthy();
  });

  it('shows the save refusal of a directive on its own field', async () => {
    serve({ robots: view(null, 'absent'), canonical: view(null, 'absent'), status: [] });
    renderSection(vi.fn(), { errors: { canonical: 'The chosen page no longer exists.', robots: 'Not a robots value.' } });
    const indexing = await group();
    for (const [label, message] of [
      ['directives.canonical.kind.label', 'The chosen page no longer exists.'],
      // A refused robots choice says what to do, not the server's wording.
      ['directives.robots.label', tr('directives.problem.robots_invalid')],
    ] as const) {
      const control = within(indexing).getByLabelText(tr(label));
      expect(control.getAttribute('aria-invalid')).toBe('true');
      const described = control.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent);
      expect(described.join(' ')).toContain(message);
    }
    expect(within(indexing).queryByText('Not a robots value.')).toBeNull();
  });

  it('lets a screen reader hear where each value comes from and what is in force', async () => {
    serve({ robots: view('NOINDEX, FOLLOW', 'inherited_global'), canonical: view('/pl/c/x', 'inherited_channel'), status: [] });
    renderSection();
    const indexing = await group();
    const describedText = (label: string): string =>
      within(indexing)
        .getByLabelText(tr(label))
        .getAttribute('aria-describedby')!
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' | ');
    const robots = describedText('directives.robots.label');
    expect(robots).toContain(tr('directives.source.inherited_global'));
    expect(robots).toContain(tr('directives.productTab.inForce', { value: tr('directives.robots.choice.noindexFollow') }));
    const canonical = describedText('directives.canonical.kind.label');
    expect(canonical).toContain(tr('directives.source.inherited_channel'));
    expect(canonical).toContain(tr('directives.productTab.inForce', { value: '/pl/c/x' }));
  });

  it('says the status list shows the saved settings while a directive is staged', async () => {
    serve({ robots: view(null, 'absent'), canonical: view(null, 'absent'), status: statusOf({ state: 'none' }) });
    const { rerender } = renderSection();
    const indexing = await group();
    expect(within(indexing).queryByText(tr('directives.status.unsaved'))).toBeNull();
    rerender({ staged: new Map([['robots', { op: 'set', value: 'NOINDEX, FOLLOW' }]]) });
    expect(await within(indexing).findByText(tr('directives.status.unsaved'))).toBeTruthy();
  });

  it('shows where the canonical comes from, and names the status list by its heading', async () => {
    serve({ robots: view(null, 'absent'), canonical: view('/pl/c/x', 'inherited_global'), status: statusOf({ state: 'none' }) });
    renderSection();
    const indexing = await group();
    expect(within(indexing).getByText(tr('directives.source.inherited_global'))).toBeTruthy();
    const region = await within(indexing).findByRole('region', { name: tr('directives.status.title') });
    expect(region.hasAttribute('aria-label')).toBe(false);
  });

  it('is read-only without write', async () => {
    serve({ robots: view('NOINDEX, FOLLOW', 'set'), canonical: view('/pl/c/x', 'set'), status: [] });
    renderSection(vi.fn(), { readOnly: true });
    const indexing = await group();
    expect((within(indexing).getByLabelText(tr('directives.robots.label')) as HTMLSelectElement).disabled).toBe(true);
    expect((within(indexing).getByLabelText(tr('directives.canonical.kind.label')) as HTMLSelectElement).disabled).toBe(true);
  });

  it('shows the values of a new scope after the scope changes', async () => {
    serve({ robots: view(null, 'absent'), canonical: view('/pl/c/one', 'set'), status: [] });
    const { rerender } = renderSection();
    expect((within(await group()).getByLabelText(tr('directives.canonical.path.label')) as HTMLInputElement).value).toBe('/pl/c/one');
    serve({ robots: view(null, 'absent'), canonical: view('/pl/c/two', 'set'), status: [] });
    rerender({ scope: { level: 'channel_language', channelId: RETAIL, languageCode: 'pl-PL' } });
    expect(await screen.findByDisplayValue('/pl/c/two')).toBeTruthy();
  });

  it('shows no Indexing group for a backend that does not report the directives', async () => {
    serve(null);
    renderSection();
    await screen.findByLabelText(tr('productSeo.field.title'));
    expect(screen.queryByRole('heading', { name: tr('directives.productTab.title') })).toBeNull();
  });

  it.each(['product', 'category'] as const)('names the chosen %s in force here, not only its kind', async (entityType) => {
    serve({ robots: view(null, 'absent'), canonical: view(`${entityType}:${TARGET}`, 'inherited_channel'), status: [] });
    renderSection();
    const indexing = await group();
    const named = tr('directives.canonical.named', { type: tr(`entityType.${entityType}`), name: TARGET_NAME });
    expect(await within(indexing).findByText(tr('directives.productTab.inForce', { value: named }))).toBeTruthy();
  });

  it('shows no channel id while the channel names load', async () => {
    serve({ robots: view(null, 'absent'), canonical: view('/pl/c/x', 'set'), status: statusOf({ state: 'active', path: '/pl/c/x', verified: false, target: null }) });
    const answered = getSpy.getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    getSpy.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/v1/admin/sales-channels')) await held;
      return answered(url);
    });
    renderSection();
    const indexing = await group();
    expect(indexing.textContent).not.toContain(RETAIL);
    const busy = indexing.querySelector('[aria-busy="true"]');
    expect(busy).not.toBeNull();
    expect(busy!.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1);
    release();
    expect(await within(indexing).findByText(/Retail · pl-PL/)).toBeTruthy();
  });

  it('names the page a stored path resolves to (T029, #2931)', async () => {
    serve({
      robots: view(null, 'absent'),
      canonical: view('/pl/c/x', 'set'),
      status: statusOf({ state: 'active', path: '/pl/c/x', verified: true, target: { entityType: 'category', entityId: TARGET } }),
    });
    renderSection();
    expect(await screen.findByText(tr('directives.status.resolvesTo', { type: tr('entityType.category'), name: TARGET_NAME }))).toBeTruthy();
  });

  it('has no axe violations, in Polish too', async () => {
    serve({
      robots: view('NOINDEX, FOLLOW', 'set'),
      canonical: view('/pl/c/x', 'set'),
      status: statusOf({ state: 'active', path: '/pl/c/x', verified: false, target: null }),
    });
    const { container } = renderSection(vi.fn(), { language: 'pl' });
    await screen.findByRole('heading', { name: tr('directives.productTab.title', {}, plBundle) });
    await screen.findByText(/Retail · pl-PL/);
    const result = await axe.run(container, { rules: { region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});
