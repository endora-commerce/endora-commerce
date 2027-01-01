import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #2605 (the admin part) — a comparison's attribute rows are labelled in
 * the admin's language, which is any enabled language, rather than in English
 * first.
 */

const getComparisonDetail = vi.fn();

vi.mock('../../../../packages/modules/comparisons/src/admin/api/comparisons-client', () => ({
  getComparisonDetail: (...args: unknown[]) => getComparisonDetail(...args),
}));

const { default: ComparisonDetailPage } = await import(
  '../../../../packages/modules/comparisons/src/admin/pages/ComparisonDetailPage'
);

describe('ComparisonDetailPage — admin language (#2605)', () => {
  it('labels the attribute rows in German for a German admin', async () => {
    getComparisonDetail.mockResolvedValue({
      data: {
        id: '00000000-0000-4000-8000-0000000000f1',
        shareToken: 'share',
        owner: { kind: 'anonymous', anonymousToken: 'anon' },
        salesChannel: { id: 'ch-1', code: 'b2b' },
        displayMode: 'net',
        products: [{ id: 'p-1', name: 'Bolt', price: null }],
        comparableAttributes: [
          { key: 'colour', label: { 'en-US': 'Colour', 'de-DE': 'Farbe' }, rowClass: 'common', values: ['red'] },
          { key: 'size', label: { 'es-ES': 'Tamaño' }, rowClass: 'different', values: ['M'] },
        ],
        createdAt: '2026-11-20T00:00:00.000Z',
        updatedAt: '2026-11-20T00:00:00.000Z',
      },
    });

    render(
      <TranslationProvider language="de" initialBundle={{}} initialFallbackBundle={{}}>
        <MemoryRouter initialEntries={['/comparisons/00000000-0000-4000-8000-0000000000f1']}>
          <Routes>
            <Route path="/comparisons/:id" element={<ComparisonDetailPage />} />
          </Routes>
        </MemoryRouter>
      </TranslationProvider>,
    );

    expect(await screen.findByText('Farbe')).toBeInTheDocument();
    expect(screen.queryByText('Colour')).toBeNull();
    expect(screen.getByText('Tamaño')).toBeInTheDocument();
  });
});
