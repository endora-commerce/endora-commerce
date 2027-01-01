import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  OpportunityWorkflow,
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
const money = (amount: string, currency: string): string => labels.moneyLabel(amount, currency, 'en').replace(/\s+/g, ' ');
const weighted = (amount: string, currency: string): string =>
  en('analytics.stall.weighted', { amount: labels.moneyLabel(amount, currency, 'en') }).replace(/\s+/g, ' ');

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

/** The fixture's workflow with an alert threshold on *Qualified*: stalls can happen. */
const THRESHOLDED: OpportunityWorkflow = {
  ...WORKFLOW,
  statuses: WORKFLOW.statuses.map((status) => (status.code === 'qualified' ? { ...status, stallThresholdDays: 3 } : status)),
};
let workflow: OpportunityWorkflow;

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
  workflow = THRESHOLDED;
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
    if (path === '/api/v1/admin/crm/workflow') return Promise.resolve({ data: workflow });
    const figure = figureOf(path);
    if (figure) return answers[figure](new URLSearchParams(path.split('?')[1] ?? ''));
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function open(permissions: readonly string[] = ['crm:read', 'crm:analytics']): void {
  renderCrm(<AnalyticsPage />, { path: '/crm/analytics', pattern: '/crm/analytics', permissions });
}

/** The card: the first region of that name — its table's scroller, inside it, is named alike. */
const card = (titleKey: string): HTMLElement => screen.getAllByRole('region', { name: en(titleKey) })[0] as HTMLElement;
const findCard = async (titleKey: string): Promise<HTMLElement> =>
  (await screen.findAllByRole('region', { name: en(titleKey) }))[0] as HTMLElement;
/** A figure's *Group by*, named for the figure it belongs to. */
const groupByOf = (region: HTMLElement, titleKey: string): HTMLElement =>
  within(region).getByLabelText(`${en('analytics.stall.groupBy')} — ${en(titleKey)}`);
const NO_THRESHOLD: OpportunityWorkflow = WORKFLOW;
const EMPTY_NOW = { stalled: NOTHING, overdue: NOTHING, both: { count: 0 } };
const EMPTY_OUTCOMES = { won: NOTHING, lost: NOTHING, closed: NOTHING, movedOn: NOTHING, stillStalled: NOTHING };
type Series = { name: string; stack?: string; data: number[]; itemStyle: Record<string, unknown>; markArea?: { data: Array<Array<{ name?: string; xAxis: string }>> } };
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

    it('says how many have no probability on a currency line with none weighted, beside a weighted currency (FR-054)', async () => {
      answers['stalled-now'] = () =>
        Promise.resolve({
          timeZone: 'UTC',
          data: {
            ...STALLED_NOW,
            rows: [
              {
                ...STALLED_NOW.rows[0],
                stalled: bucket(3, ['EUR', '500.00', '200.00'], ['PLN', '1000.00', null, 2]),
              },
            ],
          },
        });
      open();
      const now = card('analytics.stall.now.title');
      const table = await within(now).findByRole('table', { name: en('analytics.stall.now.title') });
      const cell = within(table).getByText(money('1000.00', 'PLN')).closest('li') as HTMLElement;
      expect(cell).toHaveTextContent(en('analytics.stall.unweighted', { count: 2 }));
      expect(cell).not.toHaveTextContent('≈');
      const euro = within(table).getAllByText(money('500.00', 'EUR'))[0]?.closest('li') as HTMLElement;
      expect(euro).toHaveTextContent(weighted('200.00', 'EUR'));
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
      open(['crm:read', 'crm:analytics', 'crm:configure']);
      const now = card('analytics.stall.now.title');
      expect(await within(now).findByText(en('analytics.stall.noProbability'))).toBeInTheDocument();
      expect(within(now).getByRole('link', { name: en('analytics.stall.setProbabilities') })).toHaveAttribute('href', '/crm/workflow');
    });

    it('leads to the workflow for a probability only whoever may change it', async () => {
      answers['stalled-now'] = () =>
        Promise.resolve({
          data: { ...STALLED_NOW, rows: [STALLED_NOW.rows[1]], totals: { ...EMPTY_NOW, stalled: bucket(1, ['PLN', '2000.00', null, 1]) } },
          timeZone: 'UTC',
        });
      open();
      const now = card('analytics.stall.now.title');
      expect(await within(now).findByText(en('analytics.stall.noProbability'))).toBeInTheDocument();
      expect(within(now).queryByRole('link', { name: en('analytics.stall.setProbabilities') })).toBeNull();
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
      await userEvent.selectOptions(groupByOf(now, 'analytics.stall.now.title'), en('analytics.stall.groupBy.assignee'));
      await waitFor(() => expect(last('stalled-now').get('groupBy')).toBe('assignee'));
      expect(await within(now).findByText('Anna Nowak')).toBeInTheDocument();
      expect(within(now).getByText(en('analytics.stall.unassigned'))).toBeInTheDocument();
      await userEvent.selectOptions(groupByOf(now, 'analytics.stall.now.title'), en('analytics.stall.groupBy.source'));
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
      const over = await findCard('analytics.stall.trend.title');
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
      await userEvent.selectOptions(groupByOf(after, 'analytics.stall.outcomes.title'), en('analytics.stall.groupBy.organization'));
      await waitFor(() => expect(last('stall-outcomes').get('groupBy')).toBe('organization'));
    });

    it('shows a failed figure in the server\'s words and tries again', async () => {
      let fail = true;
      answers['stall-outcomes'] = () =>
        fail
          ? Promise.reject(new ApiError(500, { error: { code: 'INTERNAL', message: 'Not available right now.' } }))
          : Promise.resolve({ data: OUTCOMES, timeZone: 'UTC' });
      open();
      const after = await findCard('analytics.stall.outcomes.title');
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
  describe('the design review (T139)', () => {
    it('stacks the three figures full width, heads each at level 3 under the section, and lets a table scroll by keyboard', async () => {
      open();
      for (const key of ['analytics.stall.now.title', 'analytics.stall.trend.title', 'analytics.stall.outcomes.title']) {
        const region = await findCard(key);
        expect(region.className, key).toContain('lg:col-span-2');
        expect(within(region).getByRole('heading', { level: 3, name: en(key) })).toBeInTheDocument();
        const table = await within(region).findByRole('table', { name: en(key) });
        const scroller = table.closest('[role="region"]') as HTMLElement;
        expect(scroller, key).not.toBe(region);
        expect(scroller).toHaveAttribute('tabindex', '0');
        expect(scroller).toHaveAccessibleName(en(key));
        expect(scroller.className).toContain('focus-visible:ring-2');
      }
    });

    it('heads each table\'s rows and columns, totals in its footer, its caption for a screen reader', async () => {
      open();
      const now = card('analytics.stall.now.title');
      const table = await within(now).findByRole('table', { name: en('analytics.stall.now.title') });
      expect(within(table).getByRole('rowheader', { name: 'Negotiation' })).toHaveAttribute('scope', 'row');
      for (const header of within(table).getAllByRole('columnheader')) expect(header).toHaveAttribute('scope', 'col');
      const total = within(table).getByRole('rowheader', { name: en('analytics.stall.col.total') });
      expect(total.closest('tfoot')).not.toBeNull();
      expect(table.querySelector('caption')).toHaveClass('sr-only');
      const after = card('analytics.stall.outcomes.title');
      const outcomes = await within(after).findByRole('table');
      expect(within(outcomes).getByRole('rowheader', { name: en('analytics.stall.col.total') }).closest('tfoot')).not.toBeNull();
    });

    it('writes counts in the reader\'s language', async () => {
      answers['stalled-now'] = () =>
        Promise.resolve({
          timeZone: 'UTC',
          data: { ...STALLED_NOW, totals: { ...STALLED_NOW.totals, stalled: { ...STALLED_NOW.totals.stalled, count: 1234 } } },
        });
      open();
      const now = card('analytics.stall.now.title');
      const table = await within(now).findByRole('table');
      expect(within(table).getByRole('rowheader', { name: en('analytics.stall.col.total') }).closest('tr')).toHaveTextContent('1,234');
    });

    it('says nothing can stall while no status has an alert threshold, and leads whoever may set one there', async () => {
      workflow = NO_THRESHOLD;
      answers['stalled-now'] = () => Promise.resolve({ timeZone: 'UTC', data: { ...STALLED_NOW, rows: [], totals: EMPTY_NOW } });
      answers['stall-trend'] = () => Promise.resolve({ timeZone: 'UTC', data: { bucket: 'day', firstRecordedAt: null, rows: [] } });
      answers['stall-outcomes'] = () =>
        Promise.resolve({ timeZone: 'UTC', data: { ...OUTCOMES, rows: [], totals: EMPTY_OUTCOMES } });
      open(['crm:read', 'crm:analytics', 'crm:configure']);
      const now = await findCard('analytics.stall.now.title');
      expect(await within(now).findByText(en('opportunity.stalled.empty.noThresholdTitle'))).toBeInTheDocument();
      expect(within(now).getByText(en('opportunity.stalled.empty.noThresholdBody'))).toBeInTheDocument();
      expect(within(now).queryByText(en('analytics.stall.now.empty'))).toBeNull();
      expect(within(now).getByRole('link', { name: en('opportunity.stalled.empty.noThresholdAction') })).toHaveAttribute(
        'href',
        '/crm/workflow',
      );
      for (const key of ['analytics.stall.trend.title', 'analytics.stall.outcomes.title']) {
        const region = card(key);
        expect(await within(region).findByText(en('analytics.stall.empty.nothingYet'))).toBeInTheDocument();
        expect(within(region).getByRole('link', { name: en('opportunity.stalled.empty.noThresholdAction') })).toHaveAttribute(
          'href',
          '/crm/workflow',
        );
      }
    });

    it('offers no way to the workflow to a reader who may not change it', async () => {
      workflow = NO_THRESHOLD;
      answers['stalled-now'] = () => Promise.resolve({ timeZone: 'UTC', data: { ...STALLED_NOW, rows: [], totals: EMPTY_NOW } });
      open();
      const now = await findCard('analytics.stall.now.title');
      expect(await within(now).findByText(en('opportunity.stalled.empty.noThresholdTitle'))).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: en('opportunity.stalled.empty.noThresholdAction') })).toBeNull();
    });

    it('says nothing is stalled once a threshold exists, with no way to the workflow', async () => {
      answers['stalled-now'] = () => Promise.resolve({ timeZone: 'UTC', data: { ...STALLED_NOW, rows: [], totals: EMPTY_NOW } });
      open(['crm:read', 'crm:analytics', 'crm:configure']);
      const now = await findCard('analytics.stall.now.title');
      expect(await within(now).findByText(en('analytics.stall.now.empty'))).toBeInTheDocument();
      expect(within(now).queryByRole('link')).toBeNull();
    });

    it('colours the outcomes by the theme\'s status tokens, segments apart, lost and still stalled patterned', async () => {
      open();
      const after = card('analytics.stall.outcomes.title');
      await within(after).findByRole('table');
      const { series } = optionOf<{ series: Series[] }>(after);
      // jsdom carries no theme: the colours are the kit's fallbacks for the tokens.
      expect(series.map((entry) => entry.itemStyle.color)).toEqual(['#008060', '#d72c0d', '#5c6370', '#1f6feb', '#b54708']);
      for (const entry of series) expect(entry.itemStyle).toMatchObject({ borderColor: '#ffffff', borderWidth: 1 });
      expect(series.map((entry) => entry.itemStyle.decal !== undefined)).toEqual([false, true, false, false, true]);
    });

    it('draws the second series of a figure as a patterned tint of the first, not grey', async () => {
      open();
      const over = card('analytics.stall.trend.title');
      await within(over).findByRole('table');
      const now = card('analytics.stall.now.title');
      for (const region of [over, now]) {
        const [first, second] = optionOf<{ series: Series[] }>(region).series;
        expect(second?.itemStyle.color).toBe(first?.itemStyle.color);
        expect(second?.itemStyle.opacity).toBe(0.45);
        expect(second?.itemStyle.decal).toBeDefined();
        expect(second?.itemStyle).toMatchObject({ borderColor: '#ffffff', borderWidth: 1 });
      }
    });

    it('shades the days before stalls were recorded, so they do not read as none, and labels the axis short', async () => {
      open();
      const over = card('analytics.stall.trend.title');
      await within(over).findByRole('table');
      const option = optionOf<{ xAxis: { data: string[] }; series: Series[] }>(over);
      const short = (day: number): string =>
        new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(Date.UTC(2026, 2, day));
      expect(option.xAxis.data[4]).toBe(short(5));
      // Recorded from 2 March: 1 March is shaded, and nothing after it.
      expect(option.series[0]?.markArea?.data).toEqual([
        [expect.objectContaining({ name: en('analytics.stall.trend.notRecorded'), xAxis: short(1) }), { xAxis: short(1) }],
      ]);
    });

    it('keeps asking for stalls now while the range is not a range — it does not use one', async () => {
      open();
      const now = await findCard('analytics.stall.now.title');
      await within(now).findByRole('table');
      await userEvent.selectOptions(screen.getByLabelText(en('analytics.filter.range')), en('analytics.filter.range.custom'));
      const from = screen.getByLabelText(en('analytics.filter.from'));
      await userEvent.clear(from);
      await userEvent.type(from, '04/10/2026');
      expect(await screen.findByText(en('analytics.filter.invalidRange'))).toBeInTheDocument();
      await userEvent.selectOptions(groupByOf(now, 'analytics.stall.now.title'), en('analytics.stall.groupBy.source'));
      await waitFor(() => expect(last('stalled-now').get('groupBy')).toBe('source'));
    });

    it('marks the thresholds inside the chart\'s top end, without names past two lines', async () => {
      answers['time-in-status'] = () =>
        Promise.resolve({
          timeZone: 'UTC',
          data: [
            { ...STAYS[0], thresholdDays: 7 },
            { ...STAYS[1], thresholdDays: 2, overThresholdCount: 1 },
            { statusCode: 'negotiation', averageSeconds: 4 * 86_400, sampleCount: 2, thresholdDays: 10, overThresholdCount: 0 },
          ],
        });
      open();
      const stays = card('analytics.status.title');
      await within(stays).findByRole('table');
      const line = optionOf<{ series: Array<{ markLine: { label: { position: string }; data: Array<{ label: { formatter: string } }> } }> }>(stays)
        .series[0]?.markLine;
      expect(line?.label.position).toBe('insideEndTop');
      expect(line?.data.map((entry) => entry.label.formatter)).toEqual(['2 days', '7 days', '10 days']);
    });
  });
});
