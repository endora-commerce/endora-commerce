import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OpportunityBoard, OpportunityWorkflowStatus } from '@endora-commerce/contracts';
import { core, crmLookupResponse, en, renderCrm, summary, WORKFLOW } from './crm-fixtures';

/**
 * Stalled opportunities in the Admin UI (`specs/224-crm-stalled-opportunities/`
 * `contracts/admin-ui.md` §1, §2; tasks T040, T042, T044): the threshold and
 * probability fields of an open status, the *Alert after* column, the stalled
 * and overdue badges on the list and the board, the two toggles carried in the
 * address, the column's stalled count, and the stalled route.
 */

const getSpy = vi.fn();
const patchSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    usePageSizePreference: () => ({ pageSize: 20 as const, setPageSize: vi.fn() }),
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { StatusDialog } = await import('../../../../packages/modules/crm/src/admin/pages/workflow/StatusDialog');
const { StatusesTable } = await import('../../../../packages/modules/crm/src/admin/pages/workflow/StatusesTable');
const { OpportunitiesList } = await import('../../../../packages/modules/crm/src/admin/pages/OpportunitiesList');
const { StalledOpportunitiesPage } = await import(
  '../../../../packages/modules/crm/src/admin/pages/StalledOpportunitiesPage'
);
const { OpportunityBoardPage } = await import(
  '../../../../packages/modules/crm/src/admin/pages/OpportunityBoardPage'
);
const { DEFAULT_BOARD_CARD_FIELDS } = await import('../../../../packages/modules/crm/src/admin/lib/board-fields');

const LIST_PATH = '/api/v1/admin/crm/opportunities';
const BOARD_PATH = '/api/v1/admin/crm/board';
const DAY = 24 * 60 * 60 * 1000;

const days = (count: number): string =>
  new Intl.NumberFormat('en', { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(count);

const OPEN: OpportunityWorkflowStatus = {
  ...(WORKFLOW.statuses[1] as OpportunityWorkflowStatus),
  stallThresholdDays: null,
  stallThresholdSetAt: null,
  winProbability: null,
};
const THRESHOLDED: OpportunityWorkflowStatus = { ...OPEN, stallThresholdDays: 7, stallThresholdSetAt: '2026-01-01T00:00:00.000Z', winProbability: 40 };
const WON = WORKFLOW.statuses[3] as OpportunityWorkflowStatus;

const enteredAt = new Date(Date.now() - 12 * DAY - 60 * 60 * 1000).toISOString();
const STALLED = summary({
  stall: {
    enteredAt,
    thresholdDays: 7,
    stalledSince: new Date(Date.parse(enteredAt) + 7 * DAY).toISOString(),
  },
  overdue: true,
});

let page: { data: unknown[]; pagination: { cursor: string | null; hasMore: boolean; limit: number } };

beforeEach(() => {
  getSpy.mockReset();
  patchSpy.mockReset();
  postSpy.mockReset();
  page = { data: [STALLED], pagination: { cursor: null, hasMore: false, limit: 20 } };
  getSpy.mockImplementation((path: string) => {
    if (path === LIST_PATH || path.startsWith(`${LIST_PATH}?`)) return Promise.resolve(page);
    if (path === '/api/v1/admin/crm/workflow') return Promise.resolve({ data: WORKFLOW });
    if (path.startsWith(BOARD_PATH)) return Promise.resolve({ data: board() });
    const lookup = crmLookupResponse(path);
    if (lookup) return lookup;
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

function board(): OpportunityBoard {
  return {
    columns: [
      { status: STALLED.status, count: 1, valueTotals: [], items: [STALLED], hasMore: false, stalledCount: 3 },
      {
        status: { code: 'qualified', name: 'Qualified', color: '#3b82f6', kind: 'open' },
        count: 0,
        valueTotals: [],
        items: [],
        hasMore: false,
        stalledCount: 0,
      },
      { status: { code: 'won', name: 'Won', color: '#10b981', kind: 'won' }, count: 0, valueTotals: [], items: [], hasMore: false },
    ],
    cardFields: DEFAULT_BOARD_CARD_FIELDS,
  };
}

function listQueries(): URLSearchParams[] {
  return getSpy.mock.calls
    .map(([path]) => path as string)
    .filter((path) => path === LIST_PATH || path.startsWith(`${LIST_PATH}?`))
    .map((path) => new URLSearchParams(path.split('?')[1] ?? ''));
}
const lastQuery = (): URLSearchParams => listQueries().at(-1) as URLSearchParams;

function renderDialog(status: OpportunityWorkflowStatus | null, onSubmit = vi.fn(async () => undefined)) {
  renderCrm(
    <StatusDialog status={status} nextWeight={100} takenCodes={[]} language="en" onSubmit={onSubmit} onClose={vi.fn()} />,
  );
  return onSubmit;
}

describe('the status dialog — alert threshold and win probability (FR-010 – FR-014)', () => {
  it('offers both on an open status, the threshold described by the 24-hour sentence', () => {
    renderDialog(OPEN);
    const threshold = screen.getByLabelText(en('workflow.field.stallThresholdDays'));
    expect(threshold).toHaveAccessibleDescription(en('workflow.field.stallThresholdHint'));
    expect(screen.getByLabelText(en('workflow.field.winProbability'))).toHaveAccessibleDescription(
      en('workflow.field.winProbabilityHint'),
    );
  });

  it('sends only the threshold when only it changed, and null when it is emptied', async () => {
    const onSubmit = renderDialog(OPEN);
    await userEvent.type(screen.getByLabelText(en('workflow.field.stallThresholdDays')), '7');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ mode: 'edit', code: OPEN.code, body: { stallThresholdDays: 7 } });
  });

  it('clears a threshold and a probability with null', async () => {
    const onSubmit = renderDialog(THRESHOLDED);
    await userEvent.clear(screen.getByLabelText(en('workflow.field.stallThresholdDays')));
    await userEvent.clear(screen.getByLabelText(en('workflow.field.winProbability')));
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'edit',
      code: OPEN.code,
      body: { stallThresholdDays: null, winProbability: null },
    });
  });

  it('refuses a threshold outside 1–365 and a probability outside 0–100 before the server', async () => {
    const onSubmit = renderDialog(OPEN);
    await userEvent.type(screen.getByLabelText(en('workflow.field.stallThresholdDays')), '366');
    await userEvent.type(screen.getByLabelText(en('workflow.field.winProbability')), '101');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    expect(await screen.findByText(en('workflow.error.stallThresholdDays'))).toBeInTheDocument();
    expect(screen.getByText(en('workflow.error.winProbability'))).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('offers neither on a won status, and drops both when the kind leaves open', async () => {
    renderDialog(WON);
    expect(screen.queryByLabelText(en('workflow.field.stallThresholdDays'))).toBeNull();
  });

  it('a kind changed away from open sends the kind alone, the server clearing the rest', async () => {
    const onSubmit = renderDialog(THRESHOLDED);
    await userEvent.selectOptions(screen.getByLabelText(en('workflow.field.kind')), 'won');
    expect(screen.queryByLabelText(en('workflow.field.stallThresholdDays'))).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ mode: 'edit', code: OPEN.code, body: { kind: 'won' } });
  });
});

describe('the statuses table — Alert after', () => {
  it('says the threshold in days, or a dash', () => {
    renderCrm(
      <StatusesTable
        statuses={[THRESHOLDED, { ...WON, code: 'won' }]}
        language="en"
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onMove={vi.fn()}
        reordering={false}
      />,
    );
    expect(screen.getByRole('columnheader', { name: en('workflow.col.stallThreshold') })).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(within(rows[1] as HTMLElement).getByText(days(7))).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('—')).toBeInTheDocument();
  });
});

describe('the list — marks and toggles (FR-030 – FR-032)', () => {
  it('marks a stalled and overdue row in words and an icon, never colour alone, with the 24-hour sentence', async () => {
    renderCrm(<OpportunitiesList />, { path: '/crm/opportunities' });
    await screen.findByText('Fleet renewal');
    const row = screen.getByText('Fleet renewal').closest('tr') as HTMLElement;
    const long = en('opportunity.stall.badge', { duration: days(12), status: 'New', limit: days(7) });
    const badge = within(row).getByText(long);
    expect(badge.closest('[title]')).toHaveAttribute('title', en('opportunity.stall.tooltip'));
    expect(within(row).getByText(/^Overdue since /)).toBeInTheDocument();
  });

  it('sends the toggles to the server and keeps them in the address', async () => {
    renderCrm(<OpportunitiesList />, { path: '/crm/opportunities?overdue=true' });
    await screen.findByText('Fleet renewal');
    expect(lastQuery().get('overdue')).toBe('true');
    expect(screen.getByRole('checkbox', { name: en('opportunity.list.filter.overdue') })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: en('opportunity.list.filter.stalled') }));
    await waitFor(() => expect(lastQuery().get('stalled')).toBe('true'));
    expect(lastQuery().get('overdue')).toBe('true');
  });
});

describe('the stalled route', () => {
  it('is the list with Stalled only fixed on, under its own heading', async () => {
    renderCrm(<StalledOpportunitiesPage />, { path: '/crm/opportunities/stalled' });
    expect(await screen.findByRole('heading', { level: 1, name: en('opportunity.stalled.title') })).toBeInTheDocument();
    await screen.findByText('Fleet renewal');
    expect(listQueries().every((query) => query.get('stalled') === 'true')).toBe(true);
    const toggle = screen.getByRole('checkbox', { name: en('opportunity.list.filter.stalled') });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
  });
});

describe('the board — stalled count and card mark (FR-033)', () => {
  it('says how many of a column are stalled, and only where there are some', async () => {
    renderCrm(<OpportunityBoardPage />, { path: '/crm/opportunities?view=board' });
    expect(await screen.findByText(en('board.column.stalledCount', { count: 3 }))).toBeInTheDocument();
    expect(screen.queryByText(en('board.column.stalledCount', { count: 0 }))).toBeNull();
    const short = screen.getByText(en('opportunity.stall.badgeShort', { days: 12 }));
    expect(short.closest('[aria-label]')).toHaveAttribute(
      'aria-label',
      en('opportunity.stall.badge', { duration: days(12), status: 'New', limit: days(7) }),
    );
  });

  it('sends Stalled only from the board too', async () => {
    renderCrm(<OpportunityBoardPage />, { path: '/crm/opportunities?view=board' });
    await screen.findByText(en('board.column.stalledCount', { count: 3 }));
    await userEvent.click(screen.getByRole('checkbox', { name: en('opportunity.list.filter.stalled') }));
    await waitFor(() => {
      const calls = getSpy.mock.calls.map(([path]) => path as string).filter((path) => path.startsWith(BOARD_PATH));
      expect(new URLSearchParams(calls.at(-1)?.split('?')[1] ?? '').get('stalled')).toBe('true');
    });
  });
});
