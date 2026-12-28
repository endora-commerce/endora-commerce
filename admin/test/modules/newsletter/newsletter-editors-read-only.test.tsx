import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3238 — a role holding `newsletter:read` without `newsletter:write`
 * opens a campaign or an automation: the screen says it is read-only and the
 * e-mail canvas is opened read-only, so the editor never counts as changed and
 * the back link leaves without a leave dialog. Send, Save and Activate are not
 * offered, nor Pause / Activate on the automations list or the provider test
 * message. The campaign's statistics stay one click away. With the write code,
 * the screens are as before.
 *
 * The canvas is a stub that keeps the shared pane's contract: an editable pane
 * hands its host the document it normalized when it loaded (a host that counts
 * that as an edit shows unsaved changes at once), a read-only pane calls
 * nothing.
 */

let granted = new Set<string>();
const paneProps: Array<Record<string, unknown>> = [];

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, useAuth: () => ({ hasPermission: (code: string) => granted.has(code) }) };
});

function CanvasStub(props: Record<string, unknown>): ReactElement {
  paneProps.push(props);
  const onChange = props['onChange'] as (data: unknown) => void;
  const readOnly = props['readOnly'] === true;
  const data = props['data'] as { root: { props: Record<string, unknown> }; content: unknown[] };
  useEffect(() => {
    // Each document the pane is handed is normalized once; the normalized one is left alone.
    if (readOnly || data.root.props['normalized'] === true) return;
    onChange({ ...data, root: { ...data.root, props: { ...data.root.props, normalized: true } } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, readOnly]);
  return <div data-testid="canvas-stub" />;
}

vi.mock('@endora-commerce/page-builder-admin/email', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/page-builder-admin/email')>(
    '@endora-commerce/page-builder-admin/email',
  );
  return { ...actual, EmailEditorPane: CanvasStub };
});

const { newsletterClient } = await import('../../../../packages/modules/newsletter/src/admin/api/newsletter-client');
const { CampaignEditor } = await import('../../../../packages/modules/newsletter/src/admin/pages/CampaignEditor');
const { AutomationBuilder } = await import('../../../../packages/modules/newsletter/src/admin/pages/AutomationBuilder');
const { AutomationsPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/AutomationsPage');
const { ProviderSettingsPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/ProviderSettingsPage');

function bundleOf(pkg: string): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(__dirname, `../../../../packages/modules/${pkg}/i18n/en.json`), 'utf8'),
  ) as Record<string, string>;
}
const core = bundleOf('_i18n');
const newsletter = bundleOf('newsletter');
const newsletterPl = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../packages/modules/newsletter/i18n/pl.json'), 'utf8'),
) as Record<string, string>;

function copy(key: string): string {
  const value = newsletter[key];
  if (!value) throw new Error(`newsletter/i18n/en.json carries no "${key}"`);
  return value;
}

const content = { root: { props: {} }, content: [] };
const campaign = {
  id: 'campaign-1',
  name: 'Autumn sale',
  language: 'en-US',
  subject: 'Autumn',
  content,
  targetType: 'all',
  targetTagIds: [],
  status: 'draft',
  version: 2,
  audienceEstimate: 10,
};
const automation = {
  id: 'automation-1',
  name: 'Welcome',
  language: 'en-US',
  triggerType: 'all',
  triggerTagIds: [], salesChannelId: null,
  reentryPolicy: 'once',
  status: 'paused',
  version: 3,
  steps: [{ id: 'step-1', type: 'send', subject: 'Hello', content }],
  runs: { active: 0, completed: 0, cancelled: 0, expired: 0 },
};

beforeEach(() => {
  paneProps.length = 0;
  vi.spyOn(newsletterClient, 'listTags').mockResolvedValue({ items: [] } as never);
  vi.spyOn(newsletterClient, 'listCustomFields').mockResolvedValue({ items: [] } as never);
  vi.spyOn(newsletterClient, 'listSubscribers').mockResolvedValue({ items: [] } as never);
  vi.spyOn(newsletterClient, 'getCampaignGroup').mockResolvedValue({ items: [] });
  vi.spyOn(newsletterClient, 'getCampaign').mockResolvedValue(campaign as never);
  vi.spyOn(newsletterClient, 'getAutomation').mockResolvedValue(automation as never);
  vi.spyOn(newsletterClient, 'getProvider').mockResolvedValue({
    configured: true,
    sender: { fromEmail: 'news@example.test', fromName: 'Shop' },
    rateLimitPerSecond: 5,
  } as never);
  vi.spyOn(newsletterClient, 'listAutomations').mockResolvedValue({
    items: [
      { id: 'automation-1', name: 'Welcome', triggerType: 'all', stepCount: 1, status: 'active' },
      { id: 'automation-2', name: 'Win back', triggerType: 'all', stepCount: 1, status: 'paused' },
    ],
  } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderAt(path: string, route: string, element: ReactElement, list: string): void {
  renderWithI18n(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={route} element={element} />
        <Route path={list} element={<p>List screen</p>} />
      </Routes>
    </MemoryRouter>,
    { core, newsletter },
  );
}

/** Lets the canvas's load-time effects run, so a click lands on the editor as loaded. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 50));
  });
}

const READER = ['newsletter:read'];
const WRITER = ['newsletter:read', 'newsletter:write'];

function openCampaign(): void {
  renderAt('/newsletter/campaigns/campaign-1', '/newsletter/campaigns/:id', <CampaignEditor />, '/newsletter/campaigns');
}
function openAutomation(): void {
  renderAt('/newsletter/automations/automation-1', '/newsletter/automations/:id', <AutomationBuilder />, '/newsletter/automations');
}

describe('CampaignEditor for a role without newsletter:write (issue #3238)', () => {
  it('says the campaign is read-only and opens the canvas read-only', async () => {
    granted = new Set(READER);
    openCampaign();
    expect(await screen.findByText(copy('common.readOnly'))).toBeInTheDocument();
    await screen.findByTestId('canvas-stub');
    expect(paneProps.length).toBeGreaterThan(0);
    expect(paneProps.every((props) => props['readOnly'] === true)).toBe(true);
  });

  it('ships the notice in Polish too', () => {
    expect(newsletterPl['common.readOnly']).toBeDefined();
    expect(newsletterPl['common.readOnly']).not.toBe(newsletter['common.readOnly']);
  });

  it('is not changed once loaded, and the back link leaves without a dialog', async () => {
    granted = new Set(READER);
    openCampaign();
    await screen.findByDisplayValue('Autumn sale');
    await screen.findByTestId('canvas-stub');
    await settle();
    fireEvent.click(screen.getByRole('link', { name: /Campaigns/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('List screen')).toBeInTheDocument();
  });

  it('offers no Save and no Send', async () => {
    granted = new Set(READER);
    openCampaign();
    await screen.findByDisplayValue('Autumn sale');
    expect(screen.queryByRole('button', { name: core['common.action.save']! })).toBeNull();
    expect(screen.queryByRole('button', { name: copy('campaign.action.send') })).toBeNull();
  });

  it('links to the statistics of an existing campaign', async () => {
    granted = new Set(READER);
    openCampaign();
    const stats = await screen.findByRole('link', { name: copy('campaign.action.stats') });
    expect(stats).toHaveAttribute('href', '/newsletter/campaigns/campaign-1/stats');
  });
});

describe('CampaignEditor with newsletter:write', () => {
  it('shows no read-only notice, an editable canvas, the statistics link, Save and Send', async () => {
    granted = new Set(WRITER);
    openCampaign();
    await screen.findByDisplayValue('Autumn sale');
    await screen.findByTestId('canvas-stub');
    expect(screen.queryByText(copy('common.readOnly'))).toBeNull();
    expect(paneProps.some((props) => props['readOnly'] === true)).toBe(false);
    expect(screen.getByRole('link', { name: copy('campaign.action.stats') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: core['common.action.save']! })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: copy('campaign.action.send') })).toBeInTheDocument();
  });
});

describe('AutomationBuilder for a role without newsletter:write (issue #3238)', () => {
  it('says the automation is read-only and opens every step canvas read-only', async () => {
    granted = new Set(READER);
    openAutomation();
    expect(await screen.findByText(copy('common.readOnly'))).toBeInTheDocument();
    await screen.findByTestId('canvas-stub');
    expect(paneProps.length).toBeGreaterThan(0);
    expect(paneProps.every((props) => props['readOnly'] === true)).toBe(true);
  });

  it('is not changed once loaded, and the back link leaves without a dialog', async () => {
    granted = new Set(READER);
    openAutomation();
    await screen.findByDisplayValue('Welcome');
    // The loaded step's canvas, not the blank step drawn before the automation arrived.
    await waitFor(() => expect(paneProps.some((props) => String(props['editorKey']).includes(':step:step-1:'))).toBe(true));
    await settle();
    fireEvent.click(screen.getByRole('link', { name: /Automations/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('List screen')).toBeInTheDocument();
  });

  it('offers no Save and no Activate', async () => {
    granted = new Set(READER);
    openAutomation();
    await screen.findByDisplayValue('Welcome');
    expect(screen.queryByRole('button', { name: core['common.action.save']! })).toBeNull();
    expect(screen.queryByRole('button', { name: copy('automations.action.activate') })).toBeNull();
  });
});

describe('AutomationBuilder with newsletter:write', () => {
  it('shows no read-only notice and an editable canvas', async () => {
    granted = new Set(WRITER);
    openAutomation();
    await screen.findByDisplayValue('Welcome');
    await screen.findByTestId('canvas-stub');
    expect(screen.queryByText(copy('common.readOnly'))).toBeNull();
    expect(paneProps.some((props) => props['readOnly'] === true)).toBe(false);
  });
});

describe('the other newsletter writes stay hidden for a reader (issue #3238)', () => {
  it('the automations list offers no Pause and no Activate', async () => {
    granted = new Set(READER);
    renderWithI18n(
      <MemoryRouter>
        <AutomationsPage />
      </MemoryRouter>,
      { core, newsletter },
    );
    await screen.findByText('Win back');
    expect(screen.queryByRole('button', { name: copy('automations.action.pause') })).toBeNull();
    expect(screen.queryByRole('button', { name: copy('automations.action.activate') })).toBeNull();
  });

  it('the provider screen offers no test message and no Save', async () => {
    granted = new Set(READER);
    renderWithI18n(
      <MemoryRouter>
        <ProviderSettingsPage />
      </MemoryRouter>,
      { core, newsletter },
    );
    await screen.findByDisplayValue('news@example.test');
    expect(screen.queryByRole('button', { name: copy('provider.test') })).toBeNull();
    expect(screen.queryByRole('button', { name: core['common.action.save']! })).toBeNull();
  });
});
