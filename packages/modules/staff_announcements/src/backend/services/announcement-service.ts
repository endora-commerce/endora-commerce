import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  STAFF_ANNOUNCEMENTS_SETTING_CODES,
  staffAnnouncementFormDefaultsSchema,
  type AdminUserRecord,
  type StaffAnnouncementAudienceOptions,
  type StaffAnnouncementCreateBody,
  type StaffAnnouncementDetail,
  type StaffAnnouncementFormDefaults,
  type StaffAnnouncementListQuery,
  type StaffAnnouncementListResponse,
  type StaffAnnouncementPerson,
  type StaffAnnouncementPublishBody,
  type StaffAnnouncementUpdateBody,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { makeCreateAnnouncementCommand } from '../commands/create.command.js';
import { makeDeleteAnnouncementCommand } from '../commands/delete.command.js';
import { makePublishAnnouncementCommand } from '../commands/publish.command.js';
import { announcementNotFound, assertAnnouncementId, loadAudience, toAudienceEntry } from '../commands/shared.js';
import { makeUpdateAnnouncementCommand } from '../commands/update.command.js';
import { makeWithdrawAnnouncementCommand } from '../commands/withdraw.command.js';
import { isActiveAccount } from '../domain/audience.js';
import { StaffAnnouncementAudienceEntry } from '../entities/staff-announcement-audience-entry.entity.js';
import { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { decodeListCursor, encodeListCursor } from './cursor.js';

interface ProgressRow {
  announcement_id: string;
  recipients: string | number;
  read: string | number;
  acknowledged: string | number;
}

export interface AnnouncementServiceDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  ports: StaffAnnouncementsPorts;
}

/** An administrator's display name: first and last name, else the e-mail. */
export function displayNameOf(account: Pick<AdminUserRecord, 'firstName' | 'lastName' | 'email'>): string {
  const name = `${account.firstName ?? ''} ${account.lastName ?? ''}`.trim();
  return name === '' ? account.email : name;
}

/** The setting is a boolean; this is its schema, borrowed from the contracts' response shape. */
const ACKNOWLEDGEMENT_DEFAULT_SCHEMA = staffAnnouncementFormDefaultsSchema.shape.requiresAcknowledgement;

/**
 * The management side of staff announcements (`contracts/admin-api.md` §1):
 * every write is a Command on the bus (Principle XIII); reads answer live
 * names through one `adminUserReadPort.findByIds` per response. Reading an
 * announcement here never records a read (FR-006).
 */
export class AnnouncementService {
  constructor(private readonly deps: AnnouncementServiceDeps) {}

  /** `staff_announcements.acknowledgement_required_default`, read live (FR-012, US4). */
  async formDefaults(): Promise<StaffAnnouncementFormDefaults> {
    const requiresAcknowledgement = await this.deps.ports.settings.get(
      STAFF_ANNOUNCEMENTS_SETTING_CODES.ACKNOWLEDGEMENT_REQUIRED_DEFAULT,
      null,
      ACKNOWLEDGEMENT_DEFAULT_SCHEMA,
    );
    return { requiresAcknowledgement };
  }

  /** Everyone and every role with how many active accounts each reaches now. */
  async audienceOptions(): Promise<StaffAnnouncementAudienceOptions> {
    const [roles, accounts] = await Promise.all([
      this.deps.ports.adminRoles.list(),
      this.deps.ports.adminUsers.listAll({ activeOnly: true }),
    ]);
    const active = accounts.filter(isActiveAccount);
    const perRole = new Map<string, number>();
    for (const account of active) {
      if (account.adminRoleId) perRole.set(account.adminRoleId, (perRole.get(account.adminRoleId) ?? 0) + 1);
    }
    return {
      everyone: { activeMemberCount: active.length },
      roles: roles
        .map((role) => ({ id: role.id, name: role.name, activeMemberCount: perRole.get(role.id) ?? 0 }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async create(body: StaffAnnouncementCreateBody): Promise<StaffAnnouncementDetail> {
    const requiresAcknowledgement =
      body.requiresAcknowledgement ?? (await this.formDefaults()).requiresAcknowledgement;
    const created = await this.deps.commandBus.run(
      makeCreateAnnouncementCommand({
        id: randomUUID(),
        title: body.title ?? '',
        body: body.body ?? '',
        audience: body.audience ?? [],
        requiresAcknowledgement,
      }),
    );
    return this.get(created.id);
  }

  async update(id: string, body: StaffAnnouncementUpdateBody): Promise<StaffAnnouncementDetail> {
    assertAnnouncementId(id);
    await this.deps.commandBus.run(makeUpdateAnnouncementCommand({ id, ...body }));
    return this.get(id);
  }

  async publish(id: string, body: StaffAnnouncementPublishBody): Promise<StaffAnnouncementDetail> {
    assertAnnouncementId(id);
    await this.deps.commandBus.run(
      makePublishAnnouncementCommand({ id, expectedVersion: body.expectedVersion }, this.deps.ports),
    );
    return this.get(id);
  }

  async delete(id: string, expectedVersion: number): Promise<void> {
    assertAnnouncementId(id);
    await this.deps.commandBus.run(makeDeleteAnnouncementCommand({ id, expectedVersion }));
  }

  async withdraw(id: string): Promise<StaffAnnouncementDetail> {
    assertAnnouncementId(id);
    await this.deps.commandBus.run(makeWithdrawAnnouncementCommand(id, this.deps.ports));
    return this.get(id);
  }

  /**
   * The management list (US6 AS-3): newest first, keyset-paged on
   * `created_at|id`, with each published or withdrawn announcement's progress
   * from one grouped count over the page's recipient rows — erased rows count
   * as recipients, never as read or acknowledged. Three reads and one
   * `findByIds` per page, whatever its size.
   */
  async list(query: StaffAnnouncementListQuery): Promise<StaffAnnouncementListResponse> {
    const em = this.deps.emFactory();
    const where: Record<string, unknown> = {};
    if (query.status !== undefined) where['status'] = query.status;
    if (query.cursor !== undefined) {
      const after = decodeListCursor(query.cursor);
      where['$or'] = [
        { createdAt: { $lt: after.at } },
        { createdAt: after.at, id: { $lt: after.id } },
      ];
    }
    const rows = await em.find(StaffAnnouncement, where, {
      orderBy: { createdAt: 'desc', id: 'desc' },
      limit: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const ids = page.map((announcement) => announcement.id);
    if (ids.length === 0) return { items: [], nextCursor: null };

    const [audienceRows, progressRows] = await Promise.all([
      em.find(
        StaffAnnouncementAudienceEntry,
        { announcementId: { $in: ids } },
        { orderBy: { announcementId: 'asc', position: 'asc' } },
      ),
      em.getConnection().execute<ProgressRow[]>(
        `select "announcement_id",
                count(*) as "recipients",
                count("first_read_at") as "read",
                count("acknowledged_at") as "acknowledged"
           from "staff_announcement_recipients"
          where "announcement_id" = any(?::uuid[])
          group by "announcement_id"`,
        [`{${ids.join(',')}}`],
      ),
    ]);
    const audiences = new Map<string, StaffAnnouncementAudienceEntry[]>();
    for (const row of audienceRows) {
      const list = audiences.get(row.announcementId) ?? [];
      list.push(row);
      audiences.set(row.announcementId, list);
    }
    const progress = new Map(progressRows.map((row) => [row.announcement_id, row]));
    const person = await this.people(page.map((announcement) => announcement.authorAdminUserId));

    const last = page[page.length - 1] as StaffAnnouncement;
    return {
      items: page.map((announcement) => {
        const counted = progress.get(announcement.id);
        return {
          id: announcement.id,
          title: announcement.title,
          status: announcement.status,
          author: person(announcement.authorAdminUserId) as StaffAnnouncementPerson,
          requiresAcknowledgement: announcement.requiresAcknowledgement,
          audience: (audiences.get(announcement.id) ?? []).map(toAudienceEntry),
          publishedAt: announcement.publishedAt?.toISOString() ?? null,
          withdrawnAt: announcement.withdrawnAt?.toISOString() ?? null,
          createdAt: announcement.createdAt.toISOString(),
          updatedAt: announcement.updatedAt.toISOString(),
          progress:
            announcement.status === 'draft'
              ? null
              : {
                  // No row at all: published to nobody (the editor warned).
                  recipients: Number(counted?.recipients ?? 0),
                  read: Number(counted?.read ?? 0),
                  acknowledged: announcement.requiresAcknowledgement ? Number(counted?.acknowledged ?? 0) : null,
                },
        };
      }),
      nextCursor:
        rows.length > query.limit ? encodeListCursor({ at: last.createdAt, id: last.id }) : null,
    };
  }

  async get(id: string): Promise<StaffAnnouncementDetail> {
    assertAnnouncementId(id);
    const em = this.deps.emFactory();
    const announcement = await em.findOne(StaffAnnouncement, { id });
    if (!announcement) throw announcementNotFound();
    const audience = (await loadAudience(em, id)).map(toAudienceEntry);
    const person = await this.people([
      announcement.authorAdminUserId,
      announcement.publishedByAdminUserId ?? null,
      announcement.withdrawnByAdminUserId ?? null,
    ]);
    return {
      id: announcement.id,
      title: announcement.title,
      body: announcement.body,
      status: announcement.status,
      requiresAcknowledgement: announcement.requiresAcknowledgement,
      version: announcement.version,
      author: person(announcement.authorAdminUserId) as StaffAnnouncementPerson,
      audience,
      recipientCount: announcement.recipientCount ?? null,
      publishedAt: announcement.publishedAt?.toISOString() ?? null,
      publishedBy: person(announcement.publishedByAdminUserId ?? null),
      withdrawnAt: announcement.withdrawnAt?.toISOString() ?? null,
      withdrawnBy: person(announcement.withdrawnByAdminUserId ?? null),
      createdAt: announcement.createdAt.toISOString(),
      updatedAt: announcement.updatedAt.toISOString(),
    };
  }

  /** Live names for `ids` in one read; a person who no longer resolves keeps the id with a `null` name. */
  private async people(
    ids: ReadonlyArray<string | null>,
  ): Promise<(id: string | null) => StaffAnnouncementPerson | null> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    const accounts = wanted.length > 0 ? await this.deps.ports.adminUsers.findByIds(wanted) : [];
    const names = new Map(accounts.map((account) => [account.id, displayNameOf(account)]));
    return (id) => (id === null ? null : { id, name: names.get(id) ?? null });
  }
}
