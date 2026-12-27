import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { InlineRichText, SubscriberConsentRecord, SubscriberDetail } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';

/**
 * `specs/196-newsletter-consents/` T084 (US4-1, US4-2, FR-022) — the subscriber
 * detail lists every consent record newest first: the code and type, the text
 * exactly as shown (rendered, links visible), the language, when and where it
 * was given, and when it was withdrawn. A subscriber whose consent predates
 * itemised records is told so, and no record is invented for it.
 */

const perms = vi.hoisted(() => ({ granted: ['newsletter:read'] as string[] }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    useAuth: () => ({ hasPermission: (code: string) => perms.granted.includes(code) }),
    apiClient: {
      ...actual.apiClient,
      get: async () => ({ data: [{ id: 'ch-b2c', code: 'b2c', name: { 'en-US': 'Retail shop' }, active: true }] }),
    },
  };
});

const client = vi.hoisted(() => ({ getSubscriber: vi.fn() }));
vi.mock('../../../../packages/modules/newsletter/src/admin/api/newsletter-client', () => ({ newsletterClient: client }));

const { SubscriberDetailPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/SubscriberDetailPage');

const own = shippedModuleBundle('newsletter', 'en').newsletter as Record<string, string>;
function key(k: string, params: Record<string, string | number> = {}): string {
  const value = own[k];
  if (!value) throw new Error(`newsletter/i18n/en.json carries no "${k}"`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
}

const LINKED: InlineRichText = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'I accept the ' },
        { type: 'text', text: 'privacy policy', marks: [{ type: 'link', attrs: { href: '/privacy-policy' } }] },
      ],
    },
  ],
};

function record(overrides: Partial<SubscriberConsentRecord>): SubscriberConsentRecord {
  return {
    id: 'r-x',
    code: 'newsletter_marketing',
    type: 'marketing',
    text: LINKED,
    language: 'pl-PL',
    salesChannelId: null,
    grantedAt: '2026-12-02T10:00:00.000Z',
    source: 'cms-block',
    withdrawnAt: null,
    ...overrides,
  };
}

function detail(overrides: Partial<SubscriberDetail>): SubscriberDetail {
  return {
    id: 's-1',
    email: 'reader@example.test',
    status: 'active',
    source: 'cms-block',
    salesChannelId: null,
    tags: [],
    consentAt: '2026-12-02T10:00:00.000Z',
    createdAt: '2025-01-01T10:00:00.000Z',
    customerAccountId: null,
    verifiedBy: null,
    customFields: {},
    language: null,
    confirmedAt: null,
    unsubscribedAt: null,
    unsubscribeReason: null,
    deactivatedAt: null,
    version: 1,
    updatedAt: '2026-12-02T10:00:00.000Z',
    consents: [],
    consentWithoutRecords: false,
    ...overrides,
  };
}

function mount(): void {
  renderWithI18n(
    <MemoryRouter initialEntries={['/newsletter/subscribers/s-1']}>
      <Routes>
        <Route path="/newsletter/subscribers/:id" element={<SubscriberDetailPage />} />
      </Routes>
    </MemoryRouter>,
    { ...shippedModuleBundle('newsletter', 'en'), ...shippedCoreBundle('en') },
  );
}

describe('SubscriberDetailPage (T084)', () => {
  beforeEach(() => {
    perms.granted = ['newsletter:read'];
    client.getSubscriber.mockReset();
  });
  afterEach(cleanup);

  it('lists every record newest first, with its text rendered, type and source labels, language, and withdrawal', async () => {
    client.getSubscriber.mockResolvedValue(
      detail({
        consents: [
          record({ id: 'r-new', code: 'privacy_policy', type: 'privacy', source: 'account', grantedAt: '2026-12-02T10:00:00.000Z' }),
          record({ id: 'r-old', grantedAt: '2026-06-01T10:00:00.000Z', withdrawnAt: '2026-07-01T10:00:00.000Z' }),
        ],
      }),
    );
    mount();

    const region = await screen.findByRole('region', { name: key('subscriber.consents.title') });
    const items = within(region).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('privacy_policy');
    expect(items[0]).toHaveTextContent(key('consentType.privacy'));
    expect(items[0]).toHaveTextContent(key('consentSource.account'));
    expect(items[0]).toHaveTextContent('pl-PL');
    expect(items[0]).toHaveTextContent(key('subscriber.consents.notWithdrawn'));
    expect(items[1]).toHaveTextContent('newsletter_marketing');
    expect(items[1]).toHaveTextContent(key('consentType.marketing'));
    expect(items[1]).toHaveTextContent(key('consentSource.cms-block'));
    expect(items[1]).not.toHaveTextContent(key('subscriber.consents.notWithdrawn'));
    expect(items[1]).toHaveTextContent(/2026/);
    // The text as the person saw it: the link is a link.
    const link = within(items[0]!).getByRole('link', { name: 'privacy policy' });
    expect(link).toHaveAttribute('href', '/privacy-policy');
  });

  it('says a pre-feature consent was recorded on its date without itemised text, and invents no record (US4-2)', async () => {
    client.getSubscriber.mockResolvedValue(
      detail({ consentAt: '2025-03-04T10:00:00.000Z', consents: [], consentWithoutRecords: true }),
    );
    mount();

    const region = await screen.findByRole('region', { name: key('subscriber.consents.title') });
    expect(within(region).queryAllByRole('listitem')).toHaveLength(0);
    const legacy = within(region).getByText((text) => text.startsWith(key('subscriber.consents.legacy', { date: '§' }).split('§')[0]!));
    expect(legacy.textContent).toMatch(/2025/);
    expect(within(region).queryByText(key('subscriber.consents.empty'))).toBeNull();
  });

  it('names the channel of each consent and the language, and says which are not known (issue #3176)', async () => {
    client.getSubscriber.mockResolvedValue(
      detail({
        language: 'de-DE',
        consents: [
          record({ id: 'r-1', salesChannelId: 'ch-b2c' }),
          record({ id: 'r-2', salesChannelId: 'ch-deleted' }),
          record({ id: 'r-3' }),
        ],
      }),
    );
    mount();
    expect(await screen.findByText('Retail shop')).toBeInTheDocument();
    const items = screen.getAllByRole('listitem');
    expect(items[1]).toHaveTextContent(key('subscriber.consents.channelGone'));
    expect(items[2]).toHaveTextContent(key('subscriber.consents.channelUnknown'));
    // The consent records below name a language too.
    expect(screen.getAllByText(key('subscriber.field.language'))[0]!.parentElement).toHaveTextContent('de-DE');
  });

  describe('the customer account (issue #3511)', () => {
    const open = () => screen.queryByRole('link', { name: key('subscriber.customer.open') });
    const waits = () => screen.queryByRole('link', { name: key('subscriber.verifiedBy.open') });

    it('links to the account the subscriber belongs to, and to the one that verified the address', async () => {
      perms.granted = ['newsletter:read', 'customers:read'];
      client.getSubscriber.mockResolvedValue(detail({ customerAccountId: 'a-1', verifiedBy: { customerAccountId: 'a-2' } }));
      mount();
      expect(await screen.findByText(key('subscriber.verifiedBy.other'))).toBeInTheDocument();
      expect(open()).toHaveAttribute('href', '/customers/a-1');
      expect(waits()).toHaveAttribute('href', '/customers/a-2');
    });

    it('says it without a link to an operator who may not open the account', async () => {
      client.getSubscriber.mockResolvedValue(detail({ customerAccountId: 'a-1', verifiedBy: { customerAccountId: 'a-2' } }));
      mount();
      expect(await screen.findByText(key('subscriber.verifiedBy.other'))).toBeInTheDocument();
      expect(screen.getByText(key('subscriber.customer.linked'))).toBeInTheDocument();
      expect(open()).toBeNull();
      expect(waits()).toBeNull();
    });

    it('says it without a link when the account is out of reach, also of a subscriber nobody owns', async () => {
      perms.granted = ['newsletter:read', 'customers:read'];
      client.getSubscriber.mockResolvedValue(detail({ verifiedBy: { customerAccountId: null } }));
      mount();
      expect(await screen.findByText(key('subscriber.verifiedBy.unowned'))).toBeInTheDocument();
      expect(screen.getByText(key('subscriber.customer.none'))).toBeInTheDocument();
      expect(waits()).toBeNull();
    });

    it('says nothing when nobody else has verified the address', async () => {
      client.getSubscriber.mockResolvedValue(detail({ customerAccountId: 'a-1' }));
      mount();
      await screen.findByText(key('subscriber.customer.linked'));
      expect(screen.queryByText(key('subscriber.verifiedBy.other'))).toBeNull();
    });
  });

  it('says plainly when nothing is recorded', async () => {
    client.getSubscriber.mockResolvedValue(detail({ consentAt: null, consents: [], consentWithoutRecords: false }));
    mount();
    expect(await screen.findByText(key('subscriber.consents.empty'))).toBeInTheDocument();
  });

  it('answers a subscriber out of reach or gone with a not-found message', async () => {
    client.getSubscriber.mockRejectedValue(new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Subscriber not found.' } } as never));
    mount();
    expect(await screen.findByText(key('subscriber.notFound'))).toBeInTheDocument();
  });

  it('shows nothing to an operator without newsletter:read', async () => {
    perms.granted = [];
    client.getSubscriber.mockResolvedValue(detail({}));
    mount();
    expect(await screen.findByText(key('common.noPermission'))).toBeInTheDocument();
    expect(client.getSubscriber).not.toHaveBeenCalled();
  });
});
