import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  MyStaffAnnouncementOpenResponse,
  MyStaffAnnouncementsListQuery,
  MyStaffAnnouncementsListResponse,
  StaffAnnouncementAcknowledgeResponse,
} from '@endora-commerce/contracts';
import { resolveCommandActor, type CommandBus } from '@endora-commerce/platform/commands';
import { makeAcknowledgeAnnouncementCommand } from '../commands/acknowledge.command.js';
import { makeOpenAnnouncementCommand } from '../commands/open.command.js';
import { actingAdminOf, assertAnnouncementId } from '../commands/shared.js';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { displayNameOf } from './announcement-service.js';
import { asDate, decodeListCursor, encodeListCursor } from './cursor.js';

export interface InboxServiceDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  ports: StaffAnnouncementsPorts;
}

interface MyRow {
  id: string;
  title: string;
  published_at: Date | string;
  requires_acknowledgement: boolean;
  first_read_at: Date | string | null;
  acknowledged_at: Date | string | null;
}

/**
 * The caller's live recipient rows of published announcements: not erased
 * (an erased row names nobody, FR-015b), not withdrawn (FR-017), never a draft
 * (a draft has no recipients).
 */
const MINE_FROM = `from "staff_announcement_recipients" r
  join "staff_announcements" a on a."id" = r."announcement_id"
 where r."admin_user_id" = ? and r."erased_at" is null and a."status" = 'published'`;

/**
 * The recipient side (`contracts/admin-api.md` §3): every call answers only for
 * the caller's own recipient row (FR-005, FR-006). The lookup is made inside
 * each Command, without a status filter, and the Command decides by the
 * announcement's status (tasks.md T038): a withdrawn one is 404 on `open` and
 * 409 `STAFF_ANNOUNCEMENT_WITHDRAWN` on `acknowledge`; no row is 404 for both.
 */
export class InboxService {
  constructor(private readonly deps: InboxServiceDeps) {}

  /**
   * My announcements (US5, FR-011): newest publication first, keyset-paged on
   * `published_at|id` over the `(admin_user_id, created_at)` index — a
   * recipient row is created at its announcement's publication. `unreadCount`
   * covers every listed announcement, whatever the filter.
   */
  async listMine(query: MyStaffAnnouncementsListQuery): Promise<MyStaffAnnouncementsListResponse> {
    const adminUserId = actingAdminOf(resolveCommandActor());
    const connection = this.deps.emFactory().getConnection();

    const where: string[] = [];
    const params: unknown[] = [adminUserId];
    if (query.state === 'unread') where.push(`r."first_read_at" is null`);
    if (query.state === 'unacknowledged') {
      where.push(`a."requires_acknowledgement" and r."acknowledged_at" is null`);
    }
    if (query.cursor !== undefined) {
      const after = decodeListCursor(query.cursor);
      where.push(`(a."published_at", a."id") < (?, ?)`);
      params.push(after.at, after.id);
    }
    params.push(query.limit + 1);
    const rows = await connection.execute<MyRow[]>(
      `select a."id", a."title", a."published_at", a."requires_acknowledgement",
              r."first_read_at", r."acknowledged_at"
         ${MINE_FROM}${where.map((clause) => ` and ${clause}`).join('')}
        order by a."published_at" desc, a."id" desc
        limit ?`,
      params,
    );
    const [counted] = await connection.execute<Array<{ unread: string | number }>>(
      `select count(*) as "unread" ${MINE_FROM} and r."first_read_at" is null`,
      [adminUserId],
    );

    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        id: row.id,
        title: row.title,
        publishedAt: asDate(row.published_at).toISOString(),
        requiresAcknowledgement: row.requires_acknowledgement,
        firstReadAt: row.first_read_at === null ? null : asDate(row.first_read_at).toISOString(),
        acknowledgedAt: row.acknowledged_at === null ? null : asDate(row.acknowledged_at).toISOString(),
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeListCursor({ at: asDate(last.published_at), id: last.id })
          : null,
      unreadCount: Number(counted?.unread),
    };
  }

  async open(announcementId: string): Promise<MyStaffAnnouncementOpenResponse> {
    assertAnnouncementId(announcementId);
    const opened = await this.deps.commandBus.run(makeOpenAnnouncementCommand(announcementId, this.deps.ports));
    const { announcement } = opened;
    const [author] = await this.deps.ports.adminUsers.findByIds([announcement.authorAdminUserId]);
    return {
      id: announcement.id,
      title: announcement.title,
      body: announcement.body,
      publishedAt: (announcement.publishedAt as Date).toISOString(),
      requiresAcknowledgement: announcement.requiresAcknowledgement,
      author: { id: announcement.authorAdminUserId, name: author ? displayNameOf(author) : null },
      firstReadAt: opened.firstReadAt.toISOString(),
      acknowledgedAt: opened.acknowledgedAt?.toISOString() ?? null,
    };
  }

  async acknowledge(announcementId: string): Promise<StaffAnnouncementAcknowledgeResponse> {
    assertAnnouncementId(announcementId);
    const acknowledged = await this.deps.commandBus.run(
      makeAcknowledgeAnnouncementCommand(announcementId, this.deps.ports),
    );
    return {
      firstReadAt: acknowledged.firstReadAt.toISOString(),
      acknowledgedAt: acknowledged.acknowledgedAt.toISOString(),
    };
  }
}
