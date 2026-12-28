import { describe, expect, it, vi } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { ProjectHistoryService } from './history-service.js';

/**
 * What `GET /projects/:id/history` serves of the entries it reads, against stub
 * ports (issue #3628): held before the reading moved to `readRecordHistory`,
 * and the same after it.
 */
const PROJECT = '00000000-0000-4000-8000-000000362801';
const ADMIN = '00000000-0000-4000-8000-000000362802';
const CUSTOMER = '00000000-0000-4000-8000-000000362803';
const ROW = '00000000-0000-4000-8000-000000362804';
const FOREIGN_ROW = '00000000-0000-4000-8000-000000362805';

interface StubEntry {
  before?: unknown;
  after?: unknown;
  admin?: string;
  customer?: string;
  callerSource?: string;
}

function build(entries: StubEntry[], mayReadCustomFields = true) {
  const rows = [
    {
      id: ROW,
      projectId: PROJECT,
      before: { valueAmount: '1.00', valueCurrency: 'PLN', customFieldValues: { budget: null } },
      after: { valueAmount: '2.00', valueCurrency: 'PLN', customFieldValues: { budget: 5 } },
    },
    { id: FOREIGN_ROW, projectId: ADMIN, before: { title: 'Theirs' }, after: { title: 'Not ours' } },
  ];
  const execute = vi.fn(async (_sql: string, [projectId, ids]: [string, string]) =>
    rows.filter((row) => row.projectId === projectId && ids.includes(row.id)),
  );
  const service = new ProjectHistoryService({
    emFactory: () => ({ execute }) as never,
    access: { loadVisible: async () => ({ id: PROJECT }) } as never,
    auditLog: {
      query: async (filter?: { limit?: number }) =>
        entries.slice(0, filter?.limit).map((entry, index) => ({
          id: `entry-${index}`,
          actedAt: new Date(Date.UTC(2026, 11, 28, 12) - index * 1000),
          action: 'projects.project.update',
          actorAdminUserId: entry.admin ?? null,
          actorCustomerAccountId: entry.customer ?? null,
          callerSource: entry.callerSource ?? null,
          stateBefore: entry.before,
          stateAfter: entry.after,
        })) as never,
    },
    adminUsers: { findByIds: async () => [{ id: ADMIN, firstName: 'Ada', lastName: 'Admin', email: 'ada@example.test' }] } as never,
    references: { resolveMany: async (texts: readonly unknown[]) => texts.map(() => []) } as never,
    mayReadCustomFields: async () => mayReadCustomFields,
  });
  return {
    execute,
    list: (limit = 50, cursor?: string) =>
      withSystemScope('test: project history', () => service.list(PROJECT, { limit, ...(cursor ? { cursor } : {}) })),
  };
}

const CHANGED = {
  before: { state: 'active' },
  after: { state: 'active', changedFields: ['value'], changedCustomFields: ['budget'], valueChangeId: ROW },
};

describe('ProjectHistoryService.list', () => {
  it('serves the amount and the currency in place of the one name `value`', async () => {
    const page = await build([CHANGED]).list();
    expect(page.data[0]).toMatchObject({
      before: { state: 'active', valueAmount: '1.00', valueCurrency: 'PLN', customFieldValues: { budget: null } },
      after: { state: 'active', valueAmount: '2.00', valueCurrency: 'PLN', customFieldValues: { budget: 5 } },
    });
    expect(Object.keys(page.data[0]!.after as object).sort()).toEqual(['customFieldValues', 'state', 'valueAmount', 'valueCurrency']);
  });

  it('serves neither the values nor the names of custom fields to a reader who may not read them', async () => {
    const page = await build([CHANGED], false).list();
    expect(page.data[0]).toMatchObject({
      before: { state: 'active', valueAmount: '1.00', valueCurrency: 'PLN' },
      after: { state: 'active', valueAmount: '2.00', valueCurrency: 'PLN' },
    });
    expect(JSON.stringify(page.data)).not.toContain('budget');
  });

  it('keeps the names, and never the values, of a pointer to another Project’s row', async () => {
    const page = await build([{ before: null, after: { changedFields: ['title'], valueChangeId: FOREIGN_ROW } }]).list();
    expect(page.data[0]).toMatchObject({ before: null, after: { changedFields: ['title'] } });
    expect(JSON.stringify(page.data)).not.toContain('ours');
  });

  it('names an administrator, says that a customer wrote an entry without a name, and otherwise the system (#3628)', async () => {
    const page = await build([{ admin: ADMIN }, { customer: CUSTOMER }, {}]).list();
    expect(page.data.map((entry) => entry.actor)).toEqual([
      { kind: 'admin', id: ADMIN, name: 'Ada Admin' },
      { kind: 'customer', id: null, name: null },
      { kind: 'system', id: null, name: null },
    ]);
  });

  it('serves the code the caller named itself with, of a new entry and of one recorded before 0.116.0 (#2720)', async () => {
    const page = await build([
      { before: { state: 'active' }, after: { state: 'closed' }, callerSource: 'erp.sync' },
      { before: { state: 'active' }, after: { state: 'closed', source: 'erp.sync' } },
      { before: { state: 'active' }, after: { state: 'closed' } },
    ]).list();
    expect(page.data.map((entry) => entry.callerSource)).toEqual(['erp.sync', 'erp.sync', null]);
    for (const entry of page.data) expect(entry.after).toEqual({ state: 'closed' });
  });

  it('pages, and says on its last page only that earlier entries exist', async () => {
    const { list } = build(Array.from({ length: 501 }, () => ({})));
    const first = await list(400);
    expect(first).toMatchObject({ truncated: false, pagination: { hasMore: true } });
    const last = await list(400, first.pagination.cursor!);
    expect(last.data).toHaveLength(99);
    expect(last).toMatchObject({ truncated: true, pagination: { hasMore: false, cursor: null } });
  });
});
