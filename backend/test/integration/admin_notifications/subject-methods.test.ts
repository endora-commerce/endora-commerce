import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminNotificationRecordPort,
  RecordAdminNotificationInput,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { TEST_RESTRICTED_ADMIN_ID } from '../../helpers/seed-admins.js';
import { AdminNotification } from '../../helpers/package-entities.js';

/**
 * The two co-transactional subject methods of the record port
 * (`specs/212-staff-announcements/contracts/bell-port.md` §3, research R-6):
 * `removeBySubjectWithin` deletes the entries about a subject — every
 * recipient's, one person's, or one person's about one subject — with their
 * read cursors; `markReadBySubjectWithin` marks one person's entries about one
 * subject read. Both run on the caller's EntityManager and commit or roll back
 * with the caller's transaction.
 */
describe('admin_notifications — removeBySubjectWithin / markReadBySubjectWithin', () => {
  let h: BackendServerHandle;
  const SUBJECT_TYPE = 'test_subject_methods';
  const KIND = 'test.subject_methods';

  const port = (): AdminNotificationRecordPort<EntityManager> =>
    h.container.resolve<AdminNotificationRecordPort<EntityManager>>('adminNotificationRecordPort');

  const input = (
    overrides: Partial<RecordAdminNotificationInput> = {},
  ): RecordAdminNotificationInput => ({
    audience: 'admin_user',
    targetAdminUserId: TEST_ADMIN_ID,
    kind: KIND,
    subjectType: SUBJECT_TYPE,
    title: 'An entry',
    ...overrides,
  });

  const rows = () =>
    h.em().find(AdminNotification, { kind: KIND }, { filters: false, orderBy: { createdAt: 'asc' } });

  /** `execute` spreads a JavaScript array into a list, so a set binds as one literal. */
  const uuidArray = (ids: string[]) => `{${ids.join(',')}}`;

  const readCursors = async (ids: string[]): Promise<number> => {
    if (ids.length === 0) return 0;
    const result = await h
      .em()
      .getConnection()
      .execute<Array<{ count: number }>>(
        `select count(*)::int as "count" from "admin_notification_reads" where "notification_id" = any(?::uuid[])`,
        [uuidArray(ids)],
      );
    expect(result).toHaveLength(1);
    return result[0]!.count;
  };

  const clean = async () => {
    const ids = (await rows()).map((r) => r.id);
    if (ids.length > 0) {
      await h
        .em()
        .getConnection()
        .execute(`delete from "admin_notification_reads" where "notification_id" = any(?::uuid[])`, [
          uuidArray(ids),
        ]);
    }
    await h.em().nativeDelete(AdminNotification, { kind: KIND }, { filters: false });
  };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  beforeEach(async () => {
    await clean();
  });

  afterAll(async () => {
    await clean();
    await teardownBackendServer(h);
  });

  it('refuses a removal naming neither a subject id nor a target', async () => {
    await port().record(input({ subjectId: randomUUID() }));
    await expect(
      h.em().transactional((em) => port().removeBySubjectWithin(em, { subjectType: SUBJECT_TYPE })),
    ).rejects.toThrow(/subjectId|targetAdminUserId/);
    expect(await rows()).toHaveLength(1);
  });

  it('removes every recipient’s entries about one subject, with their read cursors', async () => {
    const subject = randomUUID();
    const other = randomUUID();
    const a = await port().record(input({ subjectId: subject }));
    const b = await port().record(input({ subjectId: subject, targetAdminUserId: TEST_RESTRICTED_ADMIN_ID }));
    const c = await port().record(input({ subjectId: other }));
    const broadcast = await port().record(
      input({ audience: 'all_admins', targetAdminUserId: null, subjectId: subject }),
    );
    await h
      .em()
      .getConnection()
      .execute(
        `insert into "admin_notification_reads" ("notification_id", "admin_user_id", "read_at") values (?, ?, now())`,
        [broadcast.id, TEST_ADMIN_ID],
      );

    const removed = await h
      .em()
      .transactional((em) => port().removeBySubjectWithin(em, { subjectType: SUBJECT_TYPE, subjectId: subject }));

    expect(removed).toBe(3);
    expect((await rows()).map((r) => r.id)).toEqual([c.id]);
    expect(await readCursors([a.id, b.id, broadcast.id])).toBe(0);
  });

  it('removes one person’s entries across subjects of the type', async () => {
    const mine1 = await port().record(input({ subjectId: randomUUID() }));
    const mine2 = await port().record(input({ subjectId: randomUUID() }));
    const theirs = await port().record(
      input({ subjectId: randomUUID(), targetAdminUserId: TEST_RESTRICTED_ADMIN_ID }),
    );
    const otherType = await port().record(input({ subjectType: 'test_other_type', subjectId: randomUUID() }));

    const removed = await h.em().transactional((em) =>
      port().removeBySubjectWithin(em, { subjectType: SUBJECT_TYPE, targetAdminUserId: TEST_ADMIN_ID }),
    );

    expect(removed).toBe(2);
    const left = (await rows()).map((r) => r.id);
    expect(left).toEqual(expect.arrayContaining([theirs.id, otherType.id]));
    expect(left).not.toContain(mine1.id);
    expect(left).not.toContain(mine2.id);
  });

  it('removes one person’s entry about one subject when both are named', async () => {
    const subject = randomUUID();
    const mine = await port().record(input({ subjectId: subject }));
    const theirs = await port().record(input({ subjectId: subject, targetAdminUserId: TEST_RESTRICTED_ADMIN_ID }));

    const removed = await h.em().transactional((em) =>
      port().removeBySubjectWithin(em, {
        subjectType: SUBJECT_TYPE,
        subjectId: subject,
        targetAdminUserId: TEST_ADMIN_ID,
      }),
    );

    expect(removed).toBe(1);
    expect((await rows()).map((r) => r.id)).toEqual([theirs.id]);
    expect(mine.id).not.toBe(theirs.id);
  });

  it('rolls back with the caller’s transaction', async () => {
    const subject = randomUUID();
    await port().record(input({ subjectId: subject }));
    await expect(
      h.em().transactional(async (em) => {
        expect(await port().removeBySubjectWithin(em, { subjectType: SUBJECT_TYPE, subjectId: subject })).toBe(1);
        throw new Error('caller failed');
      }),
    ).rejects.toThrow('caller failed');
    expect(await rows()).toHaveLength(1);
  });

  it('marks only the named person’s entries about the subject read', async () => {
    const subject = randomUUID();
    const mine = await port().record(input({ subjectId: subject }));
    const theirs = await port().record(input({ subjectId: subject, targetAdminUserId: TEST_RESTRICTED_ADMIN_ID }));
    const mineOther = await port().record(input({ subjectId: randomUUID() }));

    const marked = await h.em().transactional((em) =>
      port().markReadBySubjectWithin(em, {
        subjectType: SUBJECT_TYPE,
        subjectId: subject,
        targetAdminUserId: TEST_ADMIN_ID,
      }),
    );
    expect(marked).toBe(1);

    const byId = new Map((await rows()).map((r) => [r.id, r]));
    expect(byId.get(mine.id)?.readAt).toBeInstanceOf(Date);
    expect(byId.get(theirs.id)?.readAt ?? null).toBeNull();
    expect(byId.get(mineOther.id)?.readAt ?? null).toBeNull();

    // Idempotent: an entry already read is not counted again.
    const again = await h.em().transactional((em) =>
      port().markReadBySubjectWithin(em, {
        subjectType: SUBJECT_TYPE,
        subjectId: subject,
        targetAdminUserId: TEST_ADMIN_ID,
      }),
    );
    expect(again).toBe(0);
  });

  it('marking read rolls back with the caller’s transaction', async () => {
    const subject = randomUUID();
    const mine = await port().record(input({ subjectId: subject }));
    await expect(
      h.em().transactional(async (em) => {
        await port().markReadBySubjectWithin(em, {
          subjectType: SUBJECT_TYPE,
          subjectId: subject,
          targetAdminUserId: TEST_ADMIN_ID,
        });
        throw new Error('caller failed');
      }),
    ).rejects.toThrow('caller failed');
    const row = (await rows()).find((r) => r.id === mine.id);
    expect(row?.readAt ?? null).toBeNull();
  });
});
