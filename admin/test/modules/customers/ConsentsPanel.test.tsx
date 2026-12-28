import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CommunicationConsentRecord } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/** Issue #2986 — the customer's consents to e-mails on their record, read only. */
const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: (...args: unknown[]) => getSpy(...args) } };
});

const { ConsentsPanel } = await import('../../../../packages/modules/customers/src/admin/panels/ConsentsPanel');

const bundle = (language: 'en' | 'pl') => ({
  customers: JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/customers/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>,
});

const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const consent = (overrides: Partial<CommunicationConsentRecord> = {}): CommunicationConsentRecord => ({
  id: '00000000-0000-4000-8000-0000000000d1',
  purposeCode: 'product_reviews.review_requests',
  label: 'Review requests',
  grantedAt: '2026-12-01T10:00:00.000Z',
  source: 'checkout',
  salesChannelId: '00000000-0000-4000-8000-0000000000e1',
  shopName: 'Shop A',
  language: 'en-US',
  text: 'Acme may ask me for a review',
  notice: 'You can withdraw at any time',
  senderName: 'Acme Trading Ltd.',
  privacyPolicyUrl: 'https://acme.example.test/privacy',
  withdrawnAt: null,
  withdrawalSource: null,
  lastEmailAt: null,
  ...overrides,
});

function render(rows: CommunicationConsentRecord[], language: 'en' | 'pl' = 'en'): void {
  getSpy.mockResolvedValue({ data: rows });
  renderWithI18n(<ConsentsPanel customerId={CUSTOMER_ID} />, bundle(language), { language });
}

beforeEach(() => getSpy.mockReset());
afterEach(() => cleanup());

describe('the consents on the customer record', () => {
  it('shows what was agreed to, where, and how a withdrawn one ended', async () => {
    render([
      consent(),
      consent({
        id: '00000000-0000-4000-8000-0000000000d2',
        label: null,
        shopName: null,
        source: 'account',
        withdrawnAt: '2026-12-02T10:00:00.000Z',
        withdrawalSource: 'email_link',
        lastEmailAt: '2026-12-01T12:00:00.000Z',
      }),
    ]);
    const [first, second] = await screen.findAllByRole('listitem');
    expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/customers/${CUSTOMER_ID}/communication-consents`);
    const active = within(first!);
    for (const text of [
      'Review requests',
      'Not withdrawn',
      'Shop A',
      'English (US)',
      'Acme Trading Ltd.',
      'None sent',
      'Acme may ask me for a review',
      'You can withdraw at any time',
      'https://acme.example.test/privacy',
    ]) {
      expect(active.getByText(text)).toBeInTheDocument();
    }
    expect(active.getByText(/at checkout$/)).toBeInTheDocument();
    expect(active.getByText('Acme may ask me for a review')).toHaveAttribute('lang', 'en-US');
    const ended = within(second!);
    // Its module is off: the code stands for the missing label.
    expect(ended.getByRole('heading', { name: 'product_reviews.review_requests' })).toBeInTheDocument();
    expect(ended.getByText('Deleted sales channel')).toBeInTheDocument();
    expect(ended.getByText(/by the link in an e-mail$/)).toBeInTheDocument();
    expect(ended.queryByText('Not withdrawn')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('is in the administrator’s language', async () => {
    render([consent({ withdrawnAt: '2026-12-02T10:00:00.000Z', withdrawalSource: 'sender_changed' })], 'pl');
    expect(await screen.findByText(/zastąpiona zgodą na nową nazwę nadawcy$/)).toBeInTheDocument();
    expect(screen.getByText(/przy składaniu zamówienia$/)).toBeInTheDocument();
  });

  it('says so when there is none', async () => {
    render([]);
    expect(await screen.findByText('No consents.')).toBeInTheDocument();
  });
});
