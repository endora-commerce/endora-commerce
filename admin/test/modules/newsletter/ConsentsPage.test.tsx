import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { InlineRichText, NewsletterConsentDefinition } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * `specs/196-newsletter-consents/` T028 — the Consents list (US2, FR-025):
 * each definition's type, required and active state, its channels, and the
 * *not yet reviewed* and untranslated badges (US2-3); reordering through the
 * move endpoint; a granted consent that cannot be deleted offers deactivation
 * instead (US2-2); an operator without `newsletter:write` sees no write control.
 */

installOffsetParentShim();

const perms = vi.hoisted(() => ({ granted: ['newsletter:read', 'newsletter:write'] as string[] }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, useAuth: () => ({ hasPermission: (code: string) => perms.granted.includes(code) }) };
});

const client = vi.hoisted(() => ({
  listConsents: vi.fn(),
  moveConsent: vi.fn(),
  deleteConsent: vi.fn(),
  updateConsent: vi.fn(),
}));
vi.mock('../../../../packages/modules/newsletter/src/admin/api/newsletter-client', () => ({ newsletterClient: client }));

const { ConsentsPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/ConsentsPage');

const TEXT: InlineRichText = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'I agree.' }] }] };

function definition(overrides: Partial<NewsletterConsentDefinition>): NewsletterConsentDefinition {
  return {
    id: 'id-x',
    code: 'x',
    type: 'marketing',
    texts: { 'en-US': TEXT, 'pl-PL': TEXT },
    required: false,
    active: true,
    position: 0,
    salesChannelIds: [],
    reviewed: true,
    granted: false,
    untranslatedLanguages: [],
    version: 1,
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
  };
}

const MARKETING = definition({ id: 'id-m', code: 'newsletter_marketing', required: true, reviewed: false, position: 0 });
const PRIVACY = definition({
  id: 'id-p',
  code: 'privacy_policy',
  type: 'privacy',
  position: 1,
  version: 4,
  texts: { 'en-US': TEXT },
  untranslatedLanguages: ['pl-PL'],
  salesChannelIds: ['c1'],
});
const RETIRED = definition({ id: 'id-r', code: 'old_terms', type: 'terms', position: 2, granted: true, version: 2 });

function list(items: NewsletterConsentDefinition[]) {
  return { items, defaultLanguage: 'en-US', languages: ['en-US', 'pl-PL'] };
}

const own = shippedModuleBundle('newsletter', 'en').newsletter as Record<string, string>;
const core = shippedCoreBundle('en').core as Record<string, string>;
function key(k: string, params: Record<string, string | number> = {}): string {
  const value = own[k];
  if (!value) throw new Error(`newsletter/i18n/en.json carries no "${k}"`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
}

function mount(): void {
  renderWithI18n(
    <MemoryRouter>
      <ConsentsPage />
    </MemoryRouter>,
    { ...shippedModuleBundle('newsletter', 'en'), ...shippedCoreBundle('en') },
  );
}

async function row(code: string): Promise<HTMLElement> {
  const cell = await screen.findByText(code);
  return (cell.closest('tr') ?? cell.closest('li')) as HTMLElement;
}

beforeEach(() => {
  perms.granted = ['newsletter:read', 'newsletter:write'];
  client.listConsents.mockReset().mockResolvedValue(list([MARKETING, PRIVACY, RETIRED]));
  client.moveConsent.mockReset().mockResolvedValue(list([PRIVACY, MARKETING, RETIRED]));
  client.deleteConsent.mockReset().mockResolvedValue(undefined);
  client.updateConsent.mockReset().mockResolvedValue({ ...PRIVACY, active: false });
});

afterEach(() => {
  cleanup();
});

describe('ConsentsPage (T028)', () => {
  it('lists each consent with its type, required and active state and channels, and the review and translation badges', async () => {
    mount();
    expect(screen.getByRole('heading', { level: 1, name: key('consents.title') })).toBeInTheDocument();

    const marketing = within(await row('newsletter_marketing'));
    expect(marketing.getByText(key('consentType.marketing'))).toBeInTheDocument();
    expect(marketing.getByText(key('consents.required.yes'))).toBeInTheDocument();
    expect(marketing.getByText(key('consents.status.active'))).toBeInTheDocument();
    expect(marketing.getByText(key('consents.channels.all'))).toBeInTheDocument();
    expect(marketing.getByText(key('consents.badge.notReviewed'))).toBeInTheDocument();

    const privacy = within(await row('privacy_policy'));
    expect(privacy.getByText(key('consentType.privacy'))).toBeInTheDocument();
    expect(privacy.getByText(key('consents.required.no'))).toBeInTheDocument();
    expect(privacy.getByText(key('consents.channels.some', { count: 1 }))).toBeInTheDocument();
    expect(privacy.getByText(key('consents.badge.untranslated', { languages: 'pl-PL' }))).toBeInTheDocument();
    expect(privacy.queryByText(key('consents.badge.notReviewed'))).toBeNull();
  });

  it('moves a consent through the move endpoint and shows the order the server answers', async () => {
    mount();
    const privacy = within(await row('privacy_policy'));
    const up = privacy.getAllByRole('button', { name: core['reorder.moveRowUp']!.replace('{name}', 'privacy_policy') });
    await userEvent.click(up[up.length - 1]!);
    await waitFor(() => expect(client.moveConsent).toHaveBeenCalledWith('id-p', { position: 0, expectedVersion: 4 }));
    await waitFor(() => {
      const codes = screen.getAllByText(/^(newsletter_marketing|privacy_policy|old_terms)$/).map((n) => n.textContent);
      expect(codes.indexOf('privacy_policy')).toBeLessThan(codes.indexOf('newsletter_marketing'));
    });
  });

  it('offers Deactivate rather than Delete for a consent that has been given', async () => {
    mount();
    const retired = within(await row('old_terms'));
    expect(retired.queryByRole('button', { name: core['common.action.delete']! })).toBeNull();
    await userEvent.click(retired.getByRole('button', { name: key('consents.action.deactivate') }));
    await waitFor(() => expect(client.updateConsent).toHaveBeenCalledWith('id-r', { expectedVersion: 2, active: false }));
  });

  it('shows the refusal when a consent was given meanwhile, and offers Deactivate (US2-2)', async () => {
    client.deleteConsent.mockRejectedValue(
      new ApiError(409, {
        error: { code: 'NEWSLETTER_CONSENT_GRANTED', message: 'Consent "privacy_policy" has been given.', details: { consentCode: 'privacy_policy' } },
      } as never),
    );
    mount();
    const privacy = within(await row('privacy_policy'));
    await userEvent.click(privacy.getByRole('button', { name: core['common.action.delete']! }));
    const dialog = await screen.findByRole('dialog');
    const buttons = within(dialog).getAllByRole('button');
    await userEvent.click(buttons[buttons.length - 1]!);

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Consent "privacy_policy" has been given.');
    await userEvent.click(within(notice).getByRole('button', { name: key('consents.action.deactivate') }));
    await waitFor(() => expect(client.updateConsent).toHaveBeenCalledWith('id-p', { expectedVersion: 4, active: false }));
  });

  it('deletes a never-given consent after asking', async () => {
    mount();
    const privacy = within(await row('privacy_policy'));
    await userEvent.click(privacy.getByRole('button', { name: core['common.action.delete']! }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName(key('consents.delete.title'));
    await userEvent.click(within(dialog).getByRole('button', { name: key('consents.delete.action') }));
    await waitFor(() => expect(client.deleteConsent).toHaveBeenCalledWith('id-p'));
    await waitFor(() => expect(client.listConsents).toHaveBeenCalledTimes(2));
  });

  it('shows a read-only operator no write control', async () => {
    perms.granted = ['newsletter:read'];
    mount();
    const privacy = within(await row('privacy_policy'));
    expect(screen.queryByRole('link', { name: key('consents.new') })).toBeNull();
    expect(privacy.queryByRole('button', { name: core['common.action.delete']! })).toBeNull();
    expect(privacy.queryByRole('button', { name: /up$/ })).toBeNull();
    expect(within(await row('old_terms')).queryByRole('button', { name: key('consents.action.deactivate') })).toBeNull();
  });
});
