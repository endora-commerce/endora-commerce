import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgConstraint } from '@endora-commerce/platform/tenancy';

/**
 * `specs/224-crm-stalled-opportunities/` T105 (visibility, FR-055) and §4.2's truncation, over a
 * fake connection: a reader who reaches no Organization gets empty figures and **no statement
 * is run**; the organization breakdown answers its 50 largest groups and says so, while its
 * totals still cover every group. What each figure *is* over real rows is
 * `backend/test/integration/crm/stall-analytics.test.ts`.
 */

const scope: { constraint: OrgConstraint } = { constraint: { kind: 'all' } };

vi.mock('@endora-commerce/platform/tenancy', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/platform/tenancy')>(
    '@endora-commerce/platform/tenancy',
  );
  return {
    ...actual,
    orgConstraintFor: () => scope.constraint,
    getTenantContext: () => ({ mode: 'all', actor: { kind: 'admin', id: 'admin-1' } }),
  };
});

const { AnalyticsService } = await import('./analytics-service.js');

type Row = Record<string, unknown>;

function service(answer: (sql: string) => Row[] = () => []) {
  const execute = vi.fn(async (sql: string) => answer(sql));
  const findOrganizations = vi.fn(async (ids: readonly string[]) =>
    ids.map((organizationId) => ({ id: organizationId, name: `Org ${organizationId}` })),
  );
  const analytics = new AnalyticsService({
    emFactory: () => ({ getConnection: () => ({ execute }) }) as never,
    workflowRead: { loadGraph: vi.fn(async () => ({ statuses: [], get: () => undefined })) } as never,
    adminUsers: { findById: vi.fn(async () => null), findByIds: vi.fn(async () => []) } as never,
    organizations: { findByIds: findOrganizations } as never,
    summarize: async () => [],
    reportingTimeZone: async () => 'UTC',
    stallMoment: async () => ({
      now: new Date('2026-12-28T12:00:00.000Z'),
      quoteLedOn: false,
      timeZone: 'UTC',
      today: '2026-12-28',
    }),
  });
  return { analytics, execute, findOrganizations };
}

const NOTHING = { count: 0, values: [] };

beforeEach(() => {
  scope.constraint = { kind: 'all' };
});

describe('stall figures for a reader who reaches no Organization', () => {
  it('are empty, and not one statement is run', async () => {
    scope.constraint = { kind: 'allowed', organizationIds: [] };
    const { analytics, execute } = service();
    expect(await analytics.stalledNow({ groupBy: 'organization' })).toEqual({
      timeZone: 'UTC',
      data: {
        groupBy: 'organization',
        rows: [],
        totals: { stalled: NOTHING, overdue: NOTHING, both: { count: 0 } },
        truncated: false,
      },
    });
    expect(await analytics.stallTrend({ from: '2026-12-01', to: '2026-12-31' })).toEqual({
      timeZone: 'UTC',
      data: { bucket: 'day', firstRecordedAt: null, rows: [] },
    });
    expect(await analytics.stallOutcomes({ from: '2026-12-01', to: '2026-12-31', groupBy: 'status' })).toEqual({
      timeZone: 'UTC',
      data: {
        groupBy: 'status',
        rows: [],
        totals: { won: NOTHING, lost: NOTHING, closed: NOTHING, movedOn: NOTHING, stillStalled: NOTHING },
        truncated: false,
      },
    });
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('the organization breakdown', () => {
  const bucketColumns = (prefix: string, count: number) => ({
    [`${prefix}_count`]: count,
    [`${prefix}_total`]: count > 0 ? `${count}00.00` : '0.00',
    [`${prefix}_weighted`]: null,
    [`${prefix}_unweighted`]: count,
  });

  it('answers the 50 largest groups by stalled and overdue count, and totals over all of them', async () => {
    const groups: Row[] = Array.from({ length: 52 }, (_, index) => ({
      key_id: `org-${String(index).padStart(2, '0')}`,
      currency: 'PLN',
      is_total: 0,
      ...bucketColumns('stalled', index + 1),
      ...bucketColumns('overdue', 1),
      both_count: 0,
    }));
    const totals: Row = { key_id: null, currency: 'PLN', is_total: 1, ...bucketColumns('stalled', 1378), ...bucketColumns('overdue', 52), both_count: 0 };
    const { analytics, findOrganizations } = service(() => [...groups, totals]);

    const { data } = await analytics.stalledNow({ groupBy: 'organization' });
    expect(data.truncated).toBe(true);
    expect(data.rows).toHaveLength(50);
    // Largest first; the two smallest (`org-00`, `org-01`) are left out.
    expect(data.rows[0]?.key).toEqual({ kind: 'organization', id: 'org-51', name: 'Org org-51' });
    expect(data.rows.map((row) => row.key.id)).not.toContain('org-00');
    expect(data.rows.map((row) => row.key.id)).not.toContain('org-01');
    // Only the answered groups are named.
    expect(findOrganizations.mock.calls[0]?.[0]).toHaveLength(50);
    expect(data.totals.stalled).toEqual({
      count: 1378,
      values: [{ currency: 'PLN', total: '137800.00', weighted: null, unweightedCount: 1378 }],
    });
  });

  it('is not truncated at 50 groups or fewer', async () => {
    const { analytics } = service(() => [
      { key_id: 'org-a', currency: 'PLN', is_total: 0, ...bucketColumns('stalled', 1), ...bucketColumns('overdue', 0), both_count: 0 },
      { key_id: null, currency: 'PLN', is_total: 1, ...bucketColumns('stalled', 1), ...bucketColumns('overdue', 0), both_count: 0 },
    ]);
    const { data } = await analytics.stalledNow({ groupBy: 'organization' });
    expect(data.truncated).toBe(false);
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]?.overdue).toEqual(NOTHING);
  });
});
