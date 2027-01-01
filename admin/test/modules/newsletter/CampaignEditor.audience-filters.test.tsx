import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { CampaignDetail } from '@endora-commerce/contracts';
import en from '../../../../packages/modules/newsletter/i18n/en.json';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/** Issue #3176 — the two audience filters of a campaign, their live count, and why a campaign failed. */

installOffsetParentShim();

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn(), estimate: vi.fn(), send: vi.fn(), channels: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  useAuth: () => ({ hasPermission: () => true }),
}));
vi.mock('@endora-commerce/admin-kit/components', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>('@endora-commerce/admin-kit/components')),
  useSalesChannelOptions: () => api.channels(),
  useChannelLanguages: () => ({ languages: ['en-US', 'pl-PL'] }),
}));
vi.mock('@endora-commerce/page-builder-admin/email', () => ({
  emailEmbedsIn: () => ({ blocks: {}, templates: {} }),
  previewNode: () => null,
  EmailEditorPane: (): ReactNode => <div />,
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
    getProvider: async () => ({ configured: true }),
    getCampaign: api.get,
    getCampaignGroup: async () => ({ items: [] }),
    updateCampaign: api.update,
    estimateCampaignAudience: api.estimate,
    sendCampaign: api.send,
  },
}));

const { CampaignEditor } = await import('../../../../packages/modules/newsletter/src/admin/pages/CampaignEditor');

const ID = '11111111-1111-4111-8111-111111111111';
const PL = '22222222-2222-4222-8222-222222222222';
const DE = '33333333-3333-4333-8333-333333333333';

const detail = (more: Partial<CampaignDetail> = {}): CampaignDetail => ({
  id: ID, name: 'November', subject: 'Winter prices', status: 'draft', targetType: 'all', scheduledAt: null,
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', content: { root: { props: {} }, content: [] },
  salesChannelId: null, language: 'en-US', targetTagIds: [], audienceByChannel: false, audienceByLanguage: false, trackingEnabled: true,
  audienceEstimate: 10, audienceLeftOut: { otherChannel: 0, channelUnknown: 0, consentMissing: 0, languageUnknown: 0 }, failureReason: null, stats: null, version: 3, ...more,
});
const ready = (...channels: Array<{ id: string; label: string; active?: boolean }>) => ({
  status: 'ready', retry: () => undefined, channels: channels.map((c) => ({ code: c.label, active: true, ...c })),
});
const OPEN = en['campaign.filter.channel.off'];
const ALWAYS = en['campaign.filter.channel.always'];
const byChannel = () => screen.queryByRole('checkbox', { name: en['campaign.filter.channel'] });
const byLanguage = () => screen.getByRole('checkbox', { name: /whose language is English \(United States\)/ });

async function open(campaign: CampaignDetail): Promise<void> {
  api.get.mockResolvedValue(campaign);
  renderWithI18n(
    <MemoryRouter initialEntries={[`/newsletter/campaigns/${ID}`]}>
      <Routes>
        <Route path="/newsletter/campaigns/:id" element={<CampaignEditor />} />
      </Routes>
    </MemoryRouter>,
    { newsletter: en },
  );
  await screen.findByDisplayValue('November');
}

describe('CampaignEditor — audience filters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.channels.mockReturnValue(ready({ id: PL, label: 'Poland' }, { id: DE, label: 'Germany', active: false }));
    api.estimate.mockResolvedValue({ count: 10, leftOut: { otherChannel: 0, channelUnknown: 0, consentMissing: 0, languageUnknown: 0 } });
    api.update.mockImplementation(async (_id: string, body: object) => detail({ ...body, version: 4 } as Partial<CampaignDetail>));
  });

  it('says in a shop with several channels who never gets the campaign, and who does while the filter is off', async () => {
    const user = userEvent.setup();
    await open(detail());
    expect(screen.getByText(OPEN)).toBeInTheDocument();
    expect(byChannel()).toBeDisabled();
    await user.selectOptions(screen.getByRole('combobox', { name: en['campaign.field.salesChannel'] }), PL);
    expect(screen.getByText(OPEN)).toBeInTheDocument();
    await user.click(byChannel()!);
    expect(screen.queryByText(OPEN)).toBeNull();
    expect(screen.getByText(ALWAYS)).toBeInTheDocument();
  });

  it('offers no channel in a shop with one', async () => {
    api.channels.mockReturnValue(ready({ id: PL, label: 'Poland' }));
    await open(detail());
    expect(byChannel()).toBeNull();
    expect(screen.queryByText(OPEN)).toBeNull();
    expect(byLanguage()).toBeEnabled();
  });

  it.each([
    ['in a shop with one', ready({ id: PL, label: 'Poland' })],
    ['while the channels load', { status: 'loading', retry: () => undefined, channels: [] }],
    ['when they were not read', { status: 'error', retry: () => undefined, channels: [] }],
  ])('shows a channel that is set, and takes it off: %s', async (_when, options) => {
    const user = userEvent.setup();
    api.channels.mockReturnValue(options);
    await open(detail({ salesChannelId: PL }));
    const field = screen.getByRole('combobox', { name: en['campaign.field.salesChannel'] });
    expect(field).toHaveValue(PL);
    await user.selectOptions(field, '');
    await user.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![1]).toMatchObject({ salesChannelId: null });
  });

  it('counts the audience as it is chosen, before it is saved, and names who is left out', async () => {
    const user = userEvent.setup();
    await open(detail({ salesChannelId: PL }));
    expect(await screen.findByText('Reaches 10 subscribers.')).toBeInTheDocument();
    api.estimate.mockResolvedValue({ count: 1, leftOut: { otherChannel: 4, channelUnknown: 7, consentMissing: 5, languageUnknown: 2 } });
    await user.click(byChannel()!);
    await user.click(byLanguage());
    expect(await screen.findByText('Reaches 1 subscriber.')).toBeInTheDocument();
    expect(screen.getByText(/only in another sales channel: 4\./)).toBeInTheDocument();
    expect(screen.getByText(/the sales channel of their marketing consent is not known: 7\./)).toBeInTheDocument();
    expect(screen.getByText(/no marketing consent is recorded for them: 5\./)).toBeInTheDocument();
    expect(screen.getByText(/their language is not known: 2\./)).toBeInTheDocument();
    expect(api.estimate).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetType: 'all', salesChannelId: PL, language: 'en-US', audienceByChannel: true, audienceByLanguage: true }),
    );
    expect(api.update).not.toHaveBeenCalled();
  });

  it('says that it counts, and that the count could not be read', async () => {
    const user = userEvent.setup();
    api.estimate.mockRejectedValue(new Error('down'));
    await open(detail());
    expect(screen.getByText(en['campaign.estimate.loading'])).toBeInTheDocument();
    expect(await screen.findByText(en['campaign.estimate.failed'])).toBeInTheDocument();
    api.estimate.mockResolvedValue({ count: 1, leftOut: { otherChannel: 0, channelUnknown: 0, consentMissing: 0, languageUnknown: 0 } });
    await user.click(byLanguage());
    expect(await screen.findByText('Reaches 1 subscriber.')).toBeInTheDocument();
    expect(screen.queryByText(en['campaign.estimate.failed'])).toBeNull();
  });

  it('saves the filters, and taking the channel off switches its filter off', async () => {
    const user = userEvent.setup();
    await open(detail({ salesChannelId: PL, audienceByChannel: true }));
    expect(byChannel()).toBeChecked();
    await user.selectOptions(screen.getByRole('combobox', { name: en['campaign.field.salesChannel'] }), '');
    expect(byChannel()).not.toBeChecked();
    await user.click(byLanguage());
    await user.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![1]).toMatchObject({ salesChannelId: null, audienceByChannel: false, audienceByLanguage: true, expectedVersion: 3 });
  });

  it('names the filters and the count in the confirmation', async () => {
    const user = userEvent.setup();
    await open(detail({ salesChannelId: PL, audienceByChannel: true, audienceByLanguage: true }));
    await user.click(screen.getByRole('button', { name: en['campaign.action.send'] }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('10 subscribers');
    expect(dialog).toHaveTextContent('all active subscribers, with a marketing consent given in Poland, whose language is English (United States)');
    expect(within(dialog).getByRole('button', { name: 'Send to 10 subscribers' })).toBeInTheDocument();
  });

  it('keeps a channel that is switched off or deleted readable', async () => {
    await open(detail({ salesChannelId: '44444444-4444-4444-8444-444444444444' }));
    const picker = screen.getByRole('combobox', { name: en['campaign.field.salesChannel'] });
    expect(within(picker).getByRole('option', { selected: true })).toHaveTextContent('Deleted channel');
    expect(within(picker).getByRole('option', { name: 'Germany (switched off)' })).toBeInTheDocument();
  });

  it.each([
    ['failed', 'channel_unavailable', en['campaign.failure.channel_unavailable']],
    ['failed', 'too_late', en['campaign.failure.too_late']],
    ['failed', null, en['campaign.failure.unknown']],
    ['sent', 'audience_empty', en['campaign.failure.audience_empty']],
    ['partially_failed', null, en['campaign.failure.partial']],
  ] as const)('says why a campaign is %s (%s)', async (status, failureReason, sentence) => {
    await open(detail({ status, failureReason, audienceEstimate: null, audienceLeftOut: null }));
    expect(screen.getByText(sentence, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(OPEN)).toBeNull();
    expect(api.estimate).not.toHaveBeenCalled();
  });
});
