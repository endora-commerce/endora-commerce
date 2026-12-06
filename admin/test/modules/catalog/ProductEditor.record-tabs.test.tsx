import { StrictMode, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { recordTabComponent, zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { AdminModulePresenceResponse, CompletenessSummary, ScopeRef } from '@endora-commerce/contracts';
import catalogEn from '../../../../packages/modules/catalog/i18n/en.json';
import { adminSession, everyDeclaredModule, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import {
  CH_RETAIL,
  PRODUCT_ID,
  VALID_SCOPES,
  defaultRead,
  en,
  scopedField,
  scopedValuesResponse,
  setUpEditorApi,
} from './product-editor-harness';

/**
 * `product.editor.tabs` — the tabs other modules add to the product editor's strip
 * (`specs/197-universal-record-tabs/`, WP-3: RT10 – RT14, FR-007, FR-010 – FR-015, FR-020,
 * FR-027; User Stories 1 and 2).
 *
 * `catalog` enumerates the zone with `useRecordTabZone`, splices the contributed run after `seo`
 * (last), and selects a tab from `?tab=<id>` beside `?scope=`. It names no contributor: the
 * contributor here is a test-only module, `test_probe`, present only in this file.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

vi.mock('../../../../packages/modules/catalog/src/admin/components/ProductScopeOverview', () => ({
  ProductScopeOverview: (): string => 'scope overview stub',
}));

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const PROBE = 'test_probe';

interface ProbeProps {
  readonly productId: string;
  readonly productType: string;
  readonly scope: ScopeRef;
}

function ProbePanel({ productId, productType, scope }: ProbeProps): ReactNode {
  return <p>{`probe panel for ${productId} (${productType}) at ${scope.level}`}</p>;
}

const counter = vi.fn((_props: ProbeProps, _signal: AbortSignal) => Promise.resolve(3));
const countModule = vi.fn(() => Promise.resolve({ default: counter }));
const panelModule = vi.fn(() => Promise.resolve({ default: ProbePanel }));

function SeoStandIn(): ReactNode {
  return <p>seo stand-in</p>;
}

/** The test-only contributor's tabs, each behind a permission of its own. */
const PROBE_CONTRIBUTIONS: AdminContributions = {
  zones: [
    // Registered first but heavier: Warranty (100) is drawn before Logistics (200).
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'test_probe.logistics', labelKey: 'recordTab.logistics', countLabelKey: 'recordTab.countLabel' },
      count: countModule,
      weight: 200,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'test_probe.warranty', labelKey: 'recordTab.warranty' },
      weight: 100,
      requiredPermission: 'test_probe:read',
    }),
    // Narrowed with `match`: drawn on a configurable product only (FR-007, US2 scenario 4).
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'test_probe.matrix', labelKey: 'recordTab.matrix' },
      weight: 300,
      requiredPermission: 'test_probe:read',
      match: { productType: 'configurable' },
    }),
    // A host tab's id and a retired alias the host still redirects: never drawn.
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'details', labelKey: 'recordTab.reserved' },
      weight: 400,
      requiredPermission: 'test_probe:read',
    }),
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'attachments', labelKey: 'recordTab.reserved' },
      weight: 410,
      requiredPermission: 'test_probe:read',
    }),
    // A second contribution with Logistics' id: the earlier (lighter) one wins.
    recordTabComponent('product.editor.tabs', panelModule, {
      tab: { id: 'test_probe.logistics', labelKey: 'recordTab.duplicate' },
      weight: 500,
      requiredPermission: 'test_probe:read',
    }),
  ],
};

/** A stand-in for `seo`'s tab body, so the strip has its last host tab and the slot is visible. */
const SEO_STAND_IN: AdminContributions = {
  zones: [zoneComponent('product.editor.seo', () => Promise.resolve({ default: SeoStandIn }))],
};

const REGISTRY = [
  { moduleId: PROBE, contributions: PROBE_CONTRIBUTIONS },
  { moduleId: 'seo', contributions: SEO_STAND_IN },
];

const PROBE_BUNDLE = {
  'recordTab.logistics': 'Logistics',
  'recordTab.warranty': 'Warranty',
  'recordTab.matrix': 'Variant matrix',
  'recordTab.reserved': 'Reserved probe',
  'recordTab.duplicate': 'Duplicate probe',
  'recordTab.countLabel': '{label}, shipments: {count}',
};

function LocationProbe(): ReactElement {
  const location = useLocation();
  const type = useNavigationType();
  return (
    <>
      <output data-testid="location">{location.pathname + location.search}</output>
      <output data-testid="navigation">{type}</output>
      <output data-testid="state">{JSON.stringify(location.state)}</output>
    </>
  );
}

type Axis = 'platform' | 'operator';

/** The presence projection, with `test_probe` present, or off on one axis. */
function presence(off?: Axis): AdminModulePresenceResponse {
  const base = modulePresence({ present: [...everyDeclaredModule(), PROBE] });
  if (off === undefined) return base;
  return {
    ...base,
    modules: base.modules.map((row) =>
      row.id !== PROBE
        ? row
        : off === 'platform'
          ? { ...row, present: false, platformState: 'disabled', activated: true }
          : { ...row, present: false, platformState: 'installed', activated: false },
    ),
  };
}

function renderEditor(
  options: {
    query?: string;
    permissions?: readonly string[];
    off?: Axis;
    registry?: typeof REGISTRY | [];
    /** The navigation state the editor was opened with (`location.state`). */
    state?: unknown;
  } = {},
): void {
  render(
    <StrictMode>
      <TranslationProvider
        language="en"
        initialBundle={{ catalog: catalogEn as Record<string, string>, [PROBE]: PROBE_BUNDLE, ...shippedCoreBundle('en') }}
      >
        {withSession(
          <MemoryRouter
            initialEntries={[
              { pathname: `/catalog/products/${PRODUCT_ID}`, search: `?${options.query ?? 'scope=global'}`, state: options.state },
            ]}
          >
            <Routes>
              <Route
                path="/catalog/products/:id"
                element={
                  <>
                    <ProductEditor />
                    <LocationProbe />
                  </>
                }
              />
            </Routes>
          </MemoryRouter>,
          {
            session: adminSession({ permissions: options.permissions ?? ['catalog:read', 'catalog:write', 'test_probe:read'] }),
            presence: presence(options.off),
            contributions: options.registry ?? REGISTRY,
          },
        )}
      </TranslationProvider>
    </StrictMode>,
  );
}

/** Waits for the product read: its SKU line is in the header once `data` is set. */
async function loaded(): Promise<void> {
  await screen.findByText('SKU-1');
}

const tabs = (): HTMLElement[] => within(screen.getByRole('tablist')).getAllByRole('tab');
const tabNames = (): string[] => tabs().map((tab) => tab.textContent ?? '');
const selected = (): HTMLElement => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!;
const address = (): string => screen.getByTestId('location').textContent ?? '';
const search = (): URLSearchParams => new URLSearchParams(address().split('?')[1] ?? '');

function configurable(scope: ScopeRef): ReturnType<typeof defaultRead> {
  const read = defaultRead(scope);
  return { ...read, data: { ...read.data, product: { ...read.data.product, type: 'configurable' } } };
}

beforeEach(() => {
  setUpEditorApi();
  counter.mockClear();
  countModule.mockClear();
  panelModule.mockClear();
});
afterEach(() => cleanup());

describe('ProductEditor — the product.editor.tabs zone (spec 197 WP-3)', () => {
  it('splices the contributed run after SEO, ordered by weight, with its count and accessible name', async () => {
    renderEditor();
    await loaded();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    const names = tabNames();
    const seo = names.indexOf(en['productEditor.tab.seo']!);
    expect(seo).toBeGreaterThan(-1);
    // The run sits after the host's last tab, lighter first.
    expect(names.slice(seo + 1)).toEqual(['Warranty', 'Logistics 3']);
    expect(counter).toHaveBeenCalledWith(
      { productId: PRODUCT_ID, productType: 'simple', scope: { level: 'global' } },
      expect.any(AbortSignal),
    );
    // Nothing of a panel is fetched until its tab is opened.
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws neither a reserved id (a host tab, a retired alias) nor a duplicate id', async () => {
    renderEditor();
    await loaded();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    const names = tabNames();
    expect(names).not.toContain('Reserved probe');
    expect(names).not.toContain('Duplicate probe');
    expect(names.filter((name) => name === en['productEditor.tab.details'])).toHaveLength(1);
  });

  it('marks the contributed button and its panel with data-module', async () => {
    renderEditor({ query: 'scope=global&tab=test_probe.warranty' });
    await loaded();
    const button = await screen.findByRole('tab', { name: 'Warranty' });
    expect(button).toHaveAttribute('data-module', PROBE);
    const panel = screen.getByRole('tabpanel');
    const body = await within(panel).findByText(`probe panel for ${PRODUCT_ID} (simple) at global`);
    expect(body.closest('[data-module]')).toHaveAttribute('data-module', PROBE);
    // The host's own tabs carry none.
    expect(screen.getByRole('tab', { name: en['productEditor.tab.details']! })).not.toHaveAttribute('data-module');
  });

  it('opens a contributed tab on select, replacing the address and keeping ?scope=', async () => {
    renderEditor({ query: 'scope=global&tab=pricing' });
    await loaded();
    fireEvent.click(await screen.findByRole('tab', { name: 'Warranty' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.warranty'));
    expect(search().get('scope')).toBe('global');
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByText(`probe panel for ${PRODUCT_ID} (simple) at global`)).toBeInTheDocument();
    expect(panel).toHaveAttribute('aria-labelledby', selected().id);
  });

  it('keeps the navigation state when a tab is selected, contributed or own (RT12)', async () => {
    const state = { from: 'products-list' };
    renderEditor({ query: 'scope=global&tab=pricing', state });
    await loaded();
    fireEvent.click(await screen.findByRole('tab', { name: 'Warranty' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.warranty'));
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
    fireEvent.click(screen.getByRole('tab', { name: en['productEditor.tab.details']! }));
    await waitFor(() => expect(search().get('tab')).toBe('details'));
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
  });

  it('keeps the navigation state when a missing field opens its tab at the same scope', async () => {
    const completeness: CompletenessSummary = { level: 'channel_language', missing: ['urlKey'] };
    setUpEditorApi({
      read: (scope) =>
        scopedValuesResponse({
          scope,
          validScopes: VALID_SCOPES,
          completeness,
          fields: { urlKey: scopedField<string>(null, { source: 'absent', required: true }) },
        }),
    });
    const state = { from: 'products-list' };
    renderEditor({ query: `scope=cl&channel=${CH_RETAIL}&language=pl-PL&tab=attributes`, state });
    const summary = await screen.findByTestId('completeness-summary');
    fireEvent.click(within(summary).getByRole('link', { name: en['productEditor.field.urlKey']! }));
    await waitFor(() => expect(search().get('tab')).toBe('details'));
    expect(search().get('scope')).toBe('cl');
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
  });

  it('selects it from ?tab=<id> on first paint, at a channel scope, and hands the panel that scope', async () => {
    renderEditor({ query: `scope=channel&channel=${CH_RETAIL}&tab=test_probe.warranty` });
    await loaded();
    expect(selected().textContent).toBe('Warranty');
    expect(
      await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${PRODUCT_ID} (simple) at channel`),
    ).toBeInTheDocument();
    expect(search().get('scope')).toBe('channel');
    expect(search().get('channel')).toBe(CH_RETAIL);
    expect(search().get('tab')).toBe('test_probe.warranty');
  });

  it('draws a tab matched on productType only on a configurable product', async () => {
    setUpEditorApi({ read: configurable });
    renderEditor({ query: 'scope=global&tab=test_probe.matrix' });
    await loaded();
    await waitFor(() => expect(selected().textContent).toBe('Variant matrix'));
    expect(
      await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${PRODUCT_ID} (configurable) at global`),
    ).toBeInTheDocument();
    expect(tabNames().slice(-3)).toEqual(['Warranty', 'Logistics 3', 'Variant matrix']);
  });

  it('opens Details for ?tab=<id> of a tab whose match disagrees, and leaves the address alone', async () => {
    renderEditor({ query: 'scope=global&tab=test_probe.matrix' });
    await loaded();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Logistics, shipments: 3' })).toBeInTheDocument());
    expect(tabNames()).not.toContain('Variant matrix');
    expect(selected().textContent).toBe(en['productEditor.tab.details']);
    expect(search().get('tab')).toBe('test_probe.matrix');
    expect(search().get('scope')).toBe('global');
  });

  it.each([
    ['switched off on the platform axis', { off: 'platform' as const }],
    ['switched off by the operator', { off: 'operator' as const }],
    ['not readable', { permissions: ['catalog:read', 'catalog:write'] }],
  ])('is absent, costs no chunk and no count, and ?tab= opens Details, when its module is %s', async (_case, hidden) => {
    renderEditor({ query: 'scope=global&tab=test_probe.warranty', ...hidden });
    await loaded();
    expect(selected().textContent).toBe(en['productEditor.tab.details']);
    expect(tabNames().some((name) => ['Warranty', 'Logistics'].some((label) => name.startsWith(label)))).toBe(false);
    expect(search().get('tab')).toBe('test_probe.warranty');
    expect(countModule).not.toHaveBeenCalled();
    expect(counter).not.toHaveBeenCalled();
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws the host’s own strip unchanged when nobody contributes', async () => {
    renderEditor({ registry: [] });
    await loaded();
    expect(tabNames()).toEqual(['details', 'attributes', 'pricing', 'media', 'inventory', 'links'].map((id) => en[`productEditor.tab.${id}`]));
  });

  it('calls the hook once, names no contributor, and offers no contributed tab on the create form (FR-015, FR-016)', () => {
    const pages = resolve(process.cwd(), '../packages/modules/catalog/src/admin/pages');
    const editor = readFileSync(resolve(pages, 'ProductEditor.tsx'), 'utf8');
    expect(editor.match(/useRecordTabZone\(/g)).toHaveLength(1);
    expect(editor).toContain("useRecordTabZone('product.editor.tabs'");
    expect(editor).not.toMatch(/test_probe/);
    const create = readFileSync(resolve(pages, 'ProductCreateForm.tsx'), 'utf8');
    expect(create).not.toMatch(/useRecordTabZone|product\.editor\.tabs/);
  });
});
