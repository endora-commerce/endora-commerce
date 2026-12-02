import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { ComponentType } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';

/**
 * Issue #2134 — `/catalog/products/new` rendered a blank page. The catalog
 * declares the create form as a static route with no `:id` (D-221), and
 * `ProductEditor` read only `params.id === 'new'`, so on that route it saw no
 * id and returned nothing. These cases mount the module's own route
 * declarations, as the shell does, and open the create URL through them.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { get: vi.fn(async () => ({ data: [] })), post: vi.fn() },
}));

const { contributions } = await import('../../../../packages/modules/catalog/src/admin/index');

const EDITOR_PATHS = ['/catalog/products/new', '/catalog/products/:id'];

async function editorRoutes(): Promise<Array<{ path: string; page: ComponentType }>> {
  const declared = (contributions.routes ?? []).filter((route) => EDITOR_PATHS.includes(route.path));
  expect(declared.map((route) => route.path).sort()).toEqual([...EDITOR_PATHS].sort());
  return Promise.all(
    declared.map(async (route) => ({ path: route.path, page: (await route.component()).default as ComponentType })),
  );
}

async function renderAt(address: string): Promise<void> {
  const routes = await editorRoutes();
  renderWithI18n(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        {routes.map((route) => (
          <Route key={route.path} path={route.path} element={<route.page />} />
        ))}
      </Routes>
    </MemoryRouter>,
    passthroughBundle('catalog', ['productEditor.field.sku', 'productEditor.field.name', 'productEditor.save.action']),
  );
}

describe('catalog — the create route (#2134)', () => {
  it('opens the create form at /catalog/products/new, the static route with no :id', async () => {
    await renderAt('/catalog/products/new');
    expect(await screen.findByRole('textbox', { name: 'productEditor.field.sku' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'productEditor.save.action' })).toBeInTheDocument();
  });
});
