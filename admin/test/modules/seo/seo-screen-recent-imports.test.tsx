import { StrictMode, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import seoEn from '../../../../packages/modules/seo/i18n/en.json';
import coreEn from '../../../../packages/modules/_i18n/i18n/en.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `specs/216-seo-metadata-import-export/` T095 (US5, FR-030; `contracts/admin-api.md` §3) — the SEO
 * screen carries **Recent imports** under the `recent-imports` anchor, the address the import
 * centre links to after an SEO metadata sheet is applied (`/seo#recent-imports`). The section's own
 * behaviour is `packages/modules/seo/src/admin/components/RecentImports.test.tsx`.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { SeoPage } = await import('../../../../packages/modules/seo/src/admin/pages/SeoPage');

const IMPORT_ID = '00000000-0000-4000-8000-0000000216a1';

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/seo/meta-imports') {
      return Promise.resolve({
        data: [
          {
            id: IMPORT_ID,
            createdAt: '2026-12-23T08:00:00.000Z',
            fileName: 'seo-meta.csv',
            importedByAdminUserId: null,
            importedByName: null,
            counts: { created: 1, updated: 2, removed: 0, unchanged: 0, refused: 0 },
            revertible: true,
            undoStatus: 'none',
            revertedAt: null,
          },
        ],
      });
    }
    return Promise.resolve({ data: [] });
  });
});

afterEach(() => cleanup());

function renderAt(url: string): void {
  const page: ReactElement = (
    <StrictMode>
      <MemoryRouter initialEntries={[url]}>
        <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => undefined }}>
          <TranslationProvider
            language="en"
            initialBundle={{
              seo: seoEn as Record<string, string>,
              core: coreEn as Record<string, string>,
            }}
          >
            {withSession(<SeoPage />, {
              session: adminSession({ permissions: ['catalog:read', 'catalog:write'] }),
              presence: modulePresence({ present: ['seo', 'import_export'] }),
            })}
          </TranslationProvider>
        </AppLanguageContext.Provider>
      </MemoryRouter>
    </StrictMode>
  );
  render(page);
}

describe('the SEO screen — Recent imports (spec 216, T095)', () => {
  it('carries the section under the recent-imports anchor, titled by its heading', async () => {
    renderAt('/seo#recent-imports');
    const section = await screen.findByRole('region', { name: seoEn['recentImports.title'] });
    expect(section.id).toBe('recent-imports');
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/seo/meta-imports'));
    expect(await within(section).findByText('seo-meta.csv')).toBeTruthy();
  });

  // Audit B4 — a conflict's link (`/seo?entityType=…&entityId=…`) changes only the address of the
  // page already open; on a phone the editor is screens away, so the link seemed to do nothing.
  it('brings the meta-tag editor into view and focuses its heading when a deep link is applied', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const category = '00000000-0000-4000-8000-0000000000c1';
    const listed = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path.startsWith(`/api/v1/admin/seo/meta/category/${category}`)
        ? Promise.resolve({
            data: {
              resolved: { title: 'Tools', description: '', openGraph: { title: 'Tools', description: '', image: null }, source: 'rule', locale: 'en-US' },
              override: null,
            },
          })
        : listed(path),
    );
    renderAt(`/seo?entityType=category&entityId=${category}`);
    const heading = await screen.findByRole('heading', { name: coreEn['seo.meta.title'] });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(scroll.mock.contexts.some((element) => (element as Element).contains(heading))).toBe(true);
  });

  it('leaves focus alone on the screen opened without a deep link', async () => {
    renderAt('/seo');
    await screen.findByRole('heading', { name: coreEn['seo.meta.title'] });
    await waitFor(() => expect(getSpy).toHaveBeenCalled());
    expect(document.activeElement).toBe(document.body);
  });
});
