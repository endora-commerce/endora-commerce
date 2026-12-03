import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { SubscriberSummary } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import { adminSession, withSession } from '../../helpers/render-with-session';

/**
 * `specs/196-newsletter-consents/` T084 (FR-024, FR-022) — each subscriber row
 * opens its detail, where the consent evidence is, and the "Missing consent"
 * filter narrows the list to subscribers with no current record of a
 * definition's code; the export link carries the same filter.
 */

installOffsetParentShim();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, useAuth: () => ({ hasPermission: (code: string) => code === 'newsletter:read' }) };
});

const client = vi.hoisted(() => ({
  listSubscribers: vi.fn(),
  listConsents: vi.fn(),
  subscribersExportUrl: vi.fn((q: Record<string, unknown>) => `/export?${new URLSearchParams(q as Record<string, string>)}`),
}));
vi.mock('../../../../packages/modules/newsletter/src/admin/api/newsletter-client', () => ({ newsletterClient: client }));

const { SubscribersPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/SubscribersPage');

const own = shippedModuleBundle('newsletter', 'en').newsletter as Record<string, string>;
function key(k: string): string {
  const value = own[k];
  if (!value) throw new Error(`newsletter/i18n/en.json carries no "${k}"`);
  return value;
}

const ROW: SubscriberSummary = {
  id: 's-1',
  email: 'reader@example.test',
  status: 'active',
  source: 'storefront',
  salesChannelId: null,
  tags: [],
  consentAt: null,
  createdAt: '2026-12-02T10:00:00.000Z',
};

const TEXT = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'T' }] }] };

function mount(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter>
        <SubscribersPage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['newsletter:read'] }) },
    ),
    { ...shippedModuleBundle('newsletter', 'en'), ...shippedCoreBundle('en') },
  );
}

describe('SubscribersPage — consent evidence (T084)', () => {
  beforeEach(() => {
    client.listSubscribers.mockReset();
    client.listSubscribers.mockResolvedValue({ items: [ROW], page: 1, pageSize: 50, total: 1, scopeNotice: null });
    client.listConsents.mockReset();
    client.listConsents.mockResolvedValue({
      items: [
        { id: 'd-1', code: 'newsletter_marketing', type: 'marketing', texts: { 'en-US': TEXT }, required: true, active: true, position: 0 },
        { id: 'd-2', code: 'privacy_policy', type: 'privacy', texts: { 'en-US': TEXT }, required: false, active: false, position: 1 },
      ],
      defaultLanguage: 'en-US',
      languages: ['en-US'],
    });
  });
  afterEach(cleanup);

  it('links each row to its subscriber detail', async () => {
    mount();
    const link = await screen.findByRole('link', { name: ROW.email });
    expect(link).toHaveAttribute('href', '/newsletter/subscribers/s-1');
  });

  it('filters the list and the export by a missing consent', async () => {
    const user = userEvent.setup();
    mount();
    const filter = await screen.findByRole('combobox', { name: key('subscribers.missingConsentFilter') });
    await waitFor(() => expect(screen.getByRole('option', { name: /privacy_policy/ })).toBeInTheDocument());
    await user.selectOptions(filter, 'newsletter_marketing');

    await waitFor(() =>
      expect(client.listSubscribers).toHaveBeenLastCalledWith(expect.objectContaining({ missingConsent: 'newsletter_marketing' })),
    );
    expect(client.subscribersExportUrl).toHaveBeenLastCalledWith(expect.objectContaining({ missingConsent: 'newsletter_marketing' }));
  });
});
