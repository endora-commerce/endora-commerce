import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { renderRfqDetail, rfqPayload } from './rfq-reference-fixtures';

/**
 * Issue #2628 — the Overview header note is titled for who wrote it: a sales
 * rep's note is "for the customer"; a storefront submission stays "Buyer note".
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
      post: vi.fn(() => Promise.resolve({ data: {} })),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return { ...actual, CustomFieldValuesPanel: () => null, ProductPicker: () => null };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

const ADMIN_USER_ID = '00000000-0000-4000-8000-0000000000aa';

const LABELS = {
  en: {
    'rfq.detail.sections.buyerNote': 'Buyer note',
    'rfq.detail.sections.noteForCustomer': 'Note for the customer',
  },
  pl: {
    'rfq.detail.sections.buyerNote': 'Uwagi kupującego',
    'rfq.detail.sections.noteForCustomer': 'Notatka dla klienta',
  },
} as const;

type Language = keyof typeof LABELS;

function bundleFor(language: Language): Bundle {
  return { core: { ...LABELS[language] } };
}

function answer(extra: Record<string, unknown>): void {
  getSpy.mockImplementation((url: string) =>
    url.startsWith('/api/v1/admin/quote-requests/')
      ? Promise.resolve({
          data: {
            ...rfqPayload(),
            headerNote: 'Please deliver on Monday.',
            ...extra,
          },
        })
      : Promise.resolve({ data: {} }),
  );
}

beforeEach(() => {
  getSpy.mockReset();
});

describe.each<Language>(['en', 'pl'])('RfqDetail — header note title (%s)', (language) => {
  it('titles a sales-rep note as for the customer', async () => {
    answer({ createdByAdminUserId: ADMIN_USER_ID });
    renderRfqDetail(RfqDetail, language, bundleFor(language));
    expect(await screen.findByText(LABELS[language]['rfq.detail.sections.noteForCustomer'])).toBeInTheDocument();
    expect(screen.queryByText(LABELS[language]['rfq.detail.sections.buyerNote'])).not.toBeInTheDocument();
    expect(screen.getByText('Please deliver on Monday.')).toBeInTheDocument();
  });

  it('titles a storefront note as the buyer note', async () => {
    answer({ createdByAdminUserId: null });
    renderRfqDetail(RfqDetail, language, bundleFor(language));
    expect(await screen.findByText(LABELS[language]['rfq.detail.sections.buyerNote'])).toBeInTheDocument();
    expect(screen.queryByText(LABELS[language]['rfq.detail.sections.noteForCustomer'])).not.toBeInTheDocument();
    expect(screen.getByText('Please deliver on Monday.')).toBeInTheDocument();
  });
});
