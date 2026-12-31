/**
 * The audit-state rule for staff announcements (`specs/conventions/audit-state.md`,
 * `specs/212-staff-announcements/data-model.md` §6; tasks.md T031). The title
 * and the body are free text written by an author, and role and people names
 * are personal, so an announcement's audit entries carry names and structure
 * only: the status, the audience's kinds and size, the lengths, the version,
 * which fields changed. The announcement row holds the current values.
 *
 * Each Command runs through the **real** `CommandBus` with a recording audit
 * port; the EntityManager and the foreign ports are in-memory stand-ins.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AdminRoleRecord, AdminUserRecord } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { StaffAnnouncementAudienceEntry } from '../entities/staff-announcement-audience-entry.entity.js';
import { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { STAFF_ANNOUNCEMENTS_AUDIT_KEYS } from '../services/audit-state.js';
import { makeCreateAnnouncementCommand } from './create.command.js';
import { makeDeleteAnnouncementCommand } from './delete.command.js';
import {
  makeEraseRecipientCommand,
  STAFF_ANNOUNCEMENT_ERASE_FOR_ADMIN_USER_ACTION,
} from './erase-recipient.command.js';
import { makePublishAnnouncementCommand } from './publish.command.js';
import { makeUpdateAnnouncementCommand } from './update.command.js';
import { makeWithdrawAnnouncementCommand } from './withdraw.command.js';

/** The grant `registerModule` receives for the declared erasure: the Command requires it. */
const ERASURE_GRANTS = sealedErasureGrants([
  { action: STAFF_ANNOUNCEMENT_ERASE_FOR_ADMIN_USER_ACTION, moduleId: 'staff_announcements' },
]);
const ERASURE_GRANT = ERASURE_GRANTS.grantOf(STAFF_ANNOUNCEMENT_ERASE_FOR_ADMIN_USER_ACTION);

const AUTHOR = randomUUID();
const RECIPIENT = randomUUID();
const ROLE_ID = randomUUID();
const TITLE = 'S212-TITLE-SENTINEL';
const BODY = 'S212-BODY-SENTINEL';
const NEW_TITLE = 'S212-NEW-TITLE';
const NEW_BODY = 'S212-NEW-BODY';
const ROLE_NAME = 'S212-ROLE-NAME';
const PERSON = 'S212-PERSON';
const SENTINELS = [TITLE, BODY, NEW_TITLE, NEW_BODY, ROLE_NAME, PERSON];

function account(id: string): AdminUserRecord {
  return {
    id,
    email: `${PERSON}@example.test`,
    firstName: PERSON,
    lastName: PERSON,
    adminRoleId: ROLE_ID,
    status: 'active',
    twoFactorEnabled: false,
    lastLoginAt: null,
    preferredLanguage: null,
    avatarAssetId: null,
    bio: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  };
}

function harness() {
  const announcements = new Map<string, StaffAnnouncement>();
  let audience: StaffAnnouncementAudienceEntry[] = [];
  const em = {
    create: <T extends object>(cls: new () => T, data: Partial<T>) => Object.assign(new cls(), data),
    persist(entity: object) {
      if (entity instanceof StaffAnnouncement) announcements.set(entity.id, entity);
      if (entity instanceof StaffAnnouncementAudienceEntry) audience.push(entity);
      return em;
    },
    remove(entity: object) {
      audience = audience.filter((row) => row !== entity);
      return em;
    },
    findOne: async (_cls: unknown, where: { id: string }) => announcements.get(where.id) ?? null,
    // The raw statements of withdraw and erase: one recipient row of a sentinel person.
    execute: async (sql: string) =>
      sql.trimStart().startsWith('select') ? [{ admin_user_id: RECIPIENT }] : [{ id: randomUUID() }],
    find: async () => [...audience],
    flush: async () => undefined,
    fork: () => em,
    transactional: async <T>(fn: (tx: unknown) => Promise<T>) => fn(em),
  };
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const bus = new CommandBus({ em } as never, audit as never, new EventBus(), {
    erasureGrants: ERASURE_GRANTS.registry,
  });
  const role: AdminRoleRecord = {
    id: ROLE_ID,
    code: 'night_shift',
    name: ROLE_NAME,
    permissions: [],
    requiresTwoFactor: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as AdminRoleRecord;
  const bell: unknown[] = [];
  const ports = {
    adminRoles: { list: async () => [role] },
    adminUsers: {
      listByRoleId: async () => [account(randomUUID()), account(randomUUID())],
      listAll: async () => [],
      findByIds: async (ids: string[]) => ids.map(account),
    },
    bell: {
      recordWithin: (_em: unknown, input: unknown) => bell.push(input),
      removeBySubjectWithin: async () => 1,
      rewordBySubjectWithin: async () => 0,
    },
  } as unknown as StaffAnnouncementsPorts;
  const asAuthor = <T>(fn: () => Promise<T>) => withSystemScopeActingFor(AUTHOR, 'staff announcement sentinel test', fn);
  return { bus, ports, entries, bell, asAuthor };
}

function expectClassifiedKeys(entries: readonly RecordAuditInput[]): void {
  const keys = entries.flatMap((entry) => [
    ...Object.keys(entry.stateBefore ?? {}),
    ...Object.keys(entry.stateAfter ?? {}),
  ]);
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) expect(STAFF_ANNOUNCEMENTS_AUDIT_KEYS.has(key), key).toBe(true);
}

describe('staff announcement audit state carries names, never values', () => {
  it('create, update and publish record no title, body, role name or person', async () => {
    const h = harness();
    const id = randomUUID();
    await h.asAuthor(() =>
      h.bus.run(
        makeCreateAnnouncementCommand({
          id,
          title: TITLE,
          body: BODY,
          audience: [{ kind: 'role', refId: ROLE_ID }],
          requiresAcknowledgement: true,
        }),
      ),
    );
    await h.asAuthor(() =>
      h.bus.run(makeUpdateAnnouncementCommand({ id, expectedVersion: 1, title: NEW_TITLE, body: NEW_BODY })),
    );
    await h.asAuthor(() => h.bus.run(makePublishAnnouncementCommand({ id, expectedVersion: 2 }, h.ports)));

    expect(h.entries.map((e) => e.action)).toEqual([
      'staff_announcement.create',
      'staff_announcement.update',
      'staff_announcement.publish',
    ]);
    expectNoAuditValues(h.entries, SENTINELS);
    expectClassifiedKeys(h.entries);
    expect(h.bell).toHaveLength(2);
  });

  it('update names the changed fields: title and body', async () => {
    const h = harness();
    const id = randomUUID();
    await h.asAuthor(() =>
      h.bus.run(
        makeCreateAnnouncementCommand({ id, title: TITLE, body: BODY, audience: [], requiresAcknowledgement: false }),
      ),
    );
    await h.asAuthor(() =>
      h.bus.run(makeUpdateAnnouncementCommand({ id, expectedVersion: 1, title: NEW_TITLE, body: NEW_BODY })),
    );
    const update = h.entries.find((e) => e.action === 'staff_announcement.update');
    expect(update?.stateAfter).toMatchObject({
      changedFields: ['title', 'body'],
      titleLength: NEW_TITLE.length,
      bodyLength: NEW_BODY.length,
      version: 2,
    });
    expect(update?.stateBefore).toMatchObject({ titleLength: TITLE.length, version: 1 });
  });

  it('publish records the outcome: recipients counted, role ids, never their names', async () => {
    const h = harness();
    const id = randomUUID();
    await h.asAuthor(() =>
      h.bus.run(
        makeCreateAnnouncementCommand({
          id,
          title: TITLE,
          body: BODY,
          audience: [{ kind: 'role', refId: ROLE_ID }],
          requiresAcknowledgement: false,
        }),
      ),
    );
    await h.asAuthor(() => h.bus.run(makePublishAnnouncementCommand({ id, expectedVersion: 1 }, h.ports)));
    const publish = h.entries.find((e) => e.action === 'staff_announcement.publish');
    expect(publish?.stateBefore).toEqual({ status: 'draft', version: 1 });
    expect(publish?.stateAfter).toMatchObject({
      status: 'published',
      recipientCount: 2,
      requiresAcknowledgement: false,
      audienceKinds: ['role'],
      roleIds: [ROLE_ID],
      version: 2,
    });
  });

  it('withdraw and delete record the status and the version, never a value', async () => {
    const h = harness();
    const published = randomUUID();
    const draft = randomUUID();
    for (const id of [published, draft]) {
      await h.asAuthor(() =>
        h.bus.run(
          makeCreateAnnouncementCommand({
            id,
            title: TITLE,
            body: BODY,
            audience: [{ kind: 'role', refId: ROLE_ID }],
            requiresAcknowledgement: false,
          }),
        ),
      );
    }
    await h.asAuthor(() => h.bus.run(makePublishAnnouncementCommand({ id: published, expectedVersion: 1 }, h.ports)));
    await h.asAuthor(() => h.bus.run(makeWithdrawAnnouncementCommand(published, h.ports)));
    await h.asAuthor(() => h.bus.run(makeDeleteAnnouncementCommand({ id: draft, expectedVersion: 1 })));

    const withdraw = h.entries.find((e) => e.action === 'staff_announcement.withdraw');
    expect(withdraw?.stateBefore).toEqual({ status: 'published' });
    expect(withdraw?.stateAfter).toMatchObject({ status: 'withdrawn', version: 3 });
    expect(typeof withdraw?.stateAfter?.['withdrawnAt']).toBe('string');
    const remove = h.entries.find((e) => e.action === 'staff_announcement.delete');
    expect(remove?.stateBefore).toEqual({ status: 'draft', version: 1 });
    expect(remove?.stateAfter ?? null).toBeNull();
    expectNoAuditValues(h.entries, SENTINELS);
    expectClassifiedKeys(h.entries);
  });

  it('the erasure records counts only, under the person, with the grant', async () => {
    const h = harness();
    await withSystemScopeActingFor(AUTHOR, 'staff announcement erasure sentinel test', () =>
      h.bus.run(makeEraseRecipientCommand({ adminUserId: RECIPIENT, erasure: ERASURE_GRANT }, h.ports)),
    );
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'staff_announcement.recipient.erase_for_admin_user',
      objectType: 'admin_user',
      objectId: RECIPIENT,
      stateBefore: null,
      stateAfter: { erasedRecipientRows: 1, removedBellEntries: 1 },
    });
    expectNoAuditValues(h.entries, SENTINELS);
    expectClassifiedKeys(h.entries);
  });

  it('the erasure without its grant is refused before it writes', async () => {
    const h = harness();
    const { erasure: _grant, ...unbound } = makeEraseRecipientCommand(
      { adminUserId: RECIPIENT, erasure: ERASURE_GRANT },
      h.ports,
    );
    await expect(
      withSystemScopeActingFor(AUTHOR, 'staff announcement erasure sentinel test', () =>
        h.bus.run(unbound as ReturnType<typeof makeEraseRecipientCommand>),
      ),
    ).rejects.toMatchObject({ code: 'COMMAND_ERASURE_UNBOUND' });
    expect(h.entries).toHaveLength(0);
  });
});
