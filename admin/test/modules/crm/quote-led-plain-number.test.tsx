/**
 * `specs/209-quote-led-crm/` T069a, A-4 — a quote's Opportunity reads as its quote number
 * everywhere CRM names it, and opens the quote only for a reader who may open quotes
 * (`rfqs:handle`); for any other it is plain text, with no link to a screen that would refuse
 * them. The board card, the calendar and the analytics top list have their own cases in their
 * screens' tests; this file holds the shared link and the Organization panel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { NOW, opportunityEvent } from './calendar-fixtures';
import { detail, en, renderCrm, summary } from './crm-fixtures';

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

const { OpportunityLink } = await import('../../../../packages/modules/crm/src/admin/components/OpportunityLink');
const { EventsTab } = await import('../../../../packages/modules/crm/src/admin/pages/opportunity-detail/tabs/EventsTab');
const { OrganizationOpportunities } = await import(
  '../../../../packages/modules/crm/src/admin/zones/OrganizationOpportunities'
);

const ORG = '00000000-0000-4000-8000-0000000000a1';
const QUOTE_ID = '00000000-0000-4000-8000-0000000009ee';
const QUOTED = summary({
  id: '00000000-0000-4000-8000-0000000001f1',
  number: 'OPP-000041',
  title: 'Quoted lighting',
  quoteRequest: { id: QUOTE_ID, businessId: 'Q-2026-0042' },
});
const CLASSIC = summary({ id: '00000000-0000-4000-8000-0000000001f2', number: 'OPP-000042', title: 'Classic' });
const ON = { 'crm.quote_led_mode': true };
const NO_QUOTES = ['crm:read', 'crm:write'];

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockResolvedValue({ data: [QUOTED, CLASSIC], pagination: { hasMore: false } });
});

describe('OpportunityLink', () => {
  it("names a quote's Opportunity by the quote number and opens the quote", () => {
    renderCrm(<OpportunityLink opportunity={QUOTED} label={QUOTED.number} />);
    expect(screen.getByRole('link', { name: 'Quote #Q-2026-0042' })).toHaveAttribute('href', `/quote-requests/${QUOTE_ID}`);
  });

  it('is plain text, no link, for a reader without rfqs:handle', () => {
    renderCrm(<OpportunityLink opportunity={QUOTED} label={QUOTED.number} />, { permissions: NO_QUOTES });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Quote #Q-2026-0042')).toBeInTheDocument();
  });

  it('issue #3238 — opens the quote for a reader holding rfqs:read alone', () => {
    renderCrm(<OpportunityLink opportunity={QUOTED} label={QUOTED.number} />, { permissions: ['crm:read', 'rfqs:read'] });
    expect(screen.getByRole('link', { name: 'Quote #Q-2026-0042' })).toHaveAttribute('href', `/quote-requests/${QUOTE_ID}`);
  });

  it('leaves a classic Opportunity as it always was, for any reader', () => {
    renderCrm(<OpportunityLink opportunity={CLASSIC} label={CLASSIC.number} />, { permissions: NO_QUOTES });
    expect(screen.getByRole('link', { name: 'OPP-000042' })).toHaveAttribute('href', `/crm/opportunities/${CLASSIC.id}`);
  });
});

describe('the Organization panel', () => {
  it('in the mode: the quote number opens the quote, and nothing is created here', async () => {
    renderCrm(<OrganizationOpportunities organizationId={ORG} />, { surfaceFlags: ON });
    expect(await screen.findByRole('link', { name: 'Quote #Q-2026-0042' })).toHaveAttribute('href', `/quote-requests/${QUOTE_ID}`);
    expect(screen.queryByRole('link', { name: en('organizationPanel.new') })).not.toBeInTheDocument();
  });

  it('without rfqs:handle: the quote number is plain text (A-4)', async () => {
    renderCrm(<OrganizationOpportunities organizationId={ORG} />, { surfaceFlags: ON, permissions: NO_QUOTES });
    expect(await screen.findByText('Quote #Q-2026-0042')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Quote #Q-2026-0042' })).not.toBeInTheDocument();
  });

  it('with the mode off offers New opportunity as it always did', async () => {
    getSpy.mockResolvedValue({ data: [CLASSIC], pagination: { hasMore: false } });
    renderCrm(<OrganizationOpportunities organizationId={ORG} />);
    expect(await screen.findByRole('link', { name: 'OPP-000042' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en('organizationPanel.new') })).toBeInTheDocument();
  });
});

/**
 * Checkpoint B (QA) — the remaining places that name a quote's Opportunity: the Events tab and a
 * reader the server gave only the quote number (no id: it may not open quotes).
 */
describe('the Events tab', () => {
  const OPP_ID = '00000000-0000-4000-8000-0000000001f3';
  const EVENT = opportunityEvent(1, 'Site visit', '2026-10-08', '11:30', '12:30');
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function renderEvents(quoteRequest: { id?: string; businessId: string }, permissions: readonly string[]): void {
    getSpy.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith('/events') ? { data: [EVENT] } : { data: [], pagination: { hasMore: false } }),
    );
    renderCrm(
      <EventsTab
        opportunity={detail({ id: OPP_ID, quoteRequest })}
        onChange={(): void => {}}
        reload={(): Promise<void> => Promise.resolve()}
        orderStatuses={[]}
      />,
      { surfaceFlags: ON, permissions },
    );
  }
  const eventLinks = async (): Promise<string[]> => {
    await screen.findAllByText(/Site visit/);
    return screen
      .queryAllByRole('link')
      .map((link) => link.getAttribute('href') ?? '')
      .filter((href) => href.includes('event='));
  };

  it('opens an Event on the quote page for a reader who may open quotes', async () => {
    renderEvents({ id: QUOTE_ID, businessId: 'Q-2026-0042' }, ['crm:read', 'rfqs:handle']);
    const links = await eventLinks();
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) expect(href.startsWith(`/quote-requests/${QUOTE_ID}?tab=crm.events`)).toBe(true);
  });

  it("keeps a reader who may not on the Opportunity's own page (A-4), even with no quote id", async () => {
    renderEvents({ businessId: 'Q-2026-0042' }, ['crm:read']);
    const links = await eventLinks();
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) expect(href.startsWith(`/crm/opportunities/${OPP_ID}?tab=events`)).toBe(true);
  });
});

describe('a quote number with no id (a reader the server lets not open quotes)', () => {
  it('is plain text even for a session that holds rfqs:handle — nothing to link to', () => {
    renderCrm(<OpportunityLink opportunity={{ id: QUOTED.id, quoteRequest: { businessId: 'Q-2026-0042' } }} label="x" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Quote #Q-2026-0042')).toBeInTheDocument();
  });
});
