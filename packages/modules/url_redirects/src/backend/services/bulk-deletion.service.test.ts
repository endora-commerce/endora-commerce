import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { UrlRedirectOperation } from '../entities/url-redirect-operation.entity.js';
import { BulkDeletionService, type BulkDeletionServiceDeps } from './bulk-deletion.service.js';
import type { AdminNameReader } from './admin-names.js';

/**
 * `specs/213-url-redirects/` T160 — the *Bulk deletions* list names the administrator who deleted
 * beside the id: one name read per page, after the rows are read, and `null` beside the id where the
 * reader names nobody (`admin_users` absent, or an id it does not know).
 */

const ADMINS = ['00000000-0000-4000-8000-0000000160b1', '00000000-0000-4000-8000-0000000160b2', '00000000-0000-4000-8000-0000000160b3'] as const;

function operation(n: number, requestedByAdminUserId: string | null): UrlRedirectOperation {
  return {
    id: `00000000-0000-4000-8000-00000016000${n}`,
    kind: 'bulk_delete',
    ruleCount: n,
    requestedByAdminUserId,
    undoStatus: 'none',
    undoneAt: null,
    lastConflicts: null,
    expiresAt: new Date('2027-06-18T10:00:00.000Z'),
    createdAt: new Date(`2026-12-1${n}T10:00:00.000Z`),
  } as unknown as UrlRedirectOperation;
}

function service(rows: UrlRedirectOperation[], adminNames: AdminNameReader): BulkDeletionService {
  const em = { find: vi.fn(async () => rows) } as unknown as EntityManager;
  const trap = (name: string) => () => {
    throw new Error(`${name} must not be used by list`);
  };
  return new BulkDeletionService({
    emFactory: () => em,
    commandBus: { run: trap('commandBus') },
    validator: {},
    graph: trap('graph'),
    channels: trap('channels'),
    adminNames,
  } as unknown as BulkDeletionServiceDeps);
}

describe('BulkDeletionService.list — administrator names (213 T160)', () => {
  it('list asks admin_users once for a page of five deletions by three administrators', async () => {
    const rows = [operation(1, ADMINS[0]), operation(2, ADMINS[1]), operation(3, ADMINS[0]), operation(4, ADMINS[2]), operation(5, null)];
    const adminNames = vi.fn<AdminNameReader>(async (ids) => new Map(ids.flatMap((id) => (id === ADMINS[2] ? [] : [[id, `Name ${id.slice(-2)}`] as const]))));
    const page = await service(rows, adminNames).list({ limit: 50 });

    expect(adminNames).toHaveBeenCalledTimes(1);
    expect(page.data.map((row) => [row.requestedByAdminUserId, row.requestedByName])).toEqual([
      [ADMINS[0], 'Name b1'],
      [ADMINS[1], 'Name b2'],
      [ADMINS[0], 'Name b1'],
      [ADMINS[2], null],
      [null, null],
    ]);
  });

  it('list answers requestedByName null beside the id when the reader answers nothing', async () => {
    const page = await service([operation(1, ADMINS[0])], async () => new Map()).list({ limit: 50 });
    expect(page.data[0]).toMatchObject({ requestedByAdminUserId: ADMINS[0], requestedByName: null });
    expect(Object.keys(page.data[0]!)).toContain('requestedByName');
  });
});
