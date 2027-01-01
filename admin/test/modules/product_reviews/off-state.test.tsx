import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { RenderResult } from '@testing-library/react';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { INERT_SAVE_SESSION } from '@endora-commerce/admin-kit/lib';
import { useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { setMobileViewport } from '../../setup';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { MODULE_ADMIN_CONTRIBUTIONS } from '../../../src/modules.generated.js';

/**
 * The `product_reviews` admin surface switched off, and on again (`specs/215-product-reviews/` T058;
 * Principle XVII; contracts/admin-surfaces.md §2).
 *
 * The backend half — every route answering 503 and no palette action while the module is off — is
 * `backend/test/integration/product_reviews/off-state.test.ts`. This file owns the other half: no
 * sidebar entry, no screen and no *Reviews* tab on a product or a customer while the module is absent
 * or the operator lacks `product_reviews:read`, and all of them back when both are.
 *
 * Each absence comes after a presence seen in the same file — an absence proves nothing until the
 * presence has been seen.
 */

let presentModules = new Set<string>();
let permissions = new Set<string>();

vi.mock('../../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions: [], loading: false }),
}));

vi.mock('../../../../packages/admin-shell/src/lib/admin-actions/AdminActionsProvider', () => ({
  AdminActionsProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../../../../packages/admin-shell/src/components/notifications', () => ({
  NotificationBell: () => <span data-testid="notifications" />,
}));

vi.mock('../../../../packages/admin-shell/src/components/LanguagePicker.js', () => ({
  LanguagePicker: () => <span data-testid="language-picker" />,
}));

vi.mock('../../../../packages/admin-shell/src/components/IdleLogout', () => ({
  IdleLogout: () => null,
}));

vi.mock('../../../../packages/admin-shell/src/lib/prompt-actions/api', () => ({
  getPromptCapability: vi.fn(async () => ({ status: 'disabled', bulkLimit: 0 })),
  listUnseenPromptRequests: vi.fn(async () => []),
  submitPrompt: vi.fn(),
  clarifyPrompt: vi.fn(),
  confirmPrompt: vi.fn(),
  cancelPrompt: vi.fn(),
  getPromptRequest: vi.fn(),
  markPromptRequestSeen: vi.fn(),
}));

/** Every screen fetches on mount; a pending answer leaves each in its own loading state. */
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const pending = (): Promise<never> => new Promise<never>(() => {});
  return {
    ...actual,
    apiClient: { get: vi.fn(pending), post: vi.fn(pending), put: vi.fn(pending), patch: vi.fn(pending), delete: vi.fn(pending) },
  };
});

globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof ResizeObserver;

const { App } = await import('../../../../packages/admin-shell/src/App');

const entry = MODULE_ADMIN_CONTRIBUTIONS.find((candidate) => candidate.moduleId === 'product_reviews');
const routes = entry?.contributions.routes ?? [];

const bundle = {
  ...passthroughBundle('core', ['appShell.brand.text', 'appShell.section.catalog', 'app.moduleScreenLoading', 'app.notFound']),
  ...passthroughBundle('product_reviews', [...(entry?.contributions.nav ?? []).map((item) => item.labelKey), 'tabs.reviews.label']),
};

const RECORD_ID = '00000000-0000-4000-8000-0000000000c7';
const READ = ['product_reviews:read'];
const BOTH = ['product_reviews:read', 'product_reviews:moderate'];
const SCREENS = ['/product-reviews', '/product-reviews/reported'];

function renderAt(path: string): RenderResult {
  setMobileViewport(false);
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <App contributions={MODULE_ADMIN_CONTRIBUTIONS} modulePresence={modulePresence({ present: [...presentModules] })} translations={{}} />
      </MemoryRouter>,
      { session: adminSession({ permissions: [...permissions] }) },
    ),
    bundle,
  );
}

const sidebarHrefs = (): (string | null)[] => [...document.querySelectorAll('.b2b-sidebar a')].map((a) => a.getAttribute('href'));
const notFoundIsRendered = (): boolean => screen.queryAllByText(/app\.notFound/).length > 0;
// Issue #3555: a screen of a module that is on, withheld by permission, names the permission
// it needs instead of answering "not found".
const noAccessIsRendered = (): boolean => screen.queryAllByText(/app\.noAccess\./).length > 0;

/** The product editor's and the customer detail's strips, reduced to the tabs their zones hand them. */
function ProductStrip(): ReactNode {
  const zone = useRecordTabZone(
    'product.editor.tabs',
    { productId: RECORD_ID, productType: 'simple', scope: { kind: 'global' }, saveSession: INERT_SAVE_SESSION } as never,
    { reservedIds: ['general'] },
  );
  return (
    <ul aria-label="product strip">
      {zone.tabs.map((tab) => (
        <li key={tab.id}>{tab.label}</li>
      ))}
    </ul>
  );
}

function CustomerStrip(): ReactNode {
  const zone = useRecordTabZone('customer.detail.tabs', { customerId: RECORD_ID, saveSession: INERT_SAVE_SESSION } as never, {
    reservedIds: ['overview'],
  });
  return (
    <ul aria-label="customer strip">
      {zone.tabs.map((tab) => (
        <li key={tab.id}>{tab.label}</li>
      ))}
    </ul>
  );
}

const STRIPS = [
  { name: 'product', Strip: ProductStrip },
  { name: 'customer', Strip: CustomerStrip },
] as const;

function renderStrip(strip: () => ReactNode): RenderResult {
  const Strip = strip;
  return renderWithI18n(
    withSession(
      <MemoryRouter>
        <Strip />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: [...permissions] }),
        presence: modulePresence({ present: [...presentModules] }),
        contributions: MODULE_ADMIN_CONTRIBUTIONS,
      },
    ),
    bundle,
  );
}

const reviewCalls = (): unknown[][] =>
  vi.mocked(apiClient.get).mock.calls.filter((call) => String(call[0]).startsWith('/api/v1/admin/product-reviews'));

describe('product_reviews admin surface', () => {
  it('is registered: the queue and the Reported page', () => {
    expect(routes.map((route) => route.path)).toEqual(SCREENS);
  });

  it('contributes its sidebar entries and both screens while present', async () => {
    presentModules = new Set(['product_reviews']);
    permissions = new Set(READ);
    const shell = renderAt('/');
    expect(sidebarHrefs()).toEqual(expect.arrayContaining(SCREENS));
    shell.unmount();
    for (const path of SCREENS) {
      const rendered = renderAt(path);
      await waitFor(() => expect(notFoundIsRendered() || noAccessIsRendered(), path).toBe(false));
      rendered.unmount();
    }
  });

  it('contributes no sidebar entry and no screen while switched off', async () => {
    presentModules = new Set();
    permissions = new Set(BOTH);
    const shell = renderAt('/');
    for (const path of SCREENS) expect(sidebarHrefs()).not.toContain(path);
    shell.unmount();
    for (const path of SCREENS) {
      const deepLink = renderAt(path);
      await waitFor(() => expect(notFoundIsRendered(), path).toBe(true));
      deepLink.unmount();
    }
  });

  it('withholds every screen from an operator without product_reviews:read', async () => {
    presentModules = new Set(['product_reviews']);
    permissions = new Set(['product_reviews:moderate']);
    const shell = renderAt('/');
    for (const path of SCREENS) expect(sidebarHrefs()).not.toContain(path);
    shell.unmount();
    for (const path of SCREENS) {
      const deepLink = renderAt(path);
      await waitFor(() => expect(noAccessIsRendered(), path).toBe(true));
      deepLink.unmount();
    }
  });

  it('puts the Reviews tab on a product and on a customer only while present and readable, and asks nothing otherwise', async () => {
    for (const { name, Strip } of STRIPS) {
      presentModules = new Set(['product_reviews']);
      permissions = new Set(READ);
      const on = renderStrip(Strip);
      expect(await screen.findByText('tabs.reviews.label'), name).toBeInTheDocument();
      on.unmount();

      for (const hidden of [
        { present: [] as string[], codes: BOTH },
        { present: ['product_reviews'], codes: ['product_reviews:moderate'] },
      ]) {
        vi.mocked(apiClient.get).mockClear();
        presentModules = new Set(hidden.present);
        permissions = new Set(hidden.codes);
        const off = renderStrip(Strip);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(screen.queryByText('tabs.reviews.label'), name).toBeNull();
        expect(reviewCalls(), name).toEqual([]);
        off.unmount();
      }

      presentModules = new Set(['product_reviews']);
      permissions = new Set(READ);
      const back = renderStrip(Strip);
      expect(await screen.findByText('tabs.reviews.label'), name).toBeInTheDocument();
      back.unmount();
    }
  });

  it('restores every surface when switched on again', async () => {
    presentModules = new Set(['product_reviews']);
    permissions = new Set(READ);
    const shell = renderAt('/');
    expect(sidebarHrefs()).toEqual(expect.arrayContaining(SCREENS));
    shell.unmount();
    const list = renderAt('/product-reviews');
    await waitFor(() => expect(notFoundIsRendered() || noAccessIsRendered()).toBe(false));
    list.unmount();
  });
});
