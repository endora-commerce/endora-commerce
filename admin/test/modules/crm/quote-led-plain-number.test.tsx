/**
 * `specs/203-quote-led-crm/` T069a, A-4 — a quote's Opportunity reads as its quote number
 * everywhere CRM names it, and opens the quote only for a reader who may open quotes
 * (`rfqs:handle`); for any other it is plain text, with no link to a screen that would refuse
 * them. The board card, the calendar and the analytics top list have their own cases in their
 * screens' tests; this file holds the shared link and the Organization panel.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { en, renderCrm, summary } from './crm-fixtures';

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
    expect(screen.getByRole('link', { name: 'Q-2026-0042' })).toHaveAttribute('href', `/quote-requests/${QUOTE_ID}`);
  });

  it('is plain text, no link, for a reader without rfqs:handle', () => {
    renderCrm(<OpportunityLink opportunity={QUOTED} label={QUOTED.number} />, { permissions: NO_QUOTES });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Q-2026-0042')).toBeInTheDocument();
  });

  it('leaves a classic Opportunity as it always was, for any reader', () => {
    renderCrm(<OpportunityLink opportunity={CLASSIC} label={CLASSIC.number} />, { permissions: NO_QUOTES });
    expect(screen.getByRole('link', { name: 'OPP-000042' })).toHaveAttribute('href', `/crm/opportunities/${CLASSIC.id}`);
  });
});

describe('the Organization panel', () => {
  it('in the mode: the quote number opens the quote, and nothing is created here', async () => {
    renderCrm(<OrganizationOpportunities organizationId={ORG} />, { surfaceFlags: ON });
    expect(await screen.findByRole('link', { name: 'Q-2026-0042' })).toHaveAttribute('href', `/quote-requests/${QUOTE_ID}`);
    expect(screen.queryByRole('link', { name: en('organizationPanel.new') })).not.toBeInTheDocument();
  });

  it('without rfqs:handle: the quote number is plain text (A-4)', async () => {
    renderCrm(<OrganizationOpportunities organizationId={ORG} />, { surfaceFlags: ON, permissions: NO_QUOTES });
    expect(await screen.findByText('Q-2026-0042')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Q-2026-0042' })).not.toBeInTheDocument();
  });

  it('with the mode off offers New opportunity as it always did', async () => {
    getSpy.mockResolvedValue({ data: [CLASSIC], pagination: { hasMore: false } });
    renderCrm(<OrganizationOpportunities organizationId={ORG} />);
    expect(await screen.findByRole('link', { name: 'OPP-000042' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en('organizationPanel.new') })).toBeInTheDocument();
  });
});
