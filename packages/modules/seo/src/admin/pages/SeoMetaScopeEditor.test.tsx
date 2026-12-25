// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { SeoDirectiveStatus } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * `specs/220-page-robots-canonical/` T040 (FR-004, FR-006, FR-007, FR-018; `contracts/directives-api.md`
 * §2) — the SEO screen's editor of a category or CMS page gains an *Indexing* section per language:
 * the robots directive and the canonical page as stored on the language row, saved with the row's
 * metadata by the existing `PUT` (`robots` / `canonical`); a refused canonical
 * (`422 SEO_CANONICAL_INVALID`) shows its specific reason beside the field; the noindex warning is
 * computed from the values shown; where the canonical applies, per channel and language, from the
 * `GET`'s `directives.status` (the home page flagged); read-only without `catalog:write`.
 *
 * A directive the operator did not change is not sent, so a metadata save never rewrites (or
 * re-validates) a stored canonical, and a directive save never loses the metadata.
 */

const getSpy = vi.fn();
const putSpy = vi.fn();
const deleteSpy = vi.fn();
const permissions = { write: true, channels: true };

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      patch: vi.fn(),
      put: (...args: unknown[]) => putSpy(...args),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
    useAuth: () => ({ hasPermission: (code: string) => (code === 'catalog:write' ? permissions.write : code !== 'sales_channels:read' || permissions.channels) }),
    useModulePresence: () => ({ isPresent: () => true }),
  };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { SeoMetaScopeEditor } = await import('./SeoMetaScopeEditor.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;
/** The `core` keys the editor reads (its metadata half predates the module bundle). */
const CORE = { 'seo.meta.saveOverride': 'Save override', 'seo.meta.saving': 'Saving…', 'seo.meta.field.title': 'Title' };

function tr(key: string, values: Record<string, string> = {}, bundle: Record<string, string> = enBundle): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing seo key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => values[name] ?? `{${name}}`);
}

const CATEGORY = '33333333-3333-4333-8333-333333333301';
const RETAIL = '11111111-1111-4111-8111-111111111101';
const TARGET = '22222222-2222-4222-8222-222222222201';
const OTHER_CHANNEL = '11111111-1111-4111-8111-111111111102';
const THIRD_CHANNEL = '11111111-1111-4111-8111-111111111103';
const UNREADABLE = '22222222-2222-4222-8222-222222222202';
const PRODUCT_URL = `/api/v1/admin/catalog/products/${TARGET}`;
const TITLE = 'Drills';
const NEW_TITLE = 'Cordless drills';
const NOINDEX_FOLLOW = 'NOINDEX, FOLLOW';
const NOINDEX_NOFOLLOW = 'NOINDEX, NOFOLLOW';
/** The server's own wording of a refused robots value: never shown. */
const SERVER_REFUSAL = 'robots: Invalid option';

interface Stored {
  title?: string | null;
  robots?: string | null;
  canonical?: string | null;
}

function statusOf(canonical: SeoDirectiveStatus['canonical'], isHome = false): SeoDirectiveStatus[] {
  return [{ channelId: RETAIL, languageCode: 'en-US', canonical, excluded: false, isHome }];
}

/** The meta `GET` per language: `null` = no row there. */
function serve(rows: Record<string, Stored | null>, status: SeoDirectiveStatus[] = statusOf({ state: 'none' })): void {
  getSpy.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/admin/seo/meta/')) {
      const locale = new URL(url, 'http://x').searchParams.get('locale') ?? 'en-US';
      const row = rows[locale] ?? null;
      return {
        data: {
          resolved: { title: TITLE, description: null, openGraph: { title: TITLE, description: null, image: null }, source: 'rule', locale },
          sources: {},
          override: row
            ? { title: row.title ?? null, description: null, ogTitle: null, ogDescription: null, ogImageUrl: null, robots: row.robots ?? null, canonical: row.canonical ?? null }
            : null,
          directives: { robots: row?.robots ?? null, canonical: row?.canonical ?? null, status },
        },
      };
    }
    if (url.startsWith('/api/v1/admin/sales-channels/retail')) return { languages: ['de-DE', 'en-US', 'pl-PL'] };
    if (url.startsWith('/api/v1/admin/sales-channels')) {
      return { items: [{ id: RETAIL, code: 'retail', name: { 'en-US': 'Retail' } }], total: 1, page: 1, pageSize: 100 };
    }
    return { data: [], nextCursor: null };
  });
}

function renderEditor(language: 'en' | 'pl' = 'en', entityType: 'category' | 'cms_page' = 'category') {
  return render(
    <TranslationProvider language={language} initialBundle={{ seo: language === 'pl' ? plBundle : enBundle, core: CORE }}>
      <SeoMetaScopeEditor entityType={entityType} entityId={CATEGORY} />
    </TranslationProvider>,
  );
}

async function section(bundle: Record<string, string> = enBundle): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { name: tr('directives.screen.title', {}, bundle) });
  const region = heading.closest('section');
  if (!region) throw new Error('the Indexing heading is not inside a section');
  return region;
}

function robotsSelect(region: HTMLElement, bundle: Record<string, string> = enBundle): HTMLSelectElement {
  return within(region).getByLabelText(tr('directives.robots.label', {}, bundle)) as HTMLSelectElement;
}

function canonicalKind(region: HTMLElement, bundle: Record<string, string> = enBundle): HTMLSelectElement {
  return within(region).getByLabelText(tr('directives.canonical.kind.label', {}, bundle)) as HTMLSelectElement;
}

function lastPutBody(): Record<string, unknown> {
  const call = putSpy.mock.calls.at(-1);
  if (!call) throw new Error('no PUT');
  return call[1] as Record<string, unknown>;
}

async function expectNoAxeViolations(container: HTMLElement): Promise<void> {
  const result = await axe.run(container, { rules: { region: { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

beforeEach(() => {
  getSpy.mockReset();
  putSpy.mockReset();
  deleteSpy.mockReset();
  putSpy.mockResolvedValue({ data: {} });
  deleteSpy.mockResolvedValue(undefined);
  permissions.write = true;
  permissions.channels = true;
});

afterEach(() => {
  cleanup();
});

describe('SeoMetaScopeEditor — Indexing section (220 T040)', () => {
  it('shows the stored robots directive and canonical page of the language row, and where it applies', async () => {
    serve(
      { 'en-US': { robots: NOINDEX_FOLLOW, canonical: `product:${TARGET}` } },
      statusOf({ state: 'inactive', reason: 'target_noindex', target: { entityType: 'product', entityId: TARGET } }),
    );
    renderEditor();
    const region = await section();
    expect(robotsSelect(region).value).toBe('NOINDEX, FOLLOW');
    // The screen edits one row: no badge repeats what the select shows.
    expect(within(region).queryByText(tr('directives.source.set'))).toBeNull();
    expect(canonicalKind(region).value).toBe('product');
    const item = await within(region).findByText(/Retail · en-US/);
    expect(item.closest('li')?.textContent).toContain(tr('directives.status.inactiveReason', { reason: tr('directives.reason.target_noindex') }));
  });

  it('saves a changed robots directive alone: unchanged metadata and an unchanged canonical are left out', async () => {
    serve({ 'en-US': { title: TITLE, canonical: `product:${TARGET}` } });
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    await user.selectOptions(robotsSelect(region), tr('directives.robots.choice.noindexFollow'));
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy.mock.calls[0]![0]).toBe(`/api/v1/admin/seo/meta/category/${CATEGORY}`);
    const body = lastPutBody();
    // Nothing else: an unchanged title sent back would undo a colleague's newer one.
    expect(body).toEqual({ locale: 'en-US', robots: NOINDEX_FOLLOW });
  });

  it('a metadata save sends no directive, so stored directives are kept', async () => {
    serve({ 'en-US': { title: TITLE, robots: NOINDEX_FOLLOW, canonical: '/en/c/power-tools' } });
    const user = userEvent.setup();
    renderEditor();
    await section();
    const title = screen.getByLabelText(CORE['seo.meta.field.title']);
    await user.clear(title);
    await user.type(title, NEW_TITLE);
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    const body = lastPutBody();
    expect(body).toEqual({ locale: 'en-US', title: NEW_TITLE });
  });

  it('a cleared text is sent as null', async () => {
    serve({ 'en-US': { title: TITLE } });
    const user = userEvent.setup();
    renderEditor();
    await section();
    await user.clear(screen.getByLabelText(CORE['seo.meta.field.title']));
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(lastPutBody()).toEqual({ locale: 'en-US', title: null });
  });

  it('a directive save leaves the metadata out and inherit sends null', async () => {
    serve({ 'en-US': { title: TITLE, robots: NOINDEX_FOLLOW, canonical: 'self' } });
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    await user.selectOptions(robotsSelect(region), tr('directives.robots.choice.inherit'));
    await user.selectOptions(canonicalKind(region), tr('directives.canonical.kind.inherit'));
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(lastPutBody()).toEqual({ locale: 'en-US', robots: null, canonical: null });
  });

  it('an unfinished canonical choice neither overwrites nor clears the stored value', async () => {
    serve({ 'en-US': { robots: 'INDEX, NOFOLLOW', canonical: `product:${TARGET}` } });
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    // A category with no page picked yet, then an empty path: nothing chosen.
    await user.selectOptions(canonicalKind(region), tr('directives.canonical.kind.category'));
    expect(within(region).getByText(tr('directives.canonical.pending'))).toBeTruthy();
    await user.selectOptions(canonicalKind(region), tr('directives.canonical.kind.path'));
    const note = within(region).getByText(tr('directives.canonical.pending'));
    const path = within(region).getByLabelText(tr('directives.canonical.path.label'));
    expect(path.getAttribute('aria-describedby')?.split(' ')).toContain(note.id);
    await user.selectOptions(robotsSelect(region), tr('directives.robots.choice.noindexNofollow'));
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    const body = lastPutBody();
    expect(body).toMatchObject({ robots: NOINDEX_NOFOLLOW });
    expect(body).not.toHaveProperty('canonical');
  });

  it('saves a typed path as written', async () => {
    serve({ 'en-US': null });
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    await user.selectOptions(canonicalKind(region), tr('directives.canonical.kind.path'));
    await user.type(within(region).getByLabelText(tr('directives.canonical.path.label')), '/en/c/power-tools');
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(lastPutBody()).toMatchObject({ canonical: '/en/c/power-tools' });
  });

  it.each([
    ['en', enBundle],
    ['pl', plBundle],
  ] as const)('shows the specific reason of a refused canonical beside the field (%s)', async (language, bundle) => {
    serve({ 'en-US': null });
    putSpy.mockRejectedValue(
      new ApiError(422, { error: { code: 'SEO_CANONICAL_INVALID', message: 'refused', details: { reason: 'target_missing' } } } as never),
    );
    const user = userEvent.setup();
    renderEditor(language);
    const region = await section(bundle);
    await user.selectOptions(canonicalKind(region, bundle), tr('directives.canonical.kind.path', {}, bundle));
    const path = within(region).getByLabelText(tr('directives.canonical.path.label', {}, bundle));
    await user.type(path, '/en/c/gone');
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    expect(await within(region).findByText(tr('directives.problem.target_missing', {}, bundle))).toBeTruthy();
    expect(path.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).queryByText(tr('directives.canonical.pending', {}, bundle))).toBeNull();
    // The screen says that nothing was saved, and the focus is on what to correct.
    const refused = tr('directives.screen.refused', {}, bundle);
    expect(screen.getByText(refused).closest('[role="status"][aria-live="polite"]')).not.toBeNull();
    expect(document.activeElement).toBe(path);
    // Refused again without a change: the focus comes back.
    const save = screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] });
    await user.click(save);
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.activeElement).toBe(path));
    // The typed path stays for correcting; the reason goes once it is changed.
    expect((path as HTMLInputElement).value).toBe('/en/c/gone');
    await user.type(path, 's');
    expect(within(region).queryByText(tr('directives.problem.target_missing', {}, bundle))).toBeNull();
    expect(screen.queryByText(refused)).toBeNull();
  });

  it('an unknown refusal reason is shown as refused, without a reason (@extensible)', async () => {
    serve({ 'en-US': { canonical: 'self' } });
    putSpy.mockRejectedValue(new ApiError(422, { error: { code: 'SEO_CANONICAL_INVALID', message: 'refused', details: { reason: 'later_reason' } } } as never));
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    await user.selectOptions(robotsSelect(region), tr('directives.robots.choice.indexNofollow'));
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    expect(await within(region).findByText(tr('directives.problem.unknown'))).toBeTruthy();
  });

  it('ties a refusal under This page to the kind select', async () => {
    serve({ 'en-US': { canonical: 'self' } });
    putSpy.mockRejectedValue(new ApiError(422, { error: { code: 'SEO_CANONICAL_INVALID', message: 'refused', details: { reason: 'target_missing' } } } as never));
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    await user.selectOptions(robotsSelect(region), tr('directives.robots.choice.indexNofollow'));
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    const message = await within(region).findByText(tr('directives.problem.target_missing'));
    const kind = canonicalKind(region);
    expect(kind.getAttribute('aria-invalid')).toBe('true');
    expect(kind.getAttribute('aria-describedby')).toContain(message.closest('[id]')?.id ?? 'missing');
  });

  it('shows no channel id while the channel names load: one placeholder row per status row, busy', async () => {
    const status = [
      ...statusOf({ state: 'active', path: '/en/c/a', verified: false, target: null }),
      { channelId: '11111111-1111-4111-8111-111111111102', languageCode: 'en-US', canonical: { state: 'none' as const }, excluded: false, isHome: false },
    ];
    serve({ 'en-US': { canonical: '/en/c/a' } }, status);
    const answered = getSpy.getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    getSpy.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/v1/admin/sales-channels')) await held;
      return answered(url);
    });
    renderEditor();
    const region = await section();
    expect(region.textContent).not.toContain(RETAIL);
    const busy = region.querySelector('[aria-busy="true"]');
    expect(busy).not.toBeNull();
    expect(busy!.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
    release();
    expect(await within(region).findByText(/Retail · en-US/)).toBeTruthy();
    expect(region.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('warns that the canonical page has no effect while the page is noindex', async () => {
    serve({ 'en-US': { canonical: `product:${TARGET}` } });
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    expect(within(region).queryByText(tr('directives.warning.noindexCanonical'))).toBeNull();
    await user.selectOptions(robotsSelect(region), tr('directives.robots.choice.noindexFollow'));
    expect(within(region).getByText(tr('directives.warning.noindexCanonical'))).toBeTruthy();
  });

  it('flags the CMS page chosen as home: its directives have no effect', async () => {
    serve({ 'en-US': { robots: NOINDEX_FOLLOW } }, statusOf({ state: 'none' }, true));
    renderEditor('en', 'cms_page');
    const region = await section();
    const notice = within(region).getByText(tr('directives.screen.home')).closest('[data-slot="alert"]');
    expect(notice).not.toBeNull();
    expect(notice!.querySelector('svg.lucide-house')).not.toBeNull();
    expect(await within(region).findByText(tr('directives.status.home'))).toBeTruthy();
  });

  it('says on which sales channels the CMS page is the home page when it is not on all of them', async () => {
    const other = { channelId: '11111111-1111-4111-8111-111111111102', languageCode: 'en-US', canonical: { state: 'none' as const }, excluded: false, isHome: false };
    serve({ 'en-US': { robots: NOINDEX_FOLLOW } }, [...statusOf({ state: 'none' }, true), other]);
    renderEditor('en', 'cms_page');
    const region = await section();
    expect(await within(region).findByText(tr('directives.screen.homeOn', { channels: 'Retail' }))).toBeTruthy();
    expect(within(region).queryByText(tr('directives.screen.home'))).toBeNull();
  });

  it('names the page a stored path resolves to', async () => {
    serve(
      { 'en-US': { canonical: '/en/p/drill' } },
      statusOf({ state: 'active', path: '/en/p/drill', verified: true, target: { entityType: 'product', entityId: TARGET } }),
    );
    renderEditor();
    const region = await section();
    expect(await within(region).findByText(tr('directives.status.resolvesToType', { type: tr('entityType.product') }))).toBeTruthy();
  });

  it('starts the canonical field again from the read after a save and on another language', async () => {
    const rows: Record<string, Stored | null> = { 'en-US': { canonical: '/en/c/a' }, 'pl-PL': { canonical: `category:${TARGET}` } };
    serve(rows);
    const user = userEvent.setup();
    renderEditor();
    let region = await section();
    const path = within(region).getByLabelText(tr('directives.canonical.path.label')) as HTMLInputElement;
    expect(path.value).toBe('/en/c/a');
    await user.clear(path);
    await user.type(path, '/en/c/b');
    putSpy.mockImplementation(async () => {
      rows['en-US'] = { canonical: '/en/c/b-saved' };
      return { data: {} };
    });
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    await waitFor(() => expect((within(region).getByLabelText(tr('directives.canonical.path.label')) as HTMLInputElement).value).toBe('/en/c/b-saved'));
    const listed = (): number => getSpy.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/admin/sales-channels')).length;
    const before = listed();
    await user.selectOptions(screen.getByLabelText(tr('metaScope.language')), 'pl-PL');
    region = await section();
    await waitFor(() => expect(canonicalKind(region).value).toBe('category'));
    // The channel names are read once, not again for every language.
    expect(listed()).toBe(before);
    expect(within(region).queryByLabelText(tr('directives.canonical.path.label'))).toBeNull();
  });

  it('counts a directive change as unsaved, and names the directives among what "use inherited" removes', async () => {
    serve({ 'en-US': { robots: NOINDEX_FOLLOW }, 'de-DE': null });
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    // A row whose metadata is all null is still a row: it can be removed.
    await user.click(screen.getByRole('button', { name: tr('metaScope.useInherited') }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(tr('directives.robots.label'));
    expect(dialog.textContent).toContain(tr('directives.canonical.kind.label'));
    await user.click(within(dialog).getByRole('button', { name: tr('metaScope.inherit.cancel') }));
    await user.selectOptions(robotsSelect(region), tr('directives.robots.choice.indexNofollow'));
    await user.selectOptions(screen.getByLabelText(tr('metaScope.language')), 'de-DE');
    expect(await screen.findByText(tr('metaScope.discard.title'))).toBeTruthy();
  });

  it('stacks the two directive fields, shows no source badge, and names the status list by its heading', async () => {
    serve({ 'en-US': { robots: NOINDEX_FOLLOW, canonical: '/en/c/a' } });
    renderEditor();
    const region = await section();
    // One column: a long choice and its hint are never cut off beside the other field.
    expect(robotsSelect(region).closest('[class*="grid-cols-2"]')).toBeNull();
    expect(canonicalKind(region).closest('[class*="grid-cols-2"]')).toBeNull();
    // Both directives are stored here, so a badge would read "Set here".
    expect(within(region).queryByText(tr('directives.source.set'))).toBeNull();
    const list = await within(region).findByRole('region', { name: tr('directives.status.title') });
    expect(list.hasAttribute('aria-label')).toBe(false);
  });

  it('says the status list shows the saved settings while the form has unsaved changes', async () => {
    serve({ 'en-US': { title: TITLE } });
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    expect(within(region).queryByText(tr('directives.status.unsaved'))).toBeNull();
    const title = screen.getByLabelText(CORE['seo.meta.field.title']);
    await user.type(title, 'x');
    expect(within(region).getByText(tr('directives.status.unsaved'))).toBeTruthy();
    await user.clear(title);
    await user.type(title, TITLE);
    expect(within(region).queryByText(tr('directives.status.unsaved'))).toBeNull();
    await user.selectOptions(robotsSelect(region), tr('directives.robots.choice.noindexFollow'));
    expect(within(region).getByText(tr('directives.status.unsaved'))).toBeTruthy();
  });

  it('ties a refused robots directive to the robots select', async () => {
    serve({ 'en-US': null });
    const refusal = tr('directives.problem.robots_invalid');
    putSpy.mockRejectedValue(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: SERVER_REFUSAL, details: [{ path: 'robots', issue: 'invalid_value' }] } } as never));
    const user = userEvent.setup();
    renderEditor();
    const region = await section();
    const robots = robotsSelect(region);
    await user.selectOptions(robots, tr('directives.robots.choice.noindexFollow'));
    await user.click(screen.getByRole('button', { name: CORE['seo.meta.saveOverride'] }));
    const message = await within(region).findByText(refusal);
    expect(robots.getAttribute('aria-invalid')).toBe('true');
    expect(robots.getAttribute('aria-describedby')).toContain(message.closest('[id]')?.id ?? 'missing');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(tr('directives.screen.refused'))).toBeTruthy();
    expect(document.activeElement).toBe(robots);
    // The server's own wording is not shown: the field says what to do.
    expect(screen.queryByText(SERVER_REFUSAL)).toBeNull();
    await user.selectOptions(robots, tr('directives.robots.choice.indexNofollow'));
    expect(within(region).queryByText(refusal)).toBeNull();
  });

  it('is read-only without catalog:write', async () => {
    permissions.write = false;
    serve({ 'en-US': { robots: NOINDEX_FOLLOW, canonical: '/en/c/a' } });
    renderEditor();
    const region = await section();
    expect(robotsSelect(region).disabled).toBe(true);
    expect(canonicalKind(region).disabled).toBe(true);
    expect((within(region).getByLabelText(tr('directives.canonical.path.label')) as HTMLInputElement).disabled).toBe(true);
    // One sentence for the whole editor (#2926); no field, Save or removal is left to try.
    expect(screen.getAllByText(tr('directives.screen.readOnly'))).toHaveLength(1);
    // The language alone stays open: it chooses what is shown.
    await waitFor(() => expect((screen.getByLabelText(tr('metaScope.language')) as HTMLSelectElement).disabled).toBe(false));
    expect(screen.queryAllByRole('textbox').filter((box) => !(box as HTMLInputElement).disabled)).toEqual([]);
    expect((screen.getByLabelText(CORE['seo.meta.field.title']) as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: CORE['seo.meta.saveOverride'] })).toBeNull();
    expect(screen.queryByRole('button', { name: tr('metaScope.useInherited') })).toBeNull();
  });

  it('shows an empty effective value as a dash (#2951)', async () => {
    serve({ 'en-US': null });
    const answer = getSpy.getMockImplementation()!;
    getSpy.mockImplementation(async (url: string) => {
      const res = await answer(url);
      if (url.startsWith('/api/v1/admin/seo/meta/')) {
        res.data.resolved = { ...res.data.resolved, description: '', openGraph: { title: TITLE, description: '', image: null } };
      }
      return res;
    });
    renderEditor();
    await section();
    const values = within(screen.getByRole('table')).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').at(-1)?.textContent);
    expect(values).toEqual([TITLE, '—', TITLE, '—', '—']);
  });

  it('names a channel by its code to an administrator who cannot list the channels, and asks for no list', async () => {
    permissions.channels = false;
    serve({ 'en-US': null }, statusOf({ state: 'none' }).map((element) => ({ ...element, channelCode: 'retail' })));
    renderEditor();
    expect((await within(await section()).findByRole('listitem')).textContent).toContain('retail · en-US');
    expect(getSpy.mock.calls.some(([url]) => String(url).startsWith('/api/v1/admin/sales-channels'))).toBe(false);
  });

  it('names the page a typed path leads to, and keeps its type when it cannot be read (#2931)', async () => {
    serve(
      { 'en-US': { canonical: '/en/p/drill' } },
      [
        ...statusOf({ state: 'active', path: '/en/p/drill', verified: true, target: { entityType: 'product', entityId: TARGET } }),
        { channelId: OTHER_CHANNEL, languageCode: 'en-US', canonical: { state: 'active', path: '/en/p/drill', verified: true, target: { entityType: 'product', entityId: TARGET } }, excluded: false, isHome: false },
        { channelId: THIRD_CHANNEL, languageCode: 'en-US', canonical: { state: 'active', path: '/en/p/drill', verified: true, target: { entityType: 'cms_page', entityId: UNREADABLE } }, excluded: false, isHome: false },
      ],
    );
    const answer = getSpy.getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    getSpy.mockImplementation(async (url: string) => {
      if (url === PRODUCT_URL) {
        await held;
        return { data: { name: 'Impact drill' } };
      }
      if (url.startsWith('/api/v1/admin/cms/pages/')) throw new Error('unreadable');
      return answer(url);
    });
    renderEditor();
    const region = await section();
    const type = tr('entityType.product');
    expect(await within(region).findAllByText(tr('directives.status.resolvesToType', { type }))).toHaveLength(2);
    release();
    expect(await within(region).findAllByText(tr('directives.status.resolvesTo', { type, name: 'Impact drill' }))).toHaveLength(2);
    expect(within(region).getByText(tr('directives.status.resolvesToType', { type: tr('entityType.cms_page') }))).toBeTruthy();
    expect(getSpy.mock.calls.filter(([url]) => url === PRODUCT_URL)).toHaveLength(1);
  });

  it.each([
    ['en', enBundle],
    ['pl', plBundle],
  ] as const)('has no axe violations with the warning and the status list (%s)', async (language, bundle) => {
    serve(
      { 'en-US': { robots: NOINDEX_FOLLOW, canonical: '/en/c/a' } },
      statusOf({ state: 'active', path: '/en/c/a', verified: false, target: null }),
    );
    const { container } = renderEditor(language);
    const region = await section(bundle);
    expect(within(region).getByText(tr('directives.warning.noindexCanonical', {}, bundle))).toBeTruthy();
    await within(region).findByText(/Retail · en-US/);
    await expectNoAxeViolations(container);
  });
});
