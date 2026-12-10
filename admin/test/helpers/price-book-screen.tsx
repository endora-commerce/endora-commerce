import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { render, screen, type RenderResult } from '@testing-library/react';
import { useState, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { SaveSessionProvider, useModulePresence, useSaveSession, type AdminMe, type SaveOutcome } from '@endora-commerce/admin-kit/lib';
import { SaveSessionActions, SaveSessionSummary } from '@endora-commerce/admin-kit/components';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { modulePresence, withSession } from './render-with-session';

/**
 * Mount one of the price-book editor's screens at an address, the way the
 * admin mounts it (feature 161, Phase 4).
 *
 * The screens are the package's own route components, loaded through the
 * route declarations' dynamic-import factories, so a test drives what the
 * registry would; the copy is the **shipped** `core` and `price_lists` bundles,
 * read off disk, so an assertion on a sentence fails when a key is missing in
 * that language. The caller mocks `@endora-commerce/admin-kit/lib`'s
 * `apiClient` before importing this file (the screens' only transport).
 *
 * The current address is rendered into `data-testid="location"`, so a
 * navigation or a filter written to the URL is asserted as the URL.
 */

const REPO_ROOT = resolve(process.cwd(), '..');

function shipped(path: string): Record<string, string> {
  return JSON.parse(readFileSync(join(REPO_ROOT, path), 'utf8')) as Record<string, string>;
}

export function bundles(language: 'en' | 'pl'): Bundle {
  return {
    core: shipped(`packages/modules/_i18n/i18n/${language}.json`),
    price_lists: shipped(`packages/modules/price_lists/i18n/${language}.json`),
  };
}

const { contributions } = await import('@endora-commerce/mod-price-lists/admin');

const ROUTES: readonly { path: string; Component: ComponentType }[] = await Promise.all(
  (contributions.routes ?? []).map(async (route) => ({
    path: route.path,
    Component: ((await route.component()) as { default: ComponentType }).default,
  })),
);

function LocationProbe(): ReactNode {
  const location = useLocation();
  return <span data-testid="location" hidden>{`${location.pathname}${location.search}`}</span>;
}

export function mountScreen(options: {
  readonly path: string;
  readonly session: AdminMe;
  readonly language?: 'en' | 'pl';
  /** Modules present beside `price_lists` (a link to another module's screen). */
  readonly present?: readonly string[];
  readonly absent?: readonly string[];
}): RenderResult {
  const language = options.language ?? 'en';
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language={language} initialBundle={bundles(language)}>
      {withSession(<>{children}</>, {
        session: options.session,
        presence: modulePresence({ present: ['price_lists', ...(options.present ?? [])], absent: options.absent ?? [] }),
      })}
    </TranslationProvider>
  );
  return render(
    <MemoryRouter initialEntries={[options.path]}>
      <Routes>
        {ROUTES.map(({ path, Component }) => (
          <Route key={path} path={path} element={<Component />} />
        ))}
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
    { wrapper },
  );
}

/** The address the screen is at now. */
export function currentLocation(): string {
  return screen.getByTestId('location').textContent ?? '';
}

/** The query parameters of the current address. */
export function currentParams(): URLSearchParams {
  const location = currentLocation();
  return new URLSearchParams(location.includes('?') ? location.slice(location.indexOf('?') + 1) : '');
}

/**
 * The view's filled primary actions (Von Restorff: one per view). A primary
 * action is the kit button's default variant, whichever element carries it.
 */
export function primaryActions(container: HTMLElement): HTMLElement[] {
  // What a hidden tab panel holds is not in the view.
  return [...container.querySelectorAll<HTMLElement>('button, a')].filter((element) =>
    element.closest('[hidden]') === null &&
    /(^|\s)bg-primary(\s|$)/.test(element.className) && element.className.includes('text-primary-foreground'),
  );
}

/** An API error envelope as the kit's client raises it. */
export async function apiError(status: number, code: string, message: string, details?: unknown): Promise<Error> {
  const { ApiError } = await import('@endora-commerce/admin-kit/lib');
  return new ApiError(status, { error: { code, message, ...(details === undefined ? {} : { details }) } } as never);
}

const BASE_PANEL = (contributions.zones ?? []).find((zone) => zone.zone === 'product.editor.pricing.after')!;

/** The outcome of the last page Save the harness ran. */
export const pageSaves: { last: SaveOutcome | null } = { last: null };

/**
 * Feature 180 — the product editor's one Save as the panel meets it, without the editor: the
 * session, the generic Save and summary, and the panel rendered through the real zone, so its
 * module is `price_lists` as in the editor.
 */
function PageSaveHarness({ productId, showPanel }: { productId: string; showPanel: boolean }): ReactNode {
  const session = useSaveSession();
  const { refresh } = useModulePresence();
  return (
    <>
      {/* Re-reads the module projection, so a case can switch a module off under the page. */}
      <button type="button" onClick={(): void => void refresh()}>
        Refresh presence
      </button>
      <SaveSessionActions
        hostCount={0}
        canSave={false}
        saving={session.saving}
        onSave={(): void => {
          void session.run(null).then((outcome) => {
            pageSaves.last = outcome;
          });
        }}
      />
      <SaveSessionSummary outcome={session.lastOutcome} notices={session.notices} onShow={(): void => undefined} />
      {showPanel ? <AdminZone name="product.editor.pricing.after" props={{ productId, saveSession: session.handle }} /> : null}
    </>
  );
}

/**
 * The product editor's Pricing tab as the base-price panel meets it: the
 * host's tab strip (a *Details* tab, the *Pricing* tab selected) and the
 * panel mounted in the tab body under the editor's save session. *Details*
 * unmounts the panel, as the editor does (FR-003).
 */
export function mountBasePricePanel(options: {
  readonly productId: string;
  readonly session: AdminMe;
  readonly language?: 'en' | 'pl';
  readonly onHostTab?: () => void;
  /** Modules present beside `price_lists` (feature 180 off-state cases). */
  readonly present?: readonly string[];
  readonly absent?: readonly string[];
}): RenderResult {
  const language = options.language ?? 'en';
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language={language} initialBundle={bundles(language)}>
      {withSession(<>{children}</>, {
        session: options.session,
        presence: modulePresence({ present: ['price_lists', ...(options.present ?? [])], absent: options.absent ?? [] }),
        contributions: [{ moduleId: 'price_lists', contributions: { zones: [BASE_PANEL] } }],
      })}
    </TranslationProvider>
  );
  pageSaves.last = null;
  function Tabs(): ReactNode {
    const [tab, setTab] = useState<'details' | 'pricing'>('pricing');
    return (
      <SaveSessionProvider resetKey={options.productId} hostModule="catalog">
        <div role="tablist" aria-label="Product">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'details'}
            onClick={(): void => {
              options.onHostTab?.();
              setTab('details');
            }}
          >
            Details
          </button>
          <button type="button" role="tab" aria-selected={tab === 'pricing'} onClick={(): void => setTab('pricing')}>
            Pricing
          </button>
        </div>
        <div role="tabpanel" aria-label={tab === 'pricing' ? 'Pricing' : 'Details'}>
          <PageSaveHarness productId={options.productId} showPanel={tab === 'pricing'} />
        </div>
      </SaveSessionProvider>
    );
  }
  return render(
    <MemoryRouter initialEntries={[`/catalog/products/${options.productId}`]}>
      <Tabs />
      <LocationProbe />
    </MemoryRouter>,
    { wrapper },
  );
}
