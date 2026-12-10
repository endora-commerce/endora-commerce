import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { CRM_BUNDLE_EN as CRM_BUNDLE, OPPORTUNITY_ID, WORKFLOW, crmLookupResponse, detail, en } from './crm-fixtures';

/**
 * `specs/209-quote-led-crm/` T061, T065 (US2 1, 2, 4–6; contracts/admin-surfaces.md §5) — in
 * quote-led mode the quote's own Opportunity is worked on the quote's page: five CRM tabs and the
 * Opportunity's contributed tabs (forwarded), drawn only for a quote that has one, only for a
 * reader with `crm:read`, and never with the mode off. Without `crm:write` they read. The panels
 * render inside the zone, and nowhere else (T065: nothing is portalled into the quote's own
 * customer preview or PDF).
 */

const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { forgetQuotePairings } = await import('../../../../packages/modules/crm/src/admin/zones/quote-pairing');
const { contributions: crmContributions } = await import('../../../../packages/modules/crm/src/admin/index');
// The tab chunks, loaded once up front so a panel's first draw is not a cold transform.
await import('../../../../packages/modules/crm/src/admin/pages/opportunity-detail/tabs/NotesTab');
await import('../../../../packages/modules/crm/src/admin/pages/opportunity-detail/tabs/MessagesTab');

const QUOTE = '00000000-0000-4000-8000-0000000000f1';
const MODE = 'crm.quote_led_mode';
const PAIRING_PATH = `/api/v1/admin/crm/quote-requests/${QUOTE}/pairing`;
const DETAIL_PATH = `/api/v1/admin/crm/opportunities/${OPPORTUNITY_ID}`;

/** A module that adds a tab to every Opportunity — forwarded to the quote page. */
function TasksPanel({ opportunityId }: { opportunityId: string }): ReactNode {
  return <p>{`tasks of ${opportunityId}`}</p>;
}
const TASKS: AdminContributions = {
  zones: [
    recordTabComponent('opportunity.detail.tabs', () => Promise.resolve({ default: TasksPanel }), {
      tab: { id: 'tasks', labelKey: 'recordTab.label' },
      weight: 100,
      requiredPermission: 'crm:read',
    }),
  ],
};

function Host({ active }: { active: string }): ReactNode {
  const zone = useRecordTabZone('quote_request.detail.tabs', { quoteRequestId: QUOTE });
  return (
    <>
      <ul aria-label="strip">
        {zone.tabs.map((tab) => (
          <li key={tab.id} data-module={tab.module}>
            {`${tab.id}:${tab.label}`}
          </li>
        ))}
      </ul>
      <section aria-label="quote preview">customer preview</section>
      <div data-testid="zone">{zone.renderPanel(active)}</div>
    </>
  );
}

let pairing: () => Promise<unknown>;

beforeEach(() => {
  getSpy.mockReset();
  pairing = () => Promise.resolve({ data: { state: 'created', opportunityId: OPPORTUNITY_ID } });
  getSpy.mockImplementation((path: string) => {
    const lookup = crmLookupResponse(path);
    if (lookup) return lookup;
    if (path === PAIRING_PATH) return pairing();
    if (path === DETAIL_PATH) {
      return Promise.resolve({ data: detail({ quoteRequest: { id: QUOTE, businessId: 'RFQ-0042' }, quoteLed: true }) });
    }
    if (path.startsWith(`${DETAIL_PATH}/comments`)) return Promise.resolve({ data: [] });
    if (path.startsWith(`${DETAIL_PATH}/history`)) {
      return Promise.resolve({ data: [], pagination: { cursor: null, hasMore: false, limit: 50 }, truncated: false });
    }
    if (path === '/api/v1/admin/crm/workflow') return Promise.resolve({ data: WORKFLOW });
    if (path === '/api/v1/admin/orders/statuses') return Promise.resolve({ data: [] });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});
afterEach(() => {
  cleanup();
  forgetQuotePairings();
});

function render(
  options: { active?: string; permissions?: string[]; surfaceFlags?: Record<string, boolean>; present?: string[] } = {},
): void {
  renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
        <MemoryRouter initialEntries={[`/quote-requests/${QUOTE}`]}>
          <Host active={options.active ?? 'none'} />
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      {
        session: adminSession({ permissions: options.permissions ?? ['crm:read', 'crm:write', 'rfqs:handle'] }),
        presence: modulePresence({
          present: options.present ?? ['crm', 'tasks', 'quote_requests', 'orders'],
          surfaceFlags: options.surfaceFlags ?? { [MODE]: true },
        }),
        contributions: [
          { moduleId: 'crm', contributions: crmContributions },
          { moduleId: 'tasks', contributions: TASKS },
        ],
      },
    ),
    { crm: CRM_BUNDLE, tasks: { 'recordTab.label': 'Tasks' } },
  );
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 12; round += 1) await Promise.resolve();
  });
}

const strip = (): string[] =>
  within(screen.getByRole('list', { name: 'strip' }))
    .queryAllByRole('listitem')
    .map((item) => `${item.textContent ?? ''}|${item.getAttribute('data-module') ?? ''}`);

describe("the quote page's CRM tabs", () => {
  it('draws the five CRM tabs, then the forwarded ones, for a quote that has its Opportunity', async () => {
    render();
    await waitFor(() => expect(strip()).toHaveLength(6));
    expect(strip()).toEqual([
      `crm.events:${en('opportunity.tabs.events')}|crm`,
      `crm.notes:${en('opportunity.tabs.notes')}|crm`,
      `crm.messages:${en('quoteTabs.messages')}|crm`,
      `crm.attachments:${en('opportunity.tabs.attachments')}|crm`,
      `crm.history:${en('quoteTabs.history')}|crm`,
      'tasks:Tasks|tasks',
    ]);
    // The six probes and the forward share one pairing request.
    expect(getSpy.mock.calls.filter(([path]) => path === PAIRING_PATH)).toHaveLength(1);
  });

  it('draws the CRM tabs for a reader with crm:read but without rfqs:handle (Q8: reach to the quote decides)', async () => {
    render({ permissions: ['crm:read'] });
    await waitFor(() => expect(strip().filter((entry) => entry.endsWith('|crm'))).toHaveLength(5));
  });

  it('names the messages tab *Internal messages*, apart from the customer messages', () => {
    expect(en('quoteTabs.messages')).toBe('Internal messages');
  });

  it.each([
    ['created for another quote state', { state: 'failed' }],
    ['the mode off on the server', { state: 'off' }],
    ['no pairing', { state: 'none' }],
  ])('draws none for %s', async (_label, answer) => {
    pairing = () => Promise.resolve({ data: answer });
    render();
    await settle();
    expect(strip()).toEqual([]);
  });

  it('draws none for a reader the pairing refuses (no quote access, 404)', async () => {
    pairing = () =>
      Promise.reject(new ApiError(404, { error: { code: 'CRM_DOCUMENT_NOT_FOUND', message: 'not found' } }));
    render();
    await settle();
    expect(strip()).toEqual([]);
  });

  it('draws none, and asks nothing, with the mode off', async () => {
    render({ surfaceFlags: { [MODE]: false } });
    await settle();
    expect(strip()).toEqual([]);
    expect(getSpy.mock.calls.filter(([path]) => path === PAIRING_PATH)).toHaveLength(0);
  });

  it('draws none, and asks nothing, without crm:read', async () => {
    render({ permissions: ['rfqs:handle'] });
    await settle();
    expect(strip()).toEqual([]);
    expect(getSpy).not.toHaveBeenCalledWith(PAIRING_PATH, undefined);
  });

  it('opens a forwarded tab with the quote’s own Opportunity', async () => {
    render({ active: 'tasks' });
    await settle();
    expect(await screen.findByText(`tasks of ${OPPORTUNITY_ID}`)).toBeTruthy();
  });

  it('lets a reader with crm:write add a note, and one without only read (US2 6)', async () => {
    render({ active: 'crm.notes' });
    const zone = screen.getByTestId('zone');
    await within(zone).findByText(en('comments.notes.empty'), {}, { timeout: 8000 });
    expect(within(zone).queryByText(en('comments.notes.composer.label'))).not.toBeNull();
    cleanup();
    render({ active: 'crm.notes', permissions: ['crm:read', 'rfqs:handle'] });
    const readOnly = screen.getByTestId('zone');
    await within(readOnly).findByText(en('comments.notes.empty'), {}, { timeout: 8000 });
    expect(within(readOnly).queryByText(en('comments.notes.composer.label'))).toBeNull();
  }, 20000);

  it('renders the panel inside the zone only, nothing in the quote’s own preview (T065)', async () => {
    render({ active: 'crm.messages' });
    const zone = screen.getByTestId('zone');
    await within(zone).findByText(en('comments.messages.empty'), {}, { timeout: 8000 });
    const preview = screen.getByRole('region', { name: 'quote preview' });
    expect(preview.textContent).toBe('customer preview');
    // The strip's own entries carry the module too; every other CRM node is a panel.
    const stripList = screen.getByRole('list', { name: 'strip' });
    const crmNodes = [...document.body.querySelectorAll('[data-module="crm"]')].filter((node) => !stripList.contains(node));
    expect(crmNodes.length).toBeGreaterThan(0);
    for (const node of crmNodes) {
      expect(zone.contains(node)).toBe(true);
      expect(preview.contains(node)).toBe(false);
    }
  }, 20000);
});
