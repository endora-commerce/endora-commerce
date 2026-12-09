/**
 * `specs/203-quote-led-crm/` T067, FR-030, FR-032, Q3, research R-09 — the Opportunity addresses
 * in quote-led mode: the list leads to the Quotes board, the create address to the board with a
 * notice, a quote's Opportunity to its quote's page (tab and Event mapped) for a reader who may
 * open quotes, and stays put for one who may not (A-4). With the mode off nothing moves.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { crmLookupResponse, detail, OPPORTUNITY_ID, renderCrm, WORKFLOW } from './crm-fixtures';

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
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

const { OpportunitiesPage } = await import('../../../../packages/modules/crm/src/admin/pages/OpportunitiesPage');
const { OpportunityCreatePage } = await import(
  '../../../../packages/modules/crm/src/admin/pages/OpportunityCreatePage'
);
const { OpportunityDetail } = await import('../../../../packages/modules/crm/src/admin/pages/OpportunityDetail');

const QUOTE_ID = '00000000-0000-4000-8000-0000000009bb';
const DETAIL_PATH = `/api/v1/admin/crm/opportunities/${OPPORTUNITY_ID}`;
const ON = { 'crm.quote_led_mode': true };

function Arrived(): ReactElement {
  const location = useLocation();
  const notice = (location.state as Record<string, unknown> | null)?.quoteLedNotice;
  return (
    <output data-testid="arrived">{`${location.pathname}${location.search}${typeof notice === 'string' ? ` +${notice}` : ''}`}</output>
  );
}

function App(): ReactElement {
  return (
    <Routes>
      <Route path="/crm/opportunities" element={<OpportunitiesPage />} />
      <Route path="/crm/opportunities/new" element={<OpportunityCreatePage />} />
      <Route path="/crm/opportunities/:id" element={<OpportunityDetail />} />
      <Route path="/crm/board" element={<Arrived />} />
      <Route path="/quote-requests/:id" element={<Arrived />} />
    </Routes>
  );
}

let current = detail({ id: OPPORTUNITY_ID });

beforeEach(() => {
  getSpy.mockReset();
  current = detail({ id: OPPORTUNITY_ID });
  getSpy.mockImplementation((path: string) => {
    if (path === DETAIL_PATH) return Promise.resolve({ data: current });
    if (path === '/api/v1/admin/crm/workflow') return Promise.resolve({ data: WORKFLOW });
    return crmLookupResponse(path) ?? Promise.resolve({ data: [] });
  });
});

const arrived = async (): Promise<string> => (await screen.findByTestId('arrived')).textContent ?? '';

describe('quote-led redirects', () => {
  it('leads the list to the Quotes board, keeping the filters and dropping the view', async () => {
    renderCrm(<App />, { path: '/crm/opportunities?view=list&q=fleet', surfaceFlags: ON });
    expect(await arrived()).toBe('/crm/board?q=fleet +list');
  });

  it('leads the create address to the board, which is told to say why', async () => {
    renderCrm(<App />, { path: '/crm/opportunities/new', surfaceFlags: ON });
    expect(await arrived()).toBe('/crm/board +create');
  });

  it("leads a quote's Opportunity to its quote, tab and Event mapped, once the read succeeded", async () => {
    current = detail({ id: OPPORTUNITY_ID, quoteRequest: { id: QUOTE_ID, businessId: 'Q-2026-0042' } });
    renderCrm(<App />, { path: `/crm/opportunities/${OPPORTUNITY_ID}?tab=events&event=e1`, surfaceFlags: ON });
    expect(await arrived()).toBe(`/quote-requests/${QUOTE_ID}?tab=crm.events&event=e1 +opportunity`);
  });

  it("keeps a reader who may not open quotes on the Opportunity's own page (A-4)", async () => {
    current = detail({ id: OPPORTUNITY_ID, title: 'Kept here', quoteRequest: { id: QUOTE_ID, businessId: 'Q-2026-0042' } });
    renderCrm(<App />, {
      path: `/crm/opportunities/${OPPORTUNITY_ID}`,
      surfaceFlags: ON,
      permissions: ['crm:read', 'crm:write'],
    });
    expect(await screen.findByRole('heading', { level: 1, name: /Kept here/ })).toBeInTheDocument();
    expect(screen.queryByTestId('arrived')).not.toBeInTheDocument();
  });

  it('with the mode off moves nothing: the list, the create screen and a classic Opportunity stay', async () => {
    current = detail({ id: OPPORTUNITY_ID, title: 'Classic deal' });
    const first = renderCrm(<App />, { path: `/crm/opportunities/${OPPORTUNITY_ID}` });
    expect(await screen.findByRole('heading', { level: 1, name: /Classic deal/ })).toBeInTheDocument();
    first.unmount();
    const second = renderCrm(<App />, { path: '/crm/opportunities/new' });
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 1 }).length).toBeGreaterThan(0));
    expect(screen.queryByTestId('arrived')).not.toBeInTheDocument();
    second.unmount();
    renderCrm(<App />, { path: '/crm/opportunities?view=list' });
    await waitFor(() => expect(getSpy).toHaveBeenCalled());
    expect(screen.queryByTestId('arrived')).not.toBeInTheDocument();
  });
});
