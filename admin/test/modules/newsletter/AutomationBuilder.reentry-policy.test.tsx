import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { AutomationDetail } from '@endora-commerce/contracts';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import newsletterEn from '../../../../packages/modules/newsletter/i18n/en.json';

/**
 * Issue #2466 — the automation builder says whether a subscriber can enter the
 * automation again (`reentryPolicy`): a radio group in the Trigger card, part of
 * the builder's draft, sent on Save, read-only without `newsletter:write`.
 */

const auth = vi.hoisted(() => ({ canWrite: true }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    useAuth: () => ({ hasPermission: (code: string) => code !== 'newsletter:write' || auth.canWrite }),
  };
});

vi.mock('@endora-commerce/page-builder-admin/email', () => ({
  emailEmbedsIn: () => ({ blocks: {}, templates: {} }),
  previewNode: () => null,
  EmailEditorPane: (): ReactNode => <div data-testid="email-canvas" />,
  EmailSubjectWithVariables: ({ id, value }: { id: string; value: string }): ReactNode => (
    <input id={id} value={value} readOnly />
  ),
  EmailVariablesProvider: ({ children }: { children: ReactNode }): ReactNode => <>{children}</>,
  listEmailTemplatesForApply: async () => [],
  loadEmailTemplateCanvas: async () => null,
  saveCanvasAsEmailTemplate: async () => undefined,
  mergeEmailVariables: () => [],
}));

const client = vi.hoisted(() => ({
  getAutomation: vi.fn(),
  listAutomations: vi.fn(),
  createAutomation: vi.fn(),
  updateAutomation: vi.fn(),
}));

vi.mock('../../../../packages/modules/newsletter/src/admin/api/newsletter-client', () => ({
  newsletterClient: {
    listTags: async () => ({ items: [] }),
    listCustomFields: async () => ({ items: [] }),
    getAutomation: client.getAutomation,
    listAutomations: client.listAutomations,
    createAutomation: client.createAutomation,
    updateAutomation: client.updateAutomation,
    activateAutomation: vi.fn(),
  },
}));

const { apiClient } = await import('@endora-commerce/admin-kit/lib');
const { AutomationsPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/AutomationsPage');
const { AutomationBuilder } = await import('../../../../packages/modules/newsletter/src/admin/pages/AutomationBuilder');

const ID = '22222222-2222-4222-8222-222222222222';
const NEW_ID = '33333333-3333-4333-8333-333333333333';

const STORED: AutomationDetail = {
  id: ID,
  name: 'Welcome',
  status: 'draft',
  triggerType: 'all',
  stepCount: 1,
  sendsOnActivation: 0,
  triggerTagIds: [],
  salesChannelId: null,
  language: 'en-US',
  reentryPolicy: 'every_trigger',
  runs: { active: 1200, completed: 3, cancelled: 2, expired: 4 },
  steps: [{ type: 'send', subject: 'Hello', content: { root: { props: {} }, content: [] } }],
  version: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

// The newsletter keys come from `en.json` itself, so a re-entry key missing there fails these cases.
const BUNDLE = {
  ...passthroughBundle('newsletter', Object.keys(newsletterEn)),
  ...passthroughBundle('core', [
    'common.action.save',
    'methodSalesChannels.loadError',
    'methodSalesChannels.retry',
    'form.unsavedChanges.hint',
    'form.unsavedChanges.title',
    'form.unsavedChanges.body',
    'form.unsavedChanges.stay',
    'form.unsavedChanges.discard',
    'form.unsavedChanges.save',
  ]),
};

beforeEach(() => {
  vi.restoreAllMocks();
  auth.canWrite = true;
  client.getAutomation.mockReset().mockResolvedValue(STORED);
  client.createAutomation.mockReset().mockResolvedValue({ ...STORED, id: NEW_ID, reentryPolicy: 'once' });
  client.updateAutomation.mockReset().mockResolvedValue({ ...STORED, reentryPolicy: 'once', version: 2 });
  vi.spyOn(apiClient, 'get').mockResolvedValue({ data: [{ id: NEW_ID, code: 'main', name: { en: 'Main' }, active: true, systemDefault: true }] });
});

function renderBuilder(path: string): void {
  renderWithI18n(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/newsletter/automations/:id" element={<AutomationBuilder />} />
      </Routes>
      {/* A link elsewhere in the shell: leaving through it asks Save / Discard / Stay, and the
          builder stays mounted afterwards because the link itself goes nowhere. */}
      <a href="/newsletter/campaigns" onClick={(e) => e.preventDefault()}>
        Campaigns
      </a>
    </MemoryRouter>,
    BUNDLE,
  );
}

async function renderStored(): Promise<void> {
  renderBuilder(`/newsletter/automations/${ID}`);
  await screen.findByDisplayValue('Welcome');
}

function reentryGroup(): HTMLElement {
  return screen.getByRole('group', { name: 'automation.field.reentry' });
}

function radio(name: 'automation.reentry.once' | 'automation.reentry.every_trigger'): HTMLElement {
  return within(reentryGroup()).getByRole('radio', { name });
}

describe('AutomationBuilder — re-entry policy (#2466)', () => {
  it('loads a stored "every trigger" automation with that choice checked', async () => {
    await renderStored();
    expect(radio('automation.reentry.every_trigger')).toBeChecked();
    expect(radio('automation.reentry.once')).not.toBeChecked();
  });

  it('sends the chosen policy with the expected version when an automation is saved', async () => {
    await renderStored();
    await userEvent.click(radio('automation.reentry.once'));
    await userEvent.click(screen.getByRole('button', { name: 'common.action.save' }));

    await waitFor(() =>
      expect(client.updateAutomation).toHaveBeenCalledWith(
        ID,
        expect.objectContaining({ reentryPolicy: 'once', expectedVersion: 1 }),
      ),
    );
    expect(client.createAutomation).not.toHaveBeenCalled();
  });

  it('preselects "once" on a new automation and creates it with that policy', async () => {
    renderBuilder('/newsletter/automations/new');
    expect(await screen.findByRole('radio', { name: 'automation.reentry.once' })).toBeChecked();
    expect(radio('automation.reentry.every_trigger')).not.toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: 'common.action.save' }));

    await waitFor(() =>
      expect(client.createAutomation).toHaveBeenCalledWith(expect.objectContaining({ reentryPolicy: 'once' })),
    );
    expect(client.updateAutomation).not.toHaveBeenCalled();
  });

  it('counts a changed policy as an unsaved change, which Discard puts back', async () => {
    await renderStored();
    expect(screen.queryByText('form.unsavedChanges.hint')).toBeNull();

    await userEvent.click(radio('automation.reentry.once'));
    expect(screen.getByText('form.unsavedChanges.hint')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: 'Campaigns' }));
    await userEvent.click(await screen.findByRole('button', { name: 'form.unsavedChanges.discard' }));

    expect(radio('automation.reentry.every_trigger')).toBeChecked();
    expect(radio('automation.reentry.once')).not.toBeChecked();
    expect(screen.queryByText('form.unsavedChanges.hint')).toBeNull();
  });

  it('disables both choices without newsletter:write', async () => {
    auth.canWrite = false;
    await renderStored();
    expect(radio('automation.reentry.once')).toBeDisabled();
    expect(radio('automation.reentry.every_trigger')).toBeDisabled();
  });

  it('names the group by its label and describes each choice by its hint', async () => {
    await renderStored();
    expect(reentryGroup()).toBeInTheDocument();
    expect(radio('automation.reentry.once')).toHaveAccessibleDescription('automation.reentry.onceHint');
    expect(radio('automation.reentry.every_trigger')).toHaveAccessibleDescription(
      'automation.reentry.everyTriggerHint',
    );
  });
});

describe('AutomationBuilder — the subscribers in it (#3185)', () => {
  it('counts the runs, and says why some ended early', async () => {
    await renderStored();
    const counts = [...screen.getByText('automation.runs.active').closest('dl')!.querySelectorAll('dd')].map((dd) => dd.textContent);
    expect(counts).toEqual(['1,200', '3', '2', '4']);
    expect(screen.getByText('automation.runs.expiredHint')).toBeTruthy();
  });

  it('says beside Activate how many get their next message at once, and nothing when nobody does', async () => {
    client.getAutomation.mockResolvedValue({ ...STORED, status: 'paused', sendsOnActivation: 3 });
    await renderStored();
    const activate = () => screen.getByRole('button', { name: 'automations.action.activate' });
    expect(activate().getAttribute('aria-describedby')).toBe(screen.getByText('automations.sendsOnActivation').id);
    cleanup();
    client.getAutomation.mockResolvedValue({ ...STORED, status: 'paused' });
    await renderStored();
    expect(screen.queryByText('automations.sendsOnActivation')).toBeNull();
    expect(activate().hasAttribute('aria-describedby')).toBe(false);
  });

  it('says nothing of late steps when no run ended by one, and nothing at all for a new automation', async () => {
    client.getAutomation.mockResolvedValue({ ...STORED, runs: { ...STORED.runs, expired: 0 } });
    await renderStored();
    expect(screen.queryByText('automation.runs.expiredHint')).toBeNull();
    cleanup();
    renderBuilder('/newsletter/automations/new');
    expect(screen.queryByText('automation.runs.title')).toBeNull();
  });
});

describe('AutomationBuilder — the sales channel (#3590)', () => {
  const B2B = '55555555-5555-4555-8555-555555555555';
  const GONE = '66666666-6666-4666-8666-666666666666';
  const MAIN = { id: NEW_ID, code: 'main', name: { en: 'Main' }, active: true, systemDefault: true };
  const OTHER = { id: B2B, code: 'b2b', name: { en: 'B2B' }, active: true, systemDefault: false };
  const picker = () => screen.findByRole('combobox', { name: 'campaign.field.salesChannel' });
  const labels = async () => within(await picker()).getAllByRole('option').map((option) => option.textContent);
  const save = async () => {
    await waitFor(() => expect(screen.getByRole('button', { name: 'common.action.save' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'common.action.save' }));
  };

  function channels(...data: object[]): void {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data });
  }

  it('starts a new automation with the default channel, and stores it by name', async () => {
    channels(OTHER, MAIN);
    renderBuilder('/newsletter/automations/new');
    expect(await picker()).toHaveValue(NEW_ID);
    expect(await labels()).toEqual(['B2B', 'Main']);
    expect(screen.queryByText('form.unsavedChanges.hint')).toBeNull();
    expect(screen.getByText('automation.field.salesChannel.note')).toBeInTheDocument();
    await save();
    await waitFor(() => expect(client.createAutomation).toHaveBeenCalledWith(expect.objectContaining({ salesChannelId: NEW_ID })));
  });

  it('asks for the channel of a stored automation without one, and guesses none', async () => {
    channels(MAIN, OTHER);
    client.updateAutomation.mockImplementation(async (_id: string, body: object) => ({ ...STORED, ...body }));
    await renderStored();
    expect(await picker()).toHaveValue('');
    expect(await labels()).toEqual(['automation.field.salesChannel.choose', 'Main', 'B2B']);
    expect(screen.getByText('automation.salesChannel.missing')).toBeInTheDocument();
    await save();
    await waitFor(() => expect(client.updateAutomation).toHaveBeenLastCalledWith(ID, expect.objectContaining({ salesChannelId: null })));

    await userEvent.selectOptions(await picker(), B2B);
    expect(screen.queryByText('automation.salesChannel.missing')).toBeNull();
    expect(await labels()).toEqual(['Main', 'B2B']);
    expect(screen.getByText('form.unsavedChanges.hint')).toBeInTheDocument();
    await save();
    await waitFor(() => expect(client.updateAutomation).toHaveBeenLastCalledWith(ID, expect.objectContaining({ salesChannelId: B2B })));
    await waitFor(() => expect(screen.queryByText('form.unsavedChanges.hint')).toBeNull());
  });

  it('asks nothing in a shop with one channel', async () => {
    channels(MAIN);
    await renderStored();
    expect(screen.queryByRole('combobox', { name: 'campaign.field.salesChannel' })).toBeNull();
    expect(screen.queryByText('automation.salesChannel.missing')).toBeNull();
    cleanup();
    renderBuilder('/newsletter/automations/new');
    await screen.findByRole('radio', { name: 'automation.reentry.once' });
    await save();
    await waitFor(() => expect(client.createAutomation).toHaveBeenCalledWith(expect.objectContaining({ salesChannelId: NEW_ID })));
    expect(screen.queryByRole('combobox', { name: 'campaign.field.salesChannel' })).toBeNull();
  });

  it('stores the only channel of a shop when an automation without one is saved', async () => {
    channels(MAIN);
    await renderStored();
    expect(screen.queryByText('form.unsavedChanges.hint')).toBeNull();
    await save();
    await waitFor(() => expect(client.updateAutomation).toHaveBeenCalledWith(ID, expect.objectContaining({ salesChannelId: NEW_ID })));
  });

  it.each(['/newsletter/automations/new', `/newsletter/automations/${ID}`])('saves nothing without a channel until the channels are there: %s', async (path) => {
    const get = vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('down'));
    renderBuilder(path);
    expect(await screen.findByText('methodSalesChannels.loadError')).toBeInTheDocument();
    const button = () => screen.getByRole('button', { name: 'common.action.save' });
    expect(button()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'automations.action.activate' })).toBeDisabled();
    get.mockResolvedValue({ data: [MAIN, OTHER] });
    await userEvent.click(screen.getByRole('button', { name: 'methodSalesChannels.retry' }));
    await waitFor(() => expect(button()).toBeEnabled());
    expect(screen.queryByText('methodSalesChannels.loadError')).toBeNull();
  });

  it('describes the field by the sentence below it', async () => {
    channels(MAIN, OTHER);
    await renderStored();
    expect(await picker()).toHaveAccessibleDescription(expect.stringContaining('automation.salesChannel.missing'));
  });

  it('names a channel that was deleted', async () => {
    channels(MAIN);
    client.getAutomation.mockResolvedValue({ ...STORED, salesChannelId: GONE });
    await renderStored();
    expect(await picker()).toHaveValue(GONE);
    expect(await screen.findByRole('option', { name: 'campaign.field.salesChannel.missing' })).toBeInTheDocument();
  });

  it.each([
    ['two channels', [MAIN, OTHER], 1],
    ['one of two switched on', [MAIN, { ...OTHER, active: false }], 0],
  ])('says it in the list too: %s', async (_shop, data, lines) => {
    channels(...data);
    client.listAutomations.mockResolvedValue({ items: [STORED, { ...STORED, id: NEW_ID, name: 'B2B welcome', salesChannelId: B2B }] });
    renderWithI18n(<MemoryRouter><AutomationsPage /></MemoryRouter>, BUNDLE);
    await screen.findByRole('link', { name: 'B2B welcome' });
    await waitFor(() => expect(screen.queryAllByText('automation.salesChannel.missing')).toHaveLength(lines));
  });
});
