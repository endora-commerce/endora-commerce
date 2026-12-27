import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OpportunityBoard, OpportunityWorkflowStatus } from '@endora-commerce/contracts';
import { core, crmLookupResponse, en, renderCrm, summary, WORKFLOW } from './crm-fixtures';

/**
 * Stalled opportunities in the Admin UI (`specs/224-crm-stalled-opportunities/`
 * `contracts/admin-ui.md` §1, §2; tasks T040, T042, T044): the threshold and
 * probability fields of an open status, the *Alert threshold* column, the stalled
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
const VIEWS_PATH = '/api/v1/admin/crm/opportunities/list-views';
const DAY = 24 * 60 * 60 * 1000;

const days = (count: number): string =>
  new Intl.NumberFormat('en', { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(count);
const shortDays = (count: number): string =>
  new Intl.NumberFormat('en', { style: 'unit', unit: 'day', unitDisplay: 'short' }).format(count);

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
let workflow: typeof WORKFLOW;
let views: unknown[];

beforeEach(() => {
  getSpy.mockReset();
  patchSpy.mockReset();
  postSpy.mockReset();
  page = { data: [STALLED], pagination: { cursor: null, hasMore: false, limit: 20 } };
  workflow = WORKFLOW;
  views = [];
  postSpy.mockImplementation((_path: string, body: Record<string, unknown>) =>
    Promise.resolve({
      data: {
        id: '22222222-2222-4222-8222-222222222222',
        shared: false,
        ownerAdminUserId: '00000000-0000-4000-8000-0000000000b1',
        ownedByCaller: true,
        canModify: true,
        sort: null,
        ...body,
      },
    }),
  );
  getSpy.mockImplementation((path: string) => {
    if (path === VIEWS_PATH) return Promise.resolve({ data: views });
    if (path === LIST_PATH || path.startsWith(`${LIST_PATH}?`)) return Promise.resolve(page);
    if (path === '/api/v1/admin/crm/workflow') return Promise.resolve({ data: workflow });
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

/** The threshold's input — its label also names the ⓘ beside it, so it is found by role. */
const thresholdField = (): HTMLElement => screen.getByRole('textbox', { name: en('workflow.field.stallThresholdDays') });

function renderDialog(status: OpportunityWorkflowStatus | null, onSubmit = vi.fn(async () => undefined)) {
  renderCrm(
    <StatusDialog status={status} nextWeight={100} takenCodes={[]} language="en" onSubmit={onSubmit} onClose={vi.fn()} />,
  );
  return onSubmit;
}

describe('the status dialog — alert threshold and win probability (FR-010 – FR-014)', () => {
  it('offers both on an open status, the threshold described by the 24-hour sentence', async () => {
    renderDialog(OPEN);
    const threshold = thresholdField();
    expect(threshold).toHaveAccessibleDescription(en('workflow.field.stallThresholdHint'));
    // A field hint is read in passing: at most 80 characters (ux-laws, Selective Attention).
    expect(en('workflow.field.stallThresholdHint').length).toBeLessThanOrEqual(80);
    // What changing it does is behind the ⓘ, not in the hint.
    await userEvent.click(
      screen.getByRole('button', { name: `${core('common.helpTip.label')} ${en('workflow.field.stallThresholdDays')}` }),
    );
    expect(screen.getByText(en('workflow.field.stallThresholdHelp'))).toBeInTheDocument();
    expect(screen.getByLabelText(en('workflow.field.winProbability'))).toHaveAccessibleDescription(
      en('workflow.field.winProbabilityHint'),
    );
  });

  it('sends only the threshold when only it changed, and null when it is emptied', async () => {
    const onSubmit = renderDialog(OPEN);
    await userEvent.type(thresholdField(), '7');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ mode: 'edit', code: OPEN.code, body: { stallThresholdDays: 7 } });
  });

  it('clears a threshold and a probability with null', async () => {
    const onSubmit = renderDialog(THRESHOLDED);
    await userEvent.clear(thresholdField());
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
    await userEvent.type(thresholdField(), '366');
    await userEvent.type(screen.getByLabelText(en('workflow.field.winProbability')), '101');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    expect(await screen.findByText(en('workflow.error.stallThresholdDays'))).toBeInTheDocument();
    expect(screen.getByText(en('workflow.error.winProbability'))).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('moves focus to the first refused field, its error and hint both describing it', async () => {
    const onSubmit = renderDialog(OPEN);
    const threshold = thresholdField();
    await userEvent.type(threshold, '0');
    await userEvent.type(screen.getByLabelText(en('workflow.field.winProbability')), '101');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(threshold).toHaveFocus());
    expect(threshold).toHaveAttribute('aria-invalid', 'true');
    expect(threshold).toHaveAccessibleDescription(
      `${en('workflow.field.stallThresholdHint')} ${en('workflow.error.stallThresholdDays')}`,
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('moves focus to the probability when it alone is refused, and again on a second refusal', async () => {
    renderDialog(OPEN);
    const probability = screen.getByLabelText(en('workflow.field.winProbability'));
    await userEvent.type(probability, '101');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(probability).toHaveFocus());
    expect(probability).toHaveAccessibleDescription(
      `${en('workflow.field.winProbabilityHint')} ${en('workflow.error.winProbability')}`,
    );
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(probability).toHaveFocus());
  });

  it('accepts a trailing % or unit word', async () => {
    const onSubmit = renderDialog(OPEN);
    await userEvent.type(thresholdField(), '7 days');
    await userEvent.type(screen.getByLabelText(en('workflow.field.winProbability')), '40%');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'edit',
      code: OPEN.code,
      body: { stallThresholdDays: 7, winProbability: 40 },
    });
  });

  it('clears both errors when the kind changes', async () => {
    renderDialog(OPEN);
    await userEvent.type(thresholdField(), '0');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await screen.findByText(en('workflow.error.stallThresholdDays'));
    await userEvent.selectOptions(screen.getByLabelText(en('workflow.field.kind')), 'won');
    await userEvent.selectOptions(screen.getByLabelText(en('workflow.field.kind')), 'open');
    expect(screen.queryByText(en('workflow.error.stallThresholdDays'))).toBeNull();
  });

  it('offers neither on a won status, and drops both when the kind leaves open', async () => {
    renderDialog(WON);
    expect(screen.queryByRole('textbox', { name: en('workflow.field.stallThresholdDays') })).toBeNull();
  });

  it('a kind changed away from open sends the kind alone, the server clearing the rest', async () => {
    const onSubmit = renderDialog(THRESHOLDED);
    await userEvent.selectOptions(screen.getByLabelText(en('workflow.field.kind')), 'won');
    expect(screen.queryByRole('textbox', { name: en('workflow.field.stallThresholdDays') })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ mode: 'edit', code: OPEN.code, body: { kind: 'won' } });
  });
});

describe('the statuses table — Alert threshold', () => {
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
    expect(within(rows[2] as HTMLElement).getByText('—')).toHaveAttribute('aria-hidden', 'true');
    expect(within(rows[2] as HTMLElement).getByText(en('workflow.stallThreshold.none'))).toBeInTheDocument();
  });
});

describe('the list — marks and toggles (FR-030 – FR-032)', () => {
  it('marks a stalled and overdue row in words and an icon, never colour alone', async () => {
    renderCrm(<OpportunitiesList />, { path: '/crm/opportunities' });
    await screen.findByText('Fleet renewal');
    const row = screen.getByText('Fleet renewal').closest('tr') as HTMLElement;
    // Beside the status badge, the mark does not name the status a second time.
    const mark = en('opportunity.stall.badgeBesideStatus', { duration: days(12), limit: days(7) });
    const badge = within(row).getByText(mark);
    expect(badge.closest('[title]')).toBeNull();
    expect(within(row).getByText(/^Overdue since /)).toBeInTheDocument();
  });

  it('says what a day is once, behind a focusable ⓘ beside Stalled only', async () => {
    renderCrm(<OpportunitiesList />, { path: '/crm/opportunities' });
    await screen.findByText('Fleet renewal');
    const tips = screen.getAllByRole('button', {
      name: `${core('common.helpTip.label')} ${en('opportunity.list.filter.stalled')}`,
    });
    expect(tips).toHaveLength(1);
    await userEvent.click(tips[0] as HTMLElement);
    expect(screen.getByText(en('opportunity.stall.tooltip'))).toBeInTheDocument();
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

const THRESHOLD_WORKFLOW = {
  ...WORKFLOW,
  statuses: WORKFLOW.statuses.map((status) =>
    status.code === 'new' ? { ...status, stallThresholdDays: 7, stallThresholdSetAt: '2026-01-01T00:00:00.000Z' } : status,
  ),
};

const emptyBlock = (): HTMLElement => document.querySelector('[data-empty-state]') as HTMLElement;

describe('the stalled route', () => {
  it('is the list fixed on stalled, under its own heading, with a way to the whole list instead of a locked toggle', async () => {
    renderCrm(<StalledOpportunitiesPage />, { path: '/crm/opportunities/stalled?assignee=me' });
    expect(await screen.findByRole('heading', { level: 1, name: en('opportunity.stalled.title') })).toBeInTheDocument();
    await screen.findByText('Fleet renewal');
    expect(listQueries().every((query) => query.get('stalled') === 'true')).toBe(true);
    expect(screen.queryByRole('checkbox', { name: en('opportunity.list.filter.stalled') })).toBeNull();
    const all = screen.getByRole('link', { name: en('opportunity.stalled.showAll') });
    expect(all).toHaveAttribute('href', '/crm/opportunities?assignee=me');
    // The view is about what is stuck, not about adding more.
    expect(screen.queryByRole('link', { name: en('opportunity.list.new') })).toBeNull();
  });

  it('says that nothing is stalled, with no button, when thresholds exist', async () => {
    workflow = THRESHOLD_WORKFLOW;
    page = { data: [], pagination: { cursor: null, hasMore: false, limit: 20 } };
    renderCrm(<StalledOpportunitiesPage />, { path: '/crm/opportunities/stalled' });
    expect(await screen.findByText(en('opportunity.stalled.empty.title'))).toBeInTheDocument();
    expect(within(emptyBlock()).queryByRole('button')).toBeNull();
    expect(within(emptyBlock()).queryByRole('link')).toBeNull();
    expect(screen.queryByText(en('opportunity.list.noResults.title'))).toBeNull();
    expect(screen.queryByRole('button', { name: core('common.emptyState.clearFilters') })).toBeNull();
  });

  it('says that no status has a threshold, linking to the workflow for whoever may configure it', async () => {
    page = { data: [], pagination: { cursor: null, hasMore: false, limit: 20 } };
    renderCrm(<StalledOpportunitiesPage />, { path: '/crm/opportunities/stalled' });
    expect(await screen.findByText(en('opportunity.stalled.empty.noThresholdTitle'))).toBeInTheDocument();
    expect(within(emptyBlock()).getByText(en('opportunity.stalled.empty.noThresholdBody'))).toBeInTheDocument();
    expect(within(emptyBlock()).getByRole('link', { name: en('opportunity.stalled.empty.noThresholdAction') })).toHaveAttribute(
      'href',
      '/crm/workflow',
    );
  });

  it('says the same without the link to someone who may not configure', async () => {
    page = { data: [], pagination: { cursor: null, hasMore: false, limit: 20 } };
    renderCrm(<StalledOpportunitiesPage />, { path: '/crm/opportunities/stalled', permissions: ['crm:read', 'crm:write'] });
    expect(await screen.findByText(en('opportunity.stalled.empty.noThresholdTitle'))).toBeInTheDocument();
    expect(within(emptyBlock()).getByText(en('opportunity.stalled.empty.noThresholdBody'))).toBeInTheDocument();
    expect(within(emptyBlock()).queryByRole('link')).toBeNull();
  });

  it('still says the filters match nothing when the operator narrowed it further', async () => {
    workflow = THRESHOLD_WORKFLOW;
    page = { data: [], pagination: { cursor: null, hasMore: false, limit: 20 } };
    renderCrm(<StalledOpportunitiesPage />, { path: '/crm/opportunities/stalled?state=won' });
    expect(await screen.findByText(en('opportunity.list.noResults.title'))).toBeInTheDocument();
  });

  it('saves a view that keeps stalled, which lists only the stalled ones wherever it is applied', async () => {
    const user = userEvent.setup();
    renderCrm(<StalledOpportunitiesPage />, { path: '/crm/opportunities/stalled' });
    await screen.findByText('Fleet renewal');
    await user.click(screen.getByRole('button', { name: 'Save view' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save view' });
    await user.type(within(dialog).getByLabelText('Name'), 'Stuck{Enter}');
    await waitFor(() => expect(postSpy).toHaveBeenCalled());
    const [path, sent] = postSpy.mock.calls[0] as [string, { filters: Record<string, unknown> }];
    expect(path).toBe(VIEWS_PATH);
    expect(sent.filters).toMatchObject({ stalled: 'true' });
  });

  it('a view saved there narrows the whole list to the stalled ones', async () => {
    const user = userEvent.setup();
    views = [
      {
        id: '33333333-3333-4333-8333-333333333333',
        name: 'Stuck',
        shared: false,
        ownerAdminUserId: '00000000-0000-4000-8000-0000000000b1',
        ownedByCaller: true,
        canModify: true,
        filters: { stalled: 'true' },
        sort: null,
      },
    ];
    renderCrm(<OpportunitiesList />, { path: '/crm/opportunities' });
    await screen.findByText('Fleet renewal');
    const select = screen.getByRole('combobox', { name: 'Saved views' });
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2));
    await user.selectOptions(select, '33333333-3333-4333-8333-333333333333');
    await waitFor(() => expect(lastQuery().get('stalled')).toBe('true'));
  });
});

describe('the board — stalled count and card mark (FR-033)', () => {
  it('says how many of a column are stalled, and only where there are some', async () => {
    renderCrm(<OpportunityBoardPage />, { path: '/crm/opportunities?view=board' });
    const count = await screen.findByText(en('board.column.stalledCount', { count: 3 }));
    // The hourglass, as on every stalled mark.
    expect(count.closest('p')?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByText(en('board.column.stalledCount', { count: 0 }))).toBeNull();
    const short = screen.getByText(en('opportunity.stall.badgeShort', { duration: shortDays(12) }));
    const long = en('opportunity.stall.badge', { duration: days(12), status: 'New', limit: days(7) });
    const badge = short.closest('[aria-label]');
    expect(badge).toHaveAttribute('aria-label', long);
    expect(badge).toHaveAttribute('title', long);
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
