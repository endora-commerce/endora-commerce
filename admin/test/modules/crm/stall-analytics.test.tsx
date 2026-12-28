import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  OpportunityStallBucket,
  OpportunityStalledNow,
  OpportunityStallOutcomes,
  OpportunityStallTrend,
  OpportunityTimeInStatusRow,
} from '@endora-commerce/contracts';
import { ADMIN_ID, ORGANIZATION_ID, WORKFLOW, core, crmLookupResponse, en, renderCrm } from './crm-fixtures';

/**
 * The stall section of the CRM analytics screen (`specs/224-crm-stalled-opportunities/` T110;
 * FR-050 – FR-057, `contracts/admin-ui.md` §3): three figures and the extended *Average time in
 * status*, each chart hidden from assistive technology above a table of the same numbers, money
 * per currency with the weighted value only where there is one, and each figure's own loading,
 * empty and failed state.
 */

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

/** ECharts draws on a canvas jsdom does not have: a marker carrying the option instead. */
vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    EChart: (props: { option: unknown }) => <div data-testid="echart" data-option={JSON.stringify(props.option)} />,
  };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { AnalyticsPage } = await import('../../../../packages/modules/crm/src/admin/pages/AnalyticsPage');
const labels = await import('../../../../packages/modules/crm/src/admin/lib/labels');

/** An amount as the screen writes it, no-break spaces folded as `toHaveTextContent` folds them. */
const money = (amount: string, currency: string): string => labels.moneyLabel(amount, currency).replace(/\s+/g, ' ');
const weighted = (amount: string, currency: string): string =>
  en('analytics.stall.weighted', { amount: labels.moneyLabel(amount, currency) }).replace(/\s+/g, ' ');

const BASE = '/api/v1/admin/crm/analytics';
const NOTHING: OpportunityStallBucket = { count: 0, values: [] };
const bucket = (count: number, ...values: Array<[string, string, string | null, number?]>): OpportunityStallBucket => ({
  count,
  values: values.map(([currency, total, weightedTotal, unweightedCount]) => ({
    currency,
    total,
    weighted: weightedTotal,
    unweightedCount: unweightedCount ?? 0,
  })),
});

const STALLED_NOW: OpportunityStalledNow = {
  groupBy: 'status',
  rows: [
    {
      key: { kind: 'status', id: 'negotiation', name: 'Negotiation' },
      stalled: bucket(3, ['EUR', '500.00', '200.00'], ['PLN', '1000.00', '400.00']),
      overdue: bucket(1, ['EUR', '500.00', '200.00']),
      both: { count: 1 },
    },
    {
      key: { kind: 'status', id: 'qualified', name: 'Qualified' },
      stalled: bucket(1, ['PLN', '2000.00', null, 1]),
      overdue: NOTHING,
      both: { count: 0 },
    },
  ],
  totals: {
    stalled: bucket(4, ['EUR', '500.00', '200.00'], ['PLN', '3000.00', '400.00', 1]),
    overdue: bucket(1, ['EUR', '500.00', '200.00']),
    both: { count: 1 },
  },
  truncated: false,
};

const TREND: OpportunityStallTrend = {
  bucket: 'day',
  firstRecordedAt: '2026-03-02T10:00:00.000Z',
  rows: [
    { period: '2026-03-05', crossed: bucket(1, ['PLN', '1000.00', '400.00']), silent: bucket(1, ['EUR', '200.00', null, 1]) },
    { period: '2026-03-10', crossed: NOTHING, silent: bucket(1, ['PLN', '500.00', '250.00']) },
  ],
};

const OUTCOMES: OpportunityStallOutcomes = {
  groupBy: 'status',
  rows: [
    {
      key: { kind: 'status', id: 'negotiation', name: 'Negotiation' },
      won: bucket(1, ['PLN', '1000.00', '400.00']),
      lost: NOTHING,
      closed: NOTHING,
      movedOn: bucket(1, ['PLN', '400.00', null, 1]),
      stillStalled: bucket(1, ['PLN', '500.00', '250.00']),
    },
  ],
  totals: {
    won: bucket(1, ['PLN', '1000.00', '400.00']),
    lost: NOTHING,
    closed: NOTHING,
    movedOn: bucket(1, ['PLN', '400.00', null, 1]),
    stillStalled: bucket(1, ['PLN', '500.00', '250.00']),
  },
  truncated: false,
};

const STAYS: OpportunityTimeInStatusRow[] = [
  { statusCode: 'new', averageSeconds: 12 * 86_400, sampleCount: 7, thresholdDays: 7, overThresholdCount: 4 },
  { statusCode: 'qualified', averageSeconds: 9 * 3600, sampleCount: 3, thresholdDays: null, overThresholdCount: null },
];

type Figure =
  | 'handling-time'
  | 'time-in-status'
  | 'rep-effectiveness'
  | 'top-opportunities'
  | 'average-value'
  | 'stalled-now'
  | 'stall-trend'
  | 'stall-outcomes';
let answers: Record<Figure, (query: URLSearchParams) => Promise<unknown>>;

const figureOf = (path: string): Figure | null =>
  path.startsWith(`${BASE}/`) ? (path.slice(BASE.length + 1).split('?')[0] as Figure) : null;
const requests = (figure: Figure): URLSearchParams[] =>
  getSpy.mock.calls
    .map(([path]) => String(path))
    .filter((path) => figureOf(path) === figure)
    .map((path) => new URLSearchParams(path.split('?')[1] ?? ''));
const last = (figure: Figure): URLSearchParams => requests(figure).at(-1) as URLSearchParams;

beforeEach(() => {
  getSpy.mockReset();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-15T12:00:00.000Z') });
  const answer = (data: unknown) => () => Promise.resolve({ data, timeZone: 'UTC' });
  answers = {
    'handling-time': answer({
      averageSeconds: null,
      closedCount: 0,
      byOutcome: { won: { averageSeconds: null, closedCount: 0 }, lost: { averageSeconds: null, closedCount: 0 } },
    }),
    'time-in-status': answer(STAYS),
    'rep-effectiveness': answer([]),
    'top-opportunities': answer([]),
    'average-value': answer([]),
    'stalled-now': answer(STALLED_NOW),
    'stall-trend': answer(TREND),
    'stall-outcomes': answer(OUTCOMES),
  };
  getSpy.mockImplementation((path: string) => {
    const lookup = crmLookupResponse(path);
    if (lookup) return lookup;
    if (path === '/api/v1/admin/crm/workflow') return Promise.resolve({ data: WORKFLOW });
    const figure = figureOf(path);
    if (figure) return answers[figure](new URLSearchParams(path.split('?')[1] ?? ''));
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function open(): void {
  renderCrm(<AnalyticsPage />, {
    path: '/crm/analytics',
    pattern: '/crm/analytics',
    permissions: ['crm:read', 'crm:analytics'],
  });
}

const card = (titleKey: string): HTMLElement => screen.getByRole('region', { name: en(titleKey) });
const optionOf = <T,>(region: HTMLElement): T =>
  JSON.parse(within(region).getByTestId('echart').getAttribute('data-option') ?? '{}') as T;

describe('the stall section of CRM analytics', () => {
  it('has its own heading, says what a day is, and from when stalls are recorded (FR-057)', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 2, name: en('analytics.stall.title') })).toBeInTheDocument();
    expect(screen.getByText(en('analytics.stall.dayNote'))).toBeInTheDocument();
    expect(
      await screen.findByText(en('analytics.stall.recordedFrom', { date: labels.calendarDateLabel('2026-03-02', 'en') })),
    ).toBeInTheDocument();
  });

  describe('stalled now', () => {
    it('asks for now — no range — and draws stalled and overdue per group, hidden from assistive technology', async () => {
      open();
      const now = card('analytics.stall.now.title');
      await within(now).findByRole('table', { name: en('analytics.stall.now.title') });
      expect(last('stalled-now').has('from')).toBe(false);
      expect(last('stalled-now').get('groupBy')).toBe('status');
      const chart = within(now).getByTestId('echart');
      expect(chart.closest('[aria-hidden="true"]')).not.toBeNull();
      const option = optionOf<{ yAxis: { data: string[] }; series: Array<{ name: string; data: number[] }> }>(now);
      expect(option.yAxis.data).toEqual(['Negotiation', 'Qualified']);
      expect(option.series.map((series) => [series.name, series.data])).toEqual([
        [en('analytics.stall.now.col.stalled'), [3, 1]],
        [en('analytics.stall.now.col.overdue'), [1, 0]],
      ]);
    });

    it('tables the same numbers, one line per currency, weighted only where there is a probability', async () => {
      open();
      const now = card('analytics.stall.now.title');
      const table = await within(now).findByRole('table', { name: en('analytics.stall.now.title') });
      const row = (name: string): HTMLElement => within(table).getByText(name).closest('tr') as HTMLElement;
      expect(row('Negotiation')).toHaveTextContent(money('500.00', 'EUR'));
      expect(row('Negotiation')).toHaveTextContent(money('1000.00', 'PLN'));
      expect(row('Negotiation')).toHaveTextContent(weighted('400.00', 'PLN'));
      // No probability on the status: no weighted figure, never a 0.
      expect(row('Qualified')).toHaveTextContent(money('2000.00', 'PLN'));
      expect(row('Qualified')).not.toHaveTextContent('≈');
      const total = row(en('analytics.stall.col.total'));
      expect(total).toHaveTextContent(money('3000.00', 'PLN'));
      expect(total).toHaveTextContent(en('analytics.stall.unweighted', { count: 1 }));
      expect(within(now).queryByText(en('analytics.stall.noProbability'))).toBeNull();
    });

    it('says where to set a probability when no status has one', async () => {
      answers['stalled-now'] = () =>
        Promise.resolve({
          data: {
            ...STALLED_NOW,
            rows: [STALLED_NOW.rows[1]],
            totals: { stalled: bucket(1, ['PLN', '2000.00', null, 1]), overdue: NOTHING, both: { count: 0 } },
          },
          timeZone: 'UTC',
        });
      open();
      const now = card('analytics.stall.now.title');
      expect(await within(now).findByText(en('analytics.stall.noProbability'))).toBeInTheDocument();
    });

    it('breaks down by representative, the unassigned by name, and by source in the bundle\'s words', async () => {
      answers['stalled-now'] = (query) =>
        Promise.resolve({
          timeZone: 'UTC',
          data:
            query.get('groupBy') === 'assignee'
              ? {
                  ...STALLED_NOW,
                  groupBy: 'assignee',
                  rows: [
                    { ...STALLED_NOW.rows[0], key: { kind: 'assignee', id: ADMIN_ID, name: 'Anna Nowak' } },
                    { ...STALLED_NOW.rows[1], key: { kind: 'assignee', id: null, name: '' } },
                  ],
                }
              : query.get('groupBy') === 'source'
                ? { ...STALLED_NOW, groupBy: 'source', rows: [{ ...STALLED_NOW.rows[0], key: { kind: 'source', id: 'order', name: '' } }] }
                : STALLED_NOW,
        });
      open();
      const now = card('analytics.stall.now.title');
      await within(now).findByRole('table');
      await userEvent.selectOptions(within(now).getByLabelText(en('analytics.stall.groupBy')), en('analytics.stall.groupBy.assignee'));
      await waitFor(() => expect(last('stalled-now').get('groupBy')).toBe('assignee'));
      expect(await within(now).findByText('Anna Nowak')).toBeInTheDocument();
      expect(within(now).getByText(en('analytics.stall.unassigned'))).toBeInTheDocument();
      await userEvent.selectOptions(within(now).getByLabelText(en('analytics.stall.groupBy')), en('analytics.stall.groupBy.source'));
      expect(await within(now).findByText(en('opportunity.source.order'))).toBeInTheDocument();
      // The other figures were not asked again for a choice that is not theirs.
      expect(requests('stall-outcomes')).toHaveLength(1);
    });

    it('says when the organization breakdown lists only its largest groups', async () => {
      answers['stalled-now'] = () =>
        Promise.resolve({
          timeZone: 'UTC',
          data: {
            ...STALLED_NOW,
            groupBy: 'organization',
            rows: [{ ...STALLED_NOW.rows[0], key: { kind: 'organization', id: ORGANIZATION_ID, name: 'Acme' } }],
            truncated: true,
          },
        });
      open();
      const now = card('analytics.stall.now.title');
      expect(await within(now).findByText(en('analytics.stall.truncated'))).toBeInTheDocument();
    });

    it('says so when nothing is stalled or overdue', async () => {
      answers['stalled-now'] = () =>
        Promise.resolve({
          timeZone: 'UTC',
          data: { ...STALLED_NOW, rows: [], totals: { stalled: NOTHING, overdue: NOTHING, both: { count: 0 } } },
        });
      open();
      expect(await within(card('analytics.stall.now.title')).findByText(en('analytics.stall.now.empty'))).toBeInTheDocument();
    });
  });

  describe('stalls over time', () => {
    it('stacks crossed and silent per day of the range, and tables the periods that hold any', async () => {
      open();
      const over = card('analytics.stall.trend.title');
      const table = await within(over).findByRole('table', { name: en('analytics.stall.trend.title') });
      expect(last('stall-trend').get('from')).toBe('2026-03-01');
      const option = optionOf<{ xAxis: { data: string[] }; series: Array<{ name: string; stack: string; data: number[] }> }>(over);
      // Every day of March on the axis, the empty ones included.
      expect(option.xAxis.data).toHaveLength(31);
      expect(option.series.map((series) => series.name)).toEqual([en('analytics.stall.crossed'), en('analytics.stall.silent')]);
      expect(new Set(option.series.map((series) => series.stack)).size).toBe(1);
      expect(option.series[0]?.data[4]).toBe(1);
      expect(option.series[1]?.data[9]).toBe(1);
      const rows = within(table).getAllByRole('row').slice(1);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent(labels.calendarDateLabel('2026-03-05', 'en'));
      expect(rows[0]).toHaveTextContent(money('1000.00', 'PLN'));
      expect(rows[0]).toHaveTextContent(money('200.00', 'EUR'));
      expect(within(over).getByText(en('analytics.stall.trend.note'))).toBeInTheDocument();
    });

    it('says nothing was recorded yet before the first fact, and that the range holds none after it', async () => {
      answers['stall-trend'] = () =>
        Promise.resolve({ timeZone: 'UTC', data: { bucket: 'day', firstRecordedAt: null, rows: [] } });
      answers['stall-outcomes'] = () =>
        Promise.resolve({ timeZone: 'UTC', data: { ...OUTCOMES, rows: [], totals: { won: NOTHING, lost: NOTHING, closed: NOTHING, movedOn: NOTHING, stillStalled: NOTHING } } });
      open();
      expect(
        await within(card('analytics.stall.trend.title')).findByText(en('analytics.stall.empty.nothingYet')),
      ).toBeInTheDocument();
      expect(
        await within(card('analytics.stall.outcomes.title')).findByText(en('analytics.stall.empty.nothingYet')),
      ).toBeInTheDocument();
    });

    it('says the range holds no stall once stalls are being recorded', async () => {
      answers['stall-trend'] = () =>
        Promise.resolve({ timeZone: 'UTC', data: { bucket: 'day', firstRecordedAt: '2026-01-02T10:00:00.000Z', rows: [] } });
      open();
      expect(
        await within(card('analytics.stall.trend.title')).findByText(en('analytics.stall.trend.empty')),
      ).toBeInTheDocument();
    });

    it('says it is loading until the figure arrives', async () => {
      let arrive: (value: unknown) => void = () => undefined;
      answers['stall-trend'] = () => new Promise((resolve) => (arrive = resolve));
      open();
      const over = await screen.findByRole('region', { name: en('analytics.stall.trend.title') });
      expect(within(over).getByRole('status')).toHaveTextContent(core('common.state.loading'));
      arrive({ data: TREND, timeZone: 'UTC' });
      expect(await within(over).findByRole('table')).toBeInTheDocument();
    });
  });

  describe('after stalling', () => {
    it('stacks the five outcomes per group and tables each outcome\'s count and value', async () => {
      open();
      const after = card('analytics.stall.outcomes.title');
      const table = await within(after).findByRole('table', { name: en('analytics.stall.outcomes.title') });
      for (const outcome of ['won', 'lost', 'closed', 'movedOn', 'stillStalled']) {
        expect(within(table).getByRole('columnheader', { name: en(`analytics.stall.outcome.${outcome}`) })).toBeInTheDocument();
      }
      const row = within(table).getByText('Negotiation').closest('tr') as HTMLElement;
      expect(row).toHaveTextContent(money('1000.00', 'PLN'));
      expect(row).toHaveTextContent(money('500.00', 'PLN'));
      const option = optionOf<{ series: Array<{ name: string; stack: string; data: number[] }> }>(after);
      expect(option.series).toHaveLength(5);
      expect(new Set(option.series.map((series) => series.stack)).size).toBe(1);
      expect(within(after).getByTestId('echart').closest('[aria-hidden="true"]')).not.toBeNull();
    });

    it('asks for the chosen breakdown over the range', async () => {
      open();
      const after = card('analytics.stall.outcomes.title');
      await within(after).findByRole('table');
      expect(last('stall-outcomes').get('from')).toBe('2026-03-01');
      await userEvent.selectOptions(within(after).getByLabelText(en('analytics.stall.groupBy')), en('analytics.stall.groupBy.organization'));
      await waitFor(() => expect(last('stall-outcomes').get('groupBy')).toBe('organization'));
    });

    it('shows a failed figure in the server\'s words and tries again', async () => {
      let fail = true;
      answers['stall-outcomes'] = () =>
        fail
          ? Promise.reject(new ApiError(500, { error: { code: 'INTERNAL', message: 'Not available right now.' } }))
          : Promise.resolve({ data: OUTCOMES, timeZone: 'UTC' });
      open();
      const after = await screen.findByRole('region', { name: en('analytics.stall.outcomes.title') });
      expect(await within(after).findByText('Not available right now.')).toBeInTheDocument();
      fail = false;
      await userEvent.click(within(after).getByRole('button', { name: core('common.action.retry') }));
      expect(await within(after).findByRole('table')).toBeInTheDocument();
    });
  });

  describe('average time in status, against today\'s threshold (FR-053)', () => {
    it('adds the alert threshold and the stays over it, and marks the threshold on the chart', async () => {
      open();
      const stays = card('analytics.status.title');
      const table = await within(stays).findByRole('table', { name: en('analytics.status.title') });
      expect(within(table).getByRole('columnheader', { name: en('analytics.status.col.threshold') })).toBeInTheDocument();
      expect(within(table).getByRole('columnheader', { name: en('analytics.status.col.overThreshold') })).toBeInTheDocument();
      const row = (name: string): HTMLElement => within(table).getByText(name).closest('tr') as HTMLElement;
      expect(row('New')).toHaveTextContent('7 days');
      expect(row('New').lastElementChild).toHaveTextContent('4');
      expect(row('Qualified').lastElementChild).toHaveTextContent('—');
      expect(within(stays).getByText(en('analytics.status.thresholdNote'))).toBeInTheDocument();
      const option = optionOf<{ series: Array<{ markLine?: { data: Array<{ xAxis: number }> } }> }>(stays);
      expect(option.series[0]?.markLine?.data.map((line) => line.xAxis)).toEqual([7]);
    });
  });
});
