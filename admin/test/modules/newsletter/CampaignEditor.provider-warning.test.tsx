import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { CampaignDetail, ProviderConfig } from '@endora-commerce/contracts';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { answerConfirm } from '../../helpers/confirm-dialog';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * Issue #1394 — with no usable sending provider the send was refused only
 * after the operator pressed *Send* and confirmed. The editor now says so
 * up front, with a way to the setting that fixes it; and a campaign whose
 * sends failed says so instead of reading "sent".
 */

installOffsetParentShim();

const getCampaign = vi.fn();
const getProvider = vi.fn();
const updateCampaign = vi.fn();
const sendCampaign = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, useAuth: () => ({ hasPermission: () => true }) };
});

vi.mock('@endora-commerce/page-builder-admin/email', () => ({
  emailEmbedsIn: () => ({ blocks: {}, templates: {} }),
  previewNode: () => null,
  EmailEditorPane: (): ReactNode => <div data-testid="email-canvas" />,
  EmailSubjectWithVariables: ({ value }: { value: string }): ReactNode => <input aria-label="subject" value={value} readOnly />,
  EmailVariablesProvider: ({ children }: { children: ReactNode }): ReactNode => <>{children}</>,
  listEmailTemplatesForApply: async () => [],
  loadEmailTemplateCanvas: async () => null,
  saveCanvasAsEmailTemplate: async () => undefined,
  mergeEmailVariables: () => [],
}));

vi.mock('../../../../packages/modules/newsletter/src/admin/api/newsletter-client', () => ({
  newsletterClient: {
    listTags: async () => ({ items: [] }),
    listCustomFields: async () => ({ items: [] }),
    listSubscribers: async () => ({ items: [] }),
    getCampaign: (...args: unknown[]) => getCampaign(...args),
    getCampaignGroup: async () => ({ items: [] }),
    getProvider: (...args: unknown[]) => getProvider(...args),
    updateCampaign: (...args: unknown[]) => updateCampaign(...args),
    setCampaignGroup: vi.fn(),
    createCampaign: vi.fn(),
    previewCampaign: vi.fn(),
    sendCampaign: (...args: unknown[]) => sendCampaign(...args),
  },
}));

const { CampaignEditor } = await import('../../../../packages/modules/newsletter/src/admin/pages/CampaignEditor');
const { campaignStatusLabels } = await import('../../../../packages/modules/newsletter/src/admin/lib/labels');

const ID = '11111111-1111-4111-8111-111111111111';

function detail(overrides: Partial<CampaignDetail> = {}): CampaignDetail {
  return {
    id: ID,
    name: 'November',
    subject: 'Winter prices',
    status: 'draft',
    targetType: 'all',
    scheduledAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    content: { root: { props: {} }, content: [] },
    salesChannelId: null,
    language: 'en-US',
    targetTagIds: [],
    audienceByChannel: false,
    audienceByLanguage: false,
    trackingEnabled: true,
    audienceEstimate: 12,
    audienceLeftOut: { otherChannel: 0, channelUnknown: 0, consentMissing: 0, languageUnknown: 0 },
    failureReason: null,
    stats: null,
    version: 3,
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function provider(configured: boolean): ProviderConfig {
  return { sender: { fromEmail: 'news@shop.test', fromName: 'Shop' }, rateLimitPerSecond: 14, configured };
}

const BUNDLE = {
  newsletter: {
    ...passthroughBundle('newsletter', [
      'campaign.action.send',
      'campaign.send.title',
      'campaign.send.notice.sent',
      'campaign.send.notice.queued',
      'campaign.send.notice.failed',
      'campaign.send.notice.partiallyFailed',
      'campaign.send.failed',
      'campaign.send.audience.all',
      'campaign.settings.title',
      'campaign.field.audience',
      'campaign.provider.missing',
      'campaign.provider.missingLink',
      'campaign.status.failed',
      'campaign.status.partially_failed',
    ]).newsletter,
    'campaign.send.message.other': '{subject} → {count} ({audience})',
    'campaign.send.confirm.other': 'Send to {count} subscribers',
    'email.strayVariables': 'as they stand: {list}',
  },
  ...passthroughBundle('core', ['common.action.cancel', 'common.confirm.title']),
};

beforeEach(() => {
  getCampaign.mockReset().mockResolvedValue(detail({ version: 2 }));
  getProvider.mockReset().mockResolvedValue(provider(true));
  updateCampaign.mockReset().mockResolvedValue(detail());
  sendCampaign.mockReset();
});

async function renderEditor(): Promise<void> {
  renderWithI18n(
    <MemoryRouter initialEntries={[`/newsletter/campaigns/${ID}`]}>
      <Routes>
        <Route path="/newsletter/campaigns/:id" element={<CampaignEditor />} />
      </Routes>
    </MemoryRouter>,
    BUNDLE,
  );
  await waitFor(() => expect(getCampaign).toHaveBeenCalled());
  await screen.findByDisplayValue('Winter prices');
}

describe('CampaignEditor — no sending provider (#1394)', () => {
  it('warns before Send when no usable provider is configured, linking to the newsletter settings', async () => {
    getProvider.mockResolvedValue(provider(false));
    await renderEditor();

    const message = await screen.findByText('campaign.provider.missing');
    const link = within(message).getByRole('link', { name: 'campaign.provider.missingLink' });
    expect(link).toHaveAttribute('href', '/settings?group=newsletter');
  });

  it('says nothing when a provider is configured', async () => {
    await renderEditor();
    await waitFor(() => expect(getProvider).toHaveBeenCalled());
    expect(screen.queryByText('campaign.provider.missing')).toBeNull();
  });

  it('says nothing when the provider status cannot be read — the send still checks', async () => {
    getProvider.mockRejectedValue(new Error('offline'));
    await renderEditor();
    await waitFor(() => expect(getProvider).toHaveBeenCalled());
    expect(screen.queryByText('campaign.provider.missing')).toBeNull();
  });

  it('does not warn on a campaign that can no longer be sent', async () => {
    getProvider.mockResolvedValue(provider(false));
    getCampaign.mockResolvedValue(detail({ status: 'sent' }));
    await renderEditor();
    await waitFor(() => expect(getProvider).toHaveBeenCalled());
    expect(screen.queryByText('campaign.provider.missing')).toBeNull();
  });
});

describe('CampaignEditor — a send whose messages failed (#1394)', () => {
  it('reports a failed send as failed, not as sent', async () => {
    sendCampaign.mockResolvedValue(detail({ status: 'failed', version: 4 }));
    await renderEditor();
    await userEvent.click(screen.getByRole('button', { name: 'campaign.action.send' }));
    await answerConfirm(true);
    expect(await screen.findByText('campaign.send.notice.failed')).toBeInTheDocument();
    expect(screen.queryByText('campaign.send.notice.sent')).toBeNull();
  });

  it('reports a partly failed send as such', async () => {
    sendCampaign.mockResolvedValue(detail({ status: 'partially_failed', version: 4 }));
    await renderEditor();
    await userEvent.click(screen.getByRole('button', { name: 'campaign.action.send' }));
    await answerConfirm(true);
    expect(await screen.findByText('campaign.send.notice.partiallyFailed')).toBeInTheDocument();
  });

  it('labels the failed end states on the campaign list', () => {
    const t = (key: string): string => `t:${key}`;
    expect(campaignStatusLabels.label(t, 'failed')).toBe('t:campaign.status.failed');
    expect(campaignStatusLabels.label(t, 'partially_failed')).toBe('t:campaign.status.partially_failed');
  });
});

describe('CampaignEditor — a variable written without var (#3179)', () => {
  const content = { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text: 'Hi {{subscriber.email}}' } }] };

  it('names it before the campaign is sent', async () => {
    getCampaign.mockResolvedValue(detail({ subject: 'Winter prices', content: { ...content, root: { props: { title: '{{channel.id}}' } } } }));
    await renderEditor();
    expect(await screen.findByText('as they stand: {{channel.id}}, {{subscriber.email}}')).toBeTruthy();
  });

  it('says nothing of a campaign that is sent', async () => {
    getCampaign.mockResolvedValue(detail({ status: 'sent', content }));
    await renderEditor();
    expect(screen.queryByText(/as they stand/)).toBeNull();
  });
});
