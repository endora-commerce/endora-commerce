import { describe, expect, it } from 'vitest';
import type { AuditLogEntry } from './audit-log-entry.entity.js';
import {
  RECORD_HISTORY_REACH,
  readCallerSource,
  readRecordHistory,
  withStoredValues,
  withoutCustomFields,
  type RecordHistoryInput,
  type RecordValueChange,
} from './record-history.js';

/** Issue #1031 — the part of a record's history every module reads alike. */

const RECORD = '00000000-0000-4000-8000-0000001031c1';
const ADMIN = '00000000-0000-4000-8000-0000001031c2';
const GONE = '00000000-0000-4000-8000-0000001031c3';
const ROW = '00000000-0000-4000-8000-0000001031c4';

function entry(index: number, over: Partial<AuditLogEntry> = {}): AuditLogEntry {
  return {
    id: `entry-${index}`,
    action: 'thing.update',
    actedAt: new Date('2026-12-01T10:00:00Z'),
    actorAdminUserId: null,
    stateBefore: null,
    stateAfter: {},
    ...over,
  } as unknown as AuditLogEntry;
}

function read(entries: AuditLogEntry[], over: Partial<RecordHistoryInput> = {}) {
  const asked: { limits: Array<number | undefined>; ids: string[][] } = { limits: [], ids: [] };
  const page = readRecordHistory(
    {
      auditLog: {
        query: async (filter) => {
          asked.limits.push(filter?.limit);
          expect(filter).toMatchObject({ objectType: 'thing', objectId: RECORD });
          return entries.slice(0, filter?.limit);
        },
      },
      adminUsers: {
        findByIds: async (ids: readonly string[]) =>
          (ids.includes(ADMIN) ? [{ id: ADMIN, firstName: 'Ada', lastName: 'Admin', email: 'ada@example.test' }] : []) as never,
      },
    },
    {
      objectType: 'thing',
      objectId: RECORD,
      query: { limit: 50 },
      valueChanges: async (ids) => {
        asked.ids.push([...ids]);
        return new Map();
      },
      serve: async (states) => states,
      ...over,
    },
  );
  return { page, asked };
}

describe('readCallerSource', () => {
  it.each(['crm.opportunity.create', 'organization.merge.start', 'projects.project.merge.finalize', 'projects.project.merge_reassign'])(
    'leaves the `source` of %s to the record: it is a field of its own there',
    (action) => {
      const stateAfter = { source: 'manual' };
      expect(readCallerSource({ action, stateAfter })).toEqual({ callerSource: null, after: stateAfter });
      expect(readCallerSource({ action, stateAfter, callerSource: 'erp' })).toEqual({ callerSource: 'erp', after: stateAfter });
    },
  );
});

describe('readRecordHistory', () => {
  it('names the administrator, a removed one, a customer without a name, and the system', async () => {
    const { page } = read([
      entry(1, { actorAdminUserId: ADMIN }),
      entry(2, { actorAdminUserId: GONE }),
      entry(3, { actorCustomerAccountId: GONE }),
      entry(4),
    ]);
    expect((await page).data.map((row) => row.actor)).toEqual([
      { kind: 'admin', id: ADMIN, name: 'Ada Admin' },
      { kind: 'admin', id: GONE, name: null },
      { kind: 'customer', id: null, name: null },
      { kind: 'system', id: null, name: null },
    ]);
  });

  it('serves the code the caller named itself with, from its own field or from an entry recorded before 0.116.0', async () => {
    const { page } = read([
      entry(1, { callerSource: 'erp.sync', stateAfter: { status: 'active' } }),
      entry(2, { stateBefore: { status: 'new' }, stateAfter: { status: 'active', source: 'erp.sync' } }),
      entry(3, { stateAfter: null }),
      // Not a code: a value the record holds.
      entry(4, { stateAfter: { source: 'Trade fair' } }),
    ]);
    const { data } = await page;
    expect(data.map((row) => row.callerSource)).toEqual(['erp.sync', 'erp.sync', null, null]);
    // Read from the state, the code is no field of the record and is not shown twice.
    expect(data[1]).toMatchObject({ before: { status: 'new' }, after: { status: 'active' } });
    expect(data[1]?.after).not.toHaveProperty('source');
    expect(data[3]?.after).toEqual({ source: 'Trade fair' });
  });

  it('pages by a cursor it issued, and refuses one it did not', async () => {
    const entries = Array.from({ length: 5 }, (_, i) => entry(i));
    const first = await read(entries, { query: { limit: 2 } }).page;
    expect(first.data.map((row) => row.id)).toEqual(['entry-0', 'entry-1']);
    expect(first.pagination).toMatchObject({ hasMore: true, limit: 2 });
    const second = await read(entries, { query: { limit: 2, cursor: first.pagination.cursor! } }).page;
    expect(second.data.map((row) => row.id)).toEqual(['entry-2', 'entry-3']);
    for (const cursor of ['nonsense', Buffer.from('null').toString('base64url'), Buffer.from('{"o":-1}').toString('base64url')]) {
      await expect(read(entries, { query: { limit: 2, cursor } }).page).rejects.toMatchObject({ statusCode: 400 });
    }
  });

  it('says when earlier entries exist beyond its reach, and asks for no more than the port answers', async () => {
    const all = Array.from({ length: RECORD_HISTORY_REACH + 1 }, (_, i) => entry(i));
    const cursor = Buffer.from(JSON.stringify({ o: RECORD_HISTORY_REACH - 1 })).toString('base64url');
    const cut = read(all, { query: { limit: 50, cursor } });
    expect(await cut.page).toMatchObject({ truncated: true, pagination: { hasMore: false, cursor: null } });
    expect((await cut.page).data).toHaveLength(1);
    expect(cut.asked.limits).toEqual([RECORD_HISTORY_REACH + 1]);
    expect(await read(all.slice(0, RECORD_HISTORY_REACH), { query: { limit: 50, cursor } }).page).toMatchObject({ truncated: false });
  });

  it('reads the rows its entries point at, once each, and serves what the owner lets through', async () => {
    const change: RecordValueChange = { before: { name: 'Old' }, after: { name: 'New' } };
    const { page, asked } = read(
      [
        entry(1, { stateAfter: { valueChangeId: ROW, changedFields: ['legalName', 'name'], secret: 1 } }),
        entry(2, { stateAfter: { valueChangeId: 'not-an-id', changedFields: ['name'] } }),
      ],
      {
        valueChanges: async (ids) => {
          asked.ids.push([...ids]);
          return new Map([[ROW, change]]);
        },
        serve: async (states) =>
          states.map(({ before, after }) => {
            const { secret: _secret, ...rest } = after as Record<string, unknown>;
            return { before, after: rest };
          }),
      },
    );
    expect((await page).data.map(({ before, after }) => ({ before, after }))).toEqual([
      { before: { name: 'Old' }, after: { changedFields: ['legalName'], name: 'New' } },
      { before: null, after: { changedFields: ['name'] } },
    ]);
    expect(asked.ids).toEqual([[ROW]]);
  });

  it('lets the owner answer for an entry’s own states before the store’s values stand in it', async () => {
    const { page } = read([entry(1, { stateBefore: { name: 'Held' }, stateAfter: { valueChangeId: ROW, changedFields: ['name'], other: 'Held' } }), entry(2, { stateAfter: { name: 'Held' } })], {
      recorded: ({ before }) => ({ before: before === null ? null : {}, after: { changedFields: ['name'] } }),
      valueChanges: async () => new Map([[ROW, { before: { name: 'Old' }, after: { name: 'New' } }]]),
    });
    expect((await page).data.map(({ before, after }) => ({ before, after }))).toEqual([
      { before: { name: 'Old' }, after: { name: 'New' } },
      { before: null, after: { changedFields: ['name'] } },
    ]);
  });

  it('leaves out what the owner does not show, before paging, and reads the whole reach for it', async () => {
    const { page, asked } = read(
      Array.from({ length: 6 }, (_, index) => entry(index)),
      { query: { limit: 2 }, shows: ({ id }) => Number(id.slice(-1)) % 2 === 0 },
    );
    const first = await page;
    expect(first.data.map(({ id }) => id)).toEqual(['entry-0', 'entry-2']);
    expect(first.pagination.hasMore).toBe(true);
    expect(asked.limits).toEqual([RECORD_HISTORY_REACH + 1]);
  });

  it('calls the administrators what the owner calls them', async () => {
    const { page } = read([entry(1, { actorAdminUserId: ADMIN })], {
      nameAdmins: async (admins) => (admin) => `${admins.length}: ${admin.email}`,
    });
    expect((await page).data[0]?.actor).toEqual({ kind: 'admin', id: ADMIN, name: '1: ada@example.test' });
  });

  it('asks the owner nothing for an empty page', async () => {
    const { page, asked } = read([], {
      serve: async () => {
        throw new Error('not asked');
      },
    });
    expect(await page).toMatchObject({ data: [], truncated: false });
    expect(asked.ids).toEqual([]);
  });
});

describe('withStoredValues', () => {
  it('leaves the names it has no value for, and drops the emptied lists', () => {
    expect(
      withStoredValues(
        { before: null, after: { changedFields: ['name'], changedCustomFields: ['guide', 'tier'], valueChangeId: ROW } },
        { before: { name: 'A', customFieldValues: { tier: 1 } }, after: { name: 'B', customFieldValues: { tier: 2 } } },
      ),
    ).toEqual({
      before: { name: 'A', customFieldValues: { tier: 1 } },
      after: { changedCustomFields: ['guide'], name: 'B', customFieldValues: { tier: 2 } },
    });
  });

  it('leaves no name beside a row that says it holds them all, under whatever key', () => {
    expect(
      withStoredValues(
        { before: null, after: { changedFields: ['value'], valueChangeId: ROW } },
        { before: null, after: { valueAmount: '2.00', valueCurrency: 'PLN' }, holdsEveryName: true },
      ),
    ).toEqual({ before: null, after: { valueAmount: '2.00', valueCurrency: 'PLN' } });
  });

  it('keeps no state after for what went, whose stored side is empty', () => {
    expect(
      withStoredValues(
        { before: { position: 4, changedFields: ['name'], valueChangeId: ROW }, after: null },
        { before: { name: 'Snagging' }, after: {} },
      ),
    ).toEqual({ before: { position: 4, name: 'Snagging' }, after: null });
  });

  it('keeps every name and drops the pointer when the row is gone', () => {
    expect(withStoredValues({ before: null, after: { changedFields: ['name'], valueChangeId: ROW } }, null)).toEqual({
      before: null,
      after: { changedFields: ['name'] },
    });
  });
});

describe('withoutCustomFields', () => {
  it('drops the values and the names, and nothing else', () => {
    expect(withoutCustomFields({ name: 'A', customFieldValues: { a: 1 }, changedCustomFields: ['a'] })).toEqual({ name: 'A' });
    expect(withoutCustomFields(null)).toBeNull();
  });
});
