import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { BUNDLE, COMPARISON } from './fixtures';

/**
 * Issue #2602 — *New template*'s scope choice names a sales channel in the
 * admin's language, which is any enabled language, rather than in English
 * first. The real `api.ts` runs: only the HTTP client is stubbed.
 */

const getSpy = vi.fn(async (path: string): Promise<unknown> => {
  if (path === '/api/v1/admin/document-templates/types') return { data: [COMPARISON] };
  if (path.startsWith('/api/v1/admin/document-templates?type=')) return { data: [] };
  if (path.startsWith('/api/v1/admin/sales-channels')) {
    return {
      data: [
        { id: '00000000-0000-4000-8000-0000000000c1', code: 'web', name: { 'en-US': 'Web store', 'de-DE': 'Webshop' } },
        { id: '00000000-0000-4000-8000-0000000000c2', code: 'es', name: { 'es-ES': 'Tienda' } },
      ],
    };
  }
  throw new Error(`unexpected GET ${path}`);
});
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return { ...actual, apiClient: { ...actual.apiClient, get: getSpy } };
});

const { adminSession, everyDeclaredModule, modulePresence, withSession } = await import(
  '../../helpers/render-with-session'
);
const { DocumentTemplatesPage } = await import(
  '../../../../packages/modules/document_templates/src/admin/pages/DocumentTemplatesPage'
);

describe('DocumentTemplatesPage — admin language (#2602)', () => {
  it('names the sales channels in German in the New template scope choice', async () => {
    render(
      <TranslationProvider language="de" initialBundle={BUNDLE} initialFallbackBundle={BUNDLE}>
        {withSession(
          <MemoryRouter initialEntries={['/document-templates']}>
            <DocumentTemplatesPage />
          </MemoryRouter>,
          {
            session: adminSession({ permissions: ['*'] }),
            presence: modulePresence({ present: everyDeclaredModule() }),
            contributions: [],
          },
        )}
      </TranslationProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('document-type-comparisons.comparison')).toBeTruthy());
    await waitFor(() =>
      expect(getSpy.mock.calls.some(([p]) => p.startsWith('/api/v1/admin/sales-channels'))).toBe(true),
    );
    fireEvent.click(screen.getByRole('button', { name: 'page.newTemplate' }));
    const dialog = await screen.findByRole('dialog');
    const scope = within(dialog).getByLabelText('dialog.scope');

    expect(await within(scope).findByRole('option', { name: 'Webshop' })).toBeInTheDocument();
    expect(within(scope).queryByRole('option', { name: 'Web store' })).toBeNull();
    expect(within(scope).getByRole('option', { name: 'Tienda' })).toBeInTheDocument();
  });
});
