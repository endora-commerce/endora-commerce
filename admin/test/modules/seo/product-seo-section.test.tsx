import { StrictMode, type ReactElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { scopedValueChangesSchema, type ScopeRef, type ScopedFieldView, type ScopedWriteOp } from '@endora-commerce/contracts';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import seoEn from '../../../../packages/modules/seo/i18n/en.json';
import seoPl from '../../../../packages/modules/seo/i18n/pl.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * Feature 174 (T124; US10 #1–#3, FR-090…FR-093, `contracts/editor-ui.md` §5) — `seo`'s
 * `ProductSeoSection` in the product editor's `product.editor.seo` zone: the five SEO fields at
 * the editor scope with their source (`GET /api/v1/admin/seo/meta/product/:id`), an empty
 * field showing the derived value it falls back to, every change staged through the host's
 * `onStage` (the host's one Save writes it), read-only without `catalog:write`, and nothing
 * while `seo` is off.
 */

const get = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (...a: unknown[]) => get(...a), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const seo = await import('../../../../packages/modules/seo/src/admin/index');

const PRODUCT_ID = '11111111-1111-4111-8111-111111111170';
const CH = '00000000-0000-4000-8000-00000000c0a1';
const AT_CL: ScopeRef = { level: 'channel_language', channelId: CH, languageCode: 'pl-PL' };
const REGISTRY = [{ moduleId: 'seo', contributions: seo.contributions }];

function field(value: string | null, over: Partial<ScopedFieldView<string>> = {}): ScopedFieldView<string> {
  return { value, source: 'inherited_global', levels: ['G', 'C', 'CL'], supportedHere: true, required: false, ...over };
}

const READ = {
  data: {
    scope: AT_CL,
    scoped: {
      title: field('Wiertarka | Sklep', { source: 'set', ownValue: 'Wiertarka | Sklep' }),
      description: field(null, { source: 'absent' }),
      ogTitle: field(null, { source: 'absent' }),
      ogDescription: field(null, { source: 'absent' }),
      ogImageUrl: field(null, { source: 'absent' }),
    },
    resolved: {
      title: 'Wiertarka | Sklep',
      description: 'Derived drill description',
      openGraph: { title: 'Wiertarka | Sklep', description: 'Derived drill description', image: null },
      source: 'override',
      locale: 'pl-PL',
    },
    sources: {},
  },
};

function wrap(
  options: { permissions?: readonly string[]; seo?: boolean; language?: 'en' | 'pl'; readOnly?: boolean; version?: string; staged?: ReadonlyMap<string, ScopedWriteOp<string>>; onStage?: (f: string, op: ScopedWriteOp<string> | undefined) => void } = {},
): ReactElement {
  const language = options.language ?? 'en';
  const bundle = (language === 'en' ? seoEn : seoPl) as Record<string, string>;
  return (
    <StrictMode>
      <MemoryRouter>
        <AppLanguageContext.Provider value={{ language, setLanguage: (): void => undefined }}>
          <TranslationProvider language={language} initialBundle={{ seo: bundle, ...shippedCoreBundle(language) }}>
            {withSession(
              <AdminZone
                name="product.editor.seo"
                props={{
                  productId: PRODUCT_ID,
                  scope: AT_CL,
                  scopeLabel: 'Retail PL × Polish',
                  parentScopeLabel: 'Retail PL',
                  view: null,
                  staged: options.staged ?? new Map(),
                  onStage: options.onStage ?? ((): void => undefined),
                  readOnly: options.readOnly ?? false,
                  errors: {},
                  version: options.version ?? '1',
                }}
              />,
              {
                session: adminSession({ permissions: options.permissions ?? ['catalog:read', 'catalog:write'] }),
                presence: options.seo === false ? modulePresence({ absent: ['seo'] }) : modulePresence({ present: ['seo'] }),
                contributions: REGISTRY,
              },
            )}
          </TranslationProvider>
        </AppLanguageContext.Provider>
      </MemoryRouter>
    </StrictMode>
  );
}

/**
 * The section's chunk, loaded before any test waits on the DOM (issue #1416).
 *
 * `AdminZone` renders a contribution through `React.lazy` with a `null` fallback, so until the
 * chunk arrives the body is an empty `<div />`. Under vitest that chunk is vite-node transforming
 * the section's module graph on demand, a cost the browser does not have; on a loaded runner it
 * took longer than the first test's whole `findBy*` budget, which then failed on an empty body.
 * Awaiting the contribution's own factory puts the module in the cache the lazy component
 * imports from, so every wait below covers the section's render and its read, and nothing else.
 */
beforeAll(async () => {
  const zones = (seo.contributions.zones ?? []).filter((z) => z.zone === 'product.editor.seo');
  await Promise.all(zones.map((z) => z.component()));
});

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue(READ);
});
afterEach(() => cleanup());

describe('ProductSeoSection (feature 174, US10)', () => {
  it('is the product.editor.seo member, readable with catalog:read; the 163 link is gone', () => {
    const zones = (seo.contributions.zones ?? []).filter((z) => z.zone === 'product.editor.seo');
    expect(zones).toHaveLength(1);
    expect(zones[0]!.requiredPermission).toBe('catalog:read');
  });

  it('#1 reads the SEO fields at the editor scope and shows each with its source', async () => {
    render(wrap());
    const title = await screen.findByLabelText(seoEn['productSeo.field.title']);
    expect(get).toHaveBeenCalledWith(`/api/v1/admin/seo/meta/product/${PRODUCT_ID}?channelId=${CH}&languageCode=pl-PL`);
    expect(title).toHaveValue('Wiertarka | Sklep');
    // An own value is marked by the "Overridden" badge; no "Set at this scope" line repeats it (#1508).
    expect(title.closest('[data-field]')).toHaveTextContent('Overridden');
    expect(title).not.toHaveAccessibleDescription(expect.stringContaining('Set at this scope'));
    expect(screen.getByLabelText(seoEn['productSeo.field.description'])).toHaveAccessibleDescription(
      expect.stringContaining('Derived drill description'),
    );
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('reads again when the host\'s version moves (a Save or a copy), not on every render', async () => {
    const view = render(wrap({ version: '1' }));
    await screen.findByLabelText(seoEn['productSeo.field.title']);
    const reads = get.mock.calls.length;
    view.rerender(wrap({ version: '1' }));
    expect(get.mock.calls.length).toBe(reads);
    view.rerender(wrap({ version: '2' }));
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads));
  });

  it('#2 a change is staged through the host, never saved by the section', async () => {
    const onStage = vi.fn();
    render(wrap({ onStage }));
    fireEvent.change(await screen.findByLabelText(seoEn['productSeo.field.title']), { target: { value: 'Nowy' } });
    expect(onStage).toHaveBeenCalledWith('title', { op: 'set', value: 'Nowy' });
  });

  describe('the image address', () => {
    const PROBLEM = expect.stringContaining(seoEn['metaScope.problem.ogImageUrl']);
    const staged = (value: string): ReadonlyMap<string, ScopedWriteOp<string>> => new Map([['ogImageUrl', { op: 'set', value }]]);

    it.each([
      ['leaving the field', (el: HTMLElement): boolean => fireEvent.blur(el)],
      ['Enter', (el: HTMLElement): boolean => fireEvent.keyDown(el, { key: 'Enter' })],
    ])('a wrong one is named on %s, not while it is typed', async (_how, finish) => {
      const view = render(wrap());
      const image = await screen.findByLabelText(seoEn['productSeo.field.ogImageUrl']);
      fireEvent.change(image, { target: { value: 'h' } });
      view.rerender(wrap({ staged: staged('h') }));
      expect(image).not.toHaveAccessibleDescription(PROBLEM);
      finish(image);
      expect(image).toHaveAccessibleDescription(PROBLEM);
      expect(image).toHaveAttribute('aria-invalid', 'true');
    });

    it('takes what the product save takes: an http(s) address or a path in the shop', async () => {
      const view = render(wrap({ staged: staged('zly') }));
      const image = await screen.findByLabelText(seoEn['productSeo.field.ogImageUrl']);
      for (const [value, accepted] of [
        ['zly', false],
        ['//cdn.example.com/a.png', false],
        ['/media/a.png', true],
        ['https://cdn.example.com/a.png', true],
      ] as const) {
        view.rerender(wrap({ staged: staged(value) }));
        expect(image.getAttribute('aria-invalid') === null, value).toBe(accepted);
        expect(scopedValueChangesSchema.safeParse({ seo: { ogImageUrl: value } }).success, value).toBe(accepted);
      }
    });
  });

  it('takes in each field exactly as many characters as the product save accepts', async () => {
    render(wrap());
    for (const [field, value] of [['title'], ['description'], ['ogTitle'], ['ogDescription'], ['ogImageUrl', '/']] as const) {
      const { maxLength } = (await screen.findByLabelText(seoEn[`productSeo.field.${field}`])) as HTMLInputElement;
      const accepts = (length: number): boolean =>
        scopedValueChangesSchema.safeParse({ seo: { [field]: (value ?? '').padEnd(length, 'x') } }).success;
      expect([maxLength > 0, accepts(maxLength), accepts(maxLength + 1)], field).toEqual([true, true, false]);
    }
  });

  it('read-only: no checkbox and read-only controls', async () => {
    render(wrap({ readOnly: true }));
    expect(await screen.findByLabelText(seoEn['productSeo.field.title'])).toHaveAttribute('readonly');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('#3 renders nothing and reads nothing while seo is off', async () => {
    const { container } = render(wrap({ seo: false }));
    await waitFor(() => expect(container.textContent).toBe(''));
    expect(get).not.toHaveBeenCalled();
  });

  it('a failed read shows an error with Retry', async () => {
    get.mockRejectedValue(new Error('offline'));
    render(wrap());
    const retry = await screen.findByRole('button', { name: seoEn['productSeo.retry'] });
    get.mockResolvedValue(READ);
    fireEvent.click(retry);
    expect(await screen.findByLabelText(seoEn['productSeo.field.title'])).toHaveValue('Wiertarka | Sklep');
  });

  it('repeats no tab name: the search-result fields and the sharing fields are two h2 sections (#1490, CAT-11)', async () => {
    render(wrap());
    await screen.findByLabelText(seoEn['productSeo.field.title']);
    const headings = screen.getAllByRole('heading');
    expect(headings.map((h) => [h.tagName, h.textContent])).toEqual([
      ['H2', seoEn['productSeo.search.title']],
      ['H2', seoEn['productSeo.social.title']],
    ]);
    const search = screen.getByRole('region', { name: seoEn['productSeo.search.title'] });
    expect(within(search).getByLabelText(seoEn['productSeo.field.title'])).toBeTruthy();
    expect(within(search).getByLabelText(seoEn['productSeo.field.description'])).toBeTruthy();
    const social = screen.getByRole('region', { name: seoEn['productSeo.social.title'] });
    for (const field of ['ogTitle', 'ogDescription', 'ogImageUrl'] as const) {
      expect(within(social).getByLabelText(seoEn[`productSeo.field.${field}`])).toBeTruthy();
    }
  });

  it('renders in Polish and has no axe violations', async () => {
    const { container } = render(wrap({ language: 'pl' }));
    await screen.findByLabelText(seoPl['productSeo.field.title']);
    await expectNoAxeViolations(container);
  });
});
