import type { EntityManager } from '@mikro-orm/postgresql';
import {
  AdminNotification,
  type AdminNotificationAudience,
  type StoredNotificationMessage,
} from '../entities/admin-notification.entity.js';
import { AdminNotificationRead } from '../entities/admin-notification-read.entity.js';
import {
  ADMIN_PERMISSION_WILDCARD,
  isUuidShape,
  type MarkAdminNotificationsReadBySubjectInput,
  type RemoveAdminNotificationsBySubjectInput,
  type RewordAdminNotificationsBySubjectInput,
} from '@endora-commerce/contracts';

export interface RecordNotificationInput {
  audience: AdminNotificationAudience;
  targetAdminUserId?: string | null;
  kind: string;
  subjectType?: string | null;
  subjectId?: string | null;
  title: string;
  body?: string | null;
  linkPath?: string | null;
  /** `title`, translatable — see `AdminNotificationMessage` in the contracts. */
  titleMessage?: NotificationMessageInput | null;
  /** `body`, translatable. Refused without a `body`. */
  bodyMessage?: NotificationMessageInput | null;
  /**
   * The writing module's id (`specs/212-staff-announcements/` R-7): the entry is
   * shown, counted and bulk-marked only while that module is present.
   */
  sourceModuleId?: string | null;
  /** With `all_admins`: the permission a reader must hold — see the contracts (issue #2909). */
  requiredPermission?: string | null;
}

export interface NotificationMessageInput {
  scope: string;
  key: string;
  params?: Record<string, string | number>;
}

/**
 * What the reader's role holds now, which decides the `all_admins` entries they
 * see (issues #518, #2909).
 *
 * The bell is a signed-in-admin surface: an administrator always reads and
 * acknowledges their own `admin_user` rows. An `all_admins` entry needs the
 * permission it names, or `admin:read` when it names none. The route reads the
 * codes per request and passes them here. Required, not defaulted: a caller
 * that forgot to ask must not be answered with entries it may not see.
 */
export interface PermissionAccess {
  heldPermissions: readonly string[];
}

/** The permission an `all_admins` entry that names none needs (issue #518). */
export const BROADCAST_READ_PERMISSION = 'admin:read';

function hasPermission(heldPermissions: readonly string[], code: string): boolean {
  return heldPermissions.includes(ADMIN_PERMISSION_WILDCARD) || heldPermissions.includes(code);
}

/** Whether the reader sees the `all_admins` entries that name no permission. */
function seesBroadcasts({ heldPermissions }: PermissionAccess): boolean {
  return hasPermission(heldPermissions, BROADCAST_READ_PERMISSION);
}

/**
 * Which modules are effectively present for this request
 * (`specs/212-staff-announcements/` R-7, Principle XVII). An entry whose
 * `sourceModuleId` is not among them is hidden: not listed, not counted, not
 * acknowledgeable, and left alone by mark-all-read, so it comes back unread
 * when its module does. Required, like {@link PermissionAccess}: a caller that
 * forgot to ask must not be answered with hidden rows.
 */
export interface FeedAccess extends PermissionAccess {
  presentModuleIds: readonly string[];
}

/**
 * The SQL fragment {@link FeedAccess} adds to every statement over the feed,
 * bound to {@link textArrayLiteral}: `em.execute` spreads a JavaScript
 * array into a list of values, so the set travels as one array literal.
 */
const SOURCE_MODULE_PRESENT = `(n."source_module_id" is null or n."source_module_id" = any(?::text[]))`;

/**
 * The `all_admins` entries the reader may see, bound to
 * {@link sharedVisibleParams}. One rule for the list, the count and
 * mark-all-read.
 */
const SHARED_VISIBLE = `(n."audience" = 'all_admins'
  and case when n."required_permission" is null then ?::boolean
           else ?::boolean or n."required_permission" = any(?::text[]) end)`;

function sharedVisibleParams(access: PermissionAccess): [boolean, boolean, string] {
  const { heldPermissions } = access;
  return [seesBroadcasts(access), heldPermissions.includes(ADMIN_PERMISSION_WILDCARD), textArrayLiteral(heldPermissions)];
}

/** A Postgres text-array literal, every element quoted and escaped. */
function textArrayLiteral(values: readonly string[]): string {
  return `{${values.map((id) => `"${id.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`).join(',')}}`;
}

export interface ListNotificationsInput extends FeedAccess {
  adminUserId: string;
  unread?: boolean;
  limit?: number;
  /** Opaque cursor (currently the `created_at` ISO + id of the last row of the previous page). */
  cursor?: string | null;
}

export interface ListedNotification {
  id: string;
  audience: AdminNotificationAudience;
  kind: string;
  subjectType: string | null;
  subjectId: string | null;
  title: string;
  body: string | null;
  linkPath: string | null;
  titleMessage: StoredNotificationMessage | null;
  bodyMessage: StoredNotificationMessage | null;
  createdAt: Date;
  isRead: boolean;
}

export interface ListNotificationsResult {
  items: ListedNotification[];
  nextCursor: string | null;
  unreadCount: number;
}

/**
 * AdminNotificationService — owns the read + write paths for the admin
 * bell feed.
 *
 * `record()` is invoked by domain modules (e.g. organizations registration
 * notifier) to push entries. `listForAdmin()` is the bell's feed query and
 * carries the per-admin `isRead` resolution for `audience='all_admins'`
 * rows. Read marking is split between updating `read_at` (for
 * `audience='admin_user'`) and inserting into `admin_notification_reads`
 * (for `audience='all_admins'`).
 *
 * Bounded growth: `pruneStale()` archives entries older than
 * `maxUnreadPerAudience` per `audience`. Default cap = 50. The pruner is
 * intended to run on a schedule or on each new write; the first iteration
 * runs it inline on every `record()` call which keeps the table small
 * without a separate job. Entries of a module that is not present are left out
 * of that count and are not archived (212 review): nobody can see them, so they
 * must not use up the cap, and they come back as they were when the module does.
 * The entries of each `requiredPermission` have a cap of their own, so that many
 * of them do not push out what every administrator reads (issue #2909).
 */
export class AdminNotificationService {
  private readonly maxUnreadPerAudience: number;
  private readonly presentModuleIds: () => readonly string[];

  constructor(
    private readonly emFactory: () => EntityManager,
    options: {
      maxUnreadPerAudience?: number;
      /**
       * The modules effectively present now, as the feed's {@link FeedAccess}
       * has them; the cap ranks only the entries they show. Required, like
       * {@link FeedAccess}.
       */
      presentModuleIds: () => readonly string[];
    },
  ) {
    this.maxUnreadPerAudience = options.maxUnreadPerAudience ?? 50;
    this.presentModuleIds = options.presentModuleIds;
  }

  async record(input: RecordNotificationInput): Promise<AdminNotification> {
    // command-coverage-ignore: admin notification bookkeeping — system-generated
    // alert record / read-state, not an audited domain-state mutation.
    const em = this.emFactory();
    const entry = this.#create(em, input);
    await em.persist(entry).flush();
    await this.pruneStale(entry);
    return entry;
  }

  /**
   * {@link record} on the **caller's** EntityManager: created and persisted
   * into its unit of work, with no fork and no flush, so the entry commits or
   * rolls back with the caller's transaction (`specs/165-task-management/`
   * SC-004 — a reminder's delivery row and its bell entry are one write). The
   * recipient's older entries are pruned by their next {@link record}.
   */
  recordWithin(em: EntityManager, input: RecordNotificationInput): AdminNotification {
    // command-coverage-ignore: admin notification bookkeeping, persisted into the
    // caller's unit of work — the caller's Command is what commits it.
    const entry = this.#create(em, input);
    em.persist(entry);
    return entry;
  }

  /** One entry, checked and created on `em` — not persisted. */
  #create(em: EntityManager, input: RecordNotificationInput): AdminNotification {
    // command-coverage-ignore: admin notification bookkeeping — the entry both
    // writers above persist; not an audited domain-state mutation.
    if (input.audience === 'admin_user' && !input.targetAdminUserId) {
      throw new Error(
        'AdminNotificationService.record: targetAdminUserId is required when audience="admin_user".',
      );
    }
    if (input.audience === 'all_admins' && input.targetAdminUserId) {
      throw new Error(
        'AdminNotificationService.record: targetAdminUserId must be null when audience="all_admins".',
      );
    }
    // Before anything is written: a message that could not be drawn is the
    // writer's defect, and it is refused here rather than found by a reader.
    const titleMessage = normalizeMessage('titleMessage', input.titleMessage);
    const bodyMessage = normalizeMessage('bodyMessage', input.bodyMessage);
    const sourceModuleId = normalizeSourceModuleId(input.sourceModuleId);
    const requiredPermission = normalizeRequiredPermission(input.requiredPermission);
    if (requiredPermission !== null && (input.audience !== 'all_admins' || sourceModuleId === null)) {
      throw new Error(
        'AdminNotificationService.record: requiredPermission needs audience="all_admins" and a sourceModuleId.',
      );
    }
    if (bodyMessage && !input.body) {
      throw new Error(
        'AdminNotificationService.record: bodyMessage requires a body — the finished sentence shown when the message cannot be resolved.',
      );
    }
    return em.create(AdminNotification, {
      audience: input.audience,
      targetAdminUserId: input.targetAdminUserId ?? null,
      kind: input.kind,
      subjectType: input.subjectType ?? null,
      subjectId: input.subjectId ?? null,
      title: input.title,
      body: input.body ?? null,
      linkPath: input.linkPath ?? null,
      titleMessage,
      bodyMessage,
      sourceModuleId,
      requiredPermission,
    });
  }

  async listForAdmin(input: ListNotificationsInput): Promise<ListNotificationsResult> {
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
    const em = this.emFactory();

    const cursor = input.cursor ? this.parseCursor(input.cursor) : null;
    const whereParts: string[] = [];
    // `em.execute` fills positional `?` placeholders in textual order. The
    // SELECT's isRead `?` is textually first, so its binding is prepended when
    // the final params array is assembled below.
    const whereParams: (string | number | boolean | null)[] = [];

    const { heldPermissions, presentModuleIds } = input;

    // Visible to this admin: their personal rows, and the shared ones their
    // role lets them read.
    whereParts.push(
      `(${SHARED_VISIBLE} or (n."audience" = 'admin_user' and n."target_admin_user_id" = ?))`,
    );
    whereParams.push(...sharedVisibleParams(input), input.adminUserId);

    whereParts.push(`n."archived_at" is null`);
    whereParts.push(SOURCE_MODULE_PRESENT);
    whereParams.push(textArrayLiteral(presentModuleIds));

    if (input.unread === true) {
      whereParts.push(
        `(
          (n."audience" = 'admin_user' and n."read_at" is null)
          or (n."audience" = 'all_admins'
              and not exists (
                select 1 from "admin_notification_reads" r
                where r."notification_id" = n."id" and r."admin_user_id" = ?
              ))
        )`,
      );
      whereParams.push(input.adminUserId);
    }

    if (cursor) {
      whereParts.push(`(n."created_at", n."id") < (?, ?)`);
      whereParams.push(cursor.createdAt.toISOString());
      whereParams.push(cursor.id);
    }

    const sql = `
      select
        n."id",
        n."audience",
        n."target_admin_user_id" as "targetAdminUserId",
        n."kind",
        n."subject_type" as "subjectType",
        n."subject_id" as "subjectId",
        n."title",
        n."body",
        n."link_path" as "linkPath",
        n."title_message" as "titleMessage",
        n."body_message" as "bodyMessage",
        n."created_at" as "createdAt",
        n."read_at" as "readAt",
        case
          when n."audience" = 'admin_user' then n."read_at" is not null
          else exists (
            select 1 from "admin_notification_reads" r
            where r."notification_id" = n."id" and r."admin_user_id" = ?
          )
        end as "isRead"
      from "admin_notifications" n
      where ${whereParts.join(' and ')}
      order by n."created_at" desc, n."id" desc
      limit ?;
    `;

    // The isRead CASE placeholder appears in the SELECT (textually before the
    // WHERE), so its binding (adminUserId) comes first, and the limit last.
    const params = [input.adminUserId, ...whereParams, limit + 1];
    const rows = await em.execute<RawNotificationRow[]>(sql, params);

    const hasMore = rows.length > limit;
    const visibleRows = hasMore ? rows.slice(0, limit) : rows;

    const items: ListedNotification[] = visibleRows.map((row) => ({
      id: row.id,
      audience: row.audience as AdminNotificationAudience,
      kind: row.kind,
      subjectType: row.subjectType ?? null,
      subjectId: row.subjectId ?? null,
      title: row.title,
      body: row.body ?? null,
      linkPath: row.linkPath ?? null,
      titleMessage: row.titleMessage ?? null,
      bodyMessage: row.bodyMessage ?? null,
      createdAt: new Date(row.createdAt),
      isRead: row.isRead,
    }));

    const nextCursor = hasMore
      ? this.serializeCursor({ createdAt: new Date(visibleRows[visibleRows.length - 1]!.createdAt), id: visibleRows[visibleRows.length - 1]!.id })
      : null;

    const unreadCount = await this.countUnreadForAdmin(input.adminUserId, {
      heldPermissions,
      presentModuleIds,
    });

    return { items, nextCursor, unreadCount };
  }

  async markRead(
    notificationId: string,
    adminUserId: string,
    access: FeedAccess,
  ): Promise<void> {
    // command-coverage-ignore: admin notification bookkeeping — system-generated
    // alert record / read-state, not an audited domain-state mutation.
    const em = this.emFactory();
    if (!isUuidShape(notificationId)) {
      throw new NotificationNotFoundError(notificationId);
    }
    const entry = await em.findOne(AdminNotification, { id: notificationId });
    if (!entry) {
      throw new NotificationNotFoundError(notificationId);
    }
    if (!this.isVisibleToAdmin(entry, adminUserId, access)) {
      throw new NotificationNotFoundError(notificationId);
    }
    // An entry of an absent module answers exactly like an invisible one.
    if (entry.sourceModuleId && !access.presentModuleIds.includes(entry.sourceModuleId)) {
      throw new NotificationNotFoundError(notificationId);
    }
    if (entry.audience === 'admin_user') {
      if (entry.readAt) return;
      entry.readAt = new Date();
      await em.persist(entry).flush();
      return;
    }
    // Broadcast — record the per-admin read cursor (idempotent).
    const existing = await em.findOne(AdminNotificationRead, {
      notificationId,
      adminUserId,
    });
    if (existing) return;
    const cursor = em.create(AdminNotificationRead, {
      notificationId,
      adminUserId,
    });
    await em.persist(cursor).flush();
  }

  async markAllRead(adminUserId: string, access: FeedAccess): Promise<number> {
    const em = this.emFactory();
    let count = 0;

    // Personal rows.
    const personalUpdate = await em.execute<Array<{ id: string }>>(
      `
      update "admin_notifications" n
      set "read_at" = now()
      where n."audience" = 'admin_user'
        and n."target_admin_user_id" = ?
        and n."read_at" is null
        and n."archived_at" is null
        and ${SOURCE_MODULE_PRESENT}
      returning n."id";
    `,
      [adminUserId, textArrayLiteral(access.presentModuleIds)],
    );
    count += personalUpdate.length;

    // Shared entries — insert per-admin read cursors for every visible unread one.
    const broadcastInsert = await em.execute<Array<{ notification_id: string }>>(
      `
      insert into "admin_notification_reads" ("notification_id", "admin_user_id", "read_at")
      select n."id", ?, now()
        from "admin_notifications" n
        where ${SHARED_VISIBLE}
          and n."archived_at" is null
          and ${SOURCE_MODULE_PRESENT}
          and not exists (
            select 1 from "admin_notification_reads" r
            where r."notification_id" = n."id" and r."admin_user_id" = ?
          )
      on conflict do nothing
      returning "notification_id";
    `,
      [adminUserId, ...sharedVisibleParams(access), textArrayLiteral(access.presentModuleIds), adminUserId],
    );
    count += broadcastInsert.length;

    return count;
  }

  async countUnreadForAdmin(adminUserId: string, access: FeedAccess): Promise<number> {
    const em = this.emFactory();
    const present = textArrayLiteral(access.presentModuleIds);
    const sql = `
      select count(*)::int as "count"
        from "admin_notifications" n
       where n."archived_at" is null
         and ${SOURCE_MODULE_PRESENT}
         and (
           (n."audience" = 'admin_user'
             and n."target_admin_user_id" = ?
             and n."read_at" is null)
           or (${SHARED_VISIBLE}
             and not exists (
               select 1 from "admin_notification_reads" r
               where r."notification_id" = n."id" and r."admin_user_id" = ?
             ))
         );
    `;
    const result = await em.execute<Array<{ count: number }>>(sql, [
      present,
      adminUserId,
      ...sharedVisibleParams(access),
      adminUserId,
    ]);
    return result[0]?.count ?? 0;
  }

  /**
   * Delete the entries about a subject — every recipient's (`subjectId`), one
   * person's (`targetAdminUserId`), or one person's about one subject (both) —
   * on the **caller's** EntityManager and transaction
   * (`specs/212-staff-announcements/contracts/bell-port.md` §3). The per-admin
   * read cursors go with them (`admin_notification_reads` cascades). Hidden or
   * archived entries are removed too: this is the subject's end, not a view.
   *
   * Only the caller's own entries (`source_module_id` = `sourceModuleId`,
   * required), and only personal (`admin_user`) ones unless `includeBroadcasts`
   * — another module's entry about the same subject, or a broadcast, is not the
   * caller's to delete (212 review F2).
   */
  async removeBySubjectWithin(
    em: EntityManager,
    input: RemoveAdminNotificationsBySubjectInput,
  ): Promise<number> {
    // Admin notification bookkeeping on the caller's unit of work — the
    // caller's Command is what commits it.
    if (!input.subjectId && !input.targetAdminUserId) {
      throw new Error(
        'AdminNotificationService.removeBySubjectWithin: name a subjectId, a targetAdminUserId, or both — a subject type alone would remove every entry of it.',
      );
    }
    const where = [`"subject_type" = ?`, `"source_module_id" = ?`];
    const sourceModuleId = requireSourceModuleId('removeBySubjectWithin', input.sourceModuleId);
    const params: string[] = [input.subjectType, sourceModuleId];
    if (input.includeBroadcasts !== true) where.push(`"audience" = 'admin_user'`);
    if (input.subjectId) {
      where.push(`"subject_id" = ?`);
      params.push(input.subjectId);
    }
    if (input.targetAdminUserId) {
      where.push(`"target_admin_user_id" = ?`);
      params.push(input.targetAdminUserId);
    }
    const removed = await em.execute<Array<{ id: string }>>(
      `delete from "admin_notifications" where ${where.join(' and ')} returning "id";`,
      params,
    );
    return removed.length;
  }

  /**
   * Put another sentence in place of what the entries of one kind say about a subject (issue
   * #3914), on the **caller's** EntityManager and transaction. Archived ones too: archiving keeps
   * the row and its text. An entry that names no writing module is taken as well, because older
   * entries and some writers do not name one; `kind` says whose it is.
   */
  async rewordBySubjectWithin(em: EntityManager, input: RewordAdminNotificationsBySubjectInput): Promise<number> {
    // command-coverage-ignore: admin notification bookkeeping on the caller's
    // unit of work — the caller's Command is what commits it.
    const titleMessage = JSON.stringify(normalizeMessage('titleMessage', input.titleMessage));
    const sourceModuleId = requireSourceModuleId('rewordBySubjectWithin', input.sourceModuleId);
    const reworded = await em.execute<Array<{ id: string }>>(
      `
      update "admin_notifications"
         set "title" = ?, "title_message" = ?::jsonb, "body" = null, "body_message" = null
       where "subject_type" = ?
         and "subject_id" = ?
         and "kind" = ?
         and ("source_module_id" = ? or "source_module_id" is null)
         and ("title" <> ? or "title_message" is distinct from ?::jsonb or "body" is not null)
      returning "id";
    `,
      [input.title, titleMessage, input.subjectType, input.subjectId, input.kind, sourceModuleId, input.title, titleMessage],
    );
    return reworded.length;
  }

  /**
   * Mark one person's entries about one subject read, on the **caller's**
   * EntityManager and transaction (`bell-port.md` §3). Only entries still
   * unread change, so a repeat answers 0. Only the caller's own entries
   * (`source_module_id` = `sourceModuleId`, required, 212 review F2).
   */
  async markReadBySubjectWithin(
    em: EntityManager,
    input: MarkAdminNotificationsReadBySubjectInput,
  ): Promise<number> {
    // command-coverage-ignore: admin notification read-state on the caller's
    // unit of work — the caller's Command is what commits it.
    const marked = await em.execute<Array<{ id: string }>>(
      `
      update "admin_notifications"
         set "read_at" = now()
       where "subject_type" = ?
         and "subject_id" = ?
         and "source_module_id" = ?
         and "audience" = 'admin_user'
         and "target_admin_user_id" = ?
         and "read_at" is null
      returning "id";
    `,
      [
        input.subjectType,
        input.subjectId,
        requireSourceModuleId('markReadBySubjectWithin', input.sourceModuleId),
        input.targetAdminUserId,
      ],
    );
    return marked.length;
  }

  /**
   * Soft-archive entries beyond `maxUnreadPerAudience` for the given audience.
   * Keeps the most-recent N alive; older ones get `archived_at = now()`. Only
   * entries a reader could see now are ranked; see the class comment.
   */
  private async pruneStale({
    audience,
    targetAdminUserId,
    requiredPermission,
  }: AdminNotification): Promise<void> {
    const em = this.emFactory();
    const present = `and ${SOURCE_MODULE_PRESENT}`;
    const presentParams = [textArrayLiteral(this.presentModuleIds())];
    if (audience === 'all_admins') {
      await em.execute(
        `
        with ranked as (
          select "id",
                 row_number() over (order by "created_at" desc, "id" desc) as "rn"
            from "admin_notifications" n
           where "audience" = 'all_admins'
             and "required_permission" is not distinct from ?::text
             and "archived_at" is null
             ${present}
        )
        update "admin_notifications" n
           set "archived_at" = now()
          from ranked
         where n."id" = ranked."id"
           and ranked."rn" > ?;
      `,
        [requiredPermission ?? null, ...presentParams, this.maxUnreadPerAudience],
      );
    } else if (targetAdminUserId) {
      await em.execute(
        `
        with ranked as (
          select "id",
                 row_number() over (order by "created_at" desc, "id" desc) as "rn"
            from "admin_notifications" n
           where "audience" = 'admin_user'
             and "target_admin_user_id" = ?
             and "archived_at" is null
             ${present}
        )
        update "admin_notifications" n
           set "archived_at" = now()
          from ranked
         where n."id" = ranked."id"
           and ranked."rn" > ?;
      `,
        [targetAdminUserId, ...presentParams, this.maxUnreadPerAudience],
      );
    }
  }

  private isVisibleToAdmin(
    entry: AdminNotification,
    adminUserId: string,
    access: PermissionAccess,
  ): boolean {
    if (entry.audience === 'all_admins') {
      const required = entry.requiredPermission ?? null;
      return required === null ? seesBroadcasts(access) : hasPermission(access.heldPermissions, required);
    }
    return entry.targetAdminUserId === adminUserId;
  }

  private serializeCursor(input: { createdAt: Date; id: string }): string {
    return Buffer.from(`${input.createdAt.toISOString()}|${input.id}`).toString('base64url');
  }

  private parseCursor(raw: string): { createdAt: Date; id: string } | null {
    try {
      const decoded = Buffer.from(raw, 'base64url').toString('utf-8');
      const [iso, id] = decoded.split('|');
      if (!iso || !id) return null;
      return { createdAt: new Date(iso), id };
    } catch {
      return null;
    }
  }
}

/**
 * A writer's module id, or a refusal (`specs/212-staff-announcements/` R-7) —
 * the shape and length of a message scope, since both are module ids.
 */
/** A subject method's required `sourceModuleId`, or a refusal (212 review F2). */
function requireSourceModuleId(method: string, value: string | null | undefined): string {
  if (typeof value !== 'string' || value.length > MESSAGE_SCOPE_MAX_LENGTH || !MESSAGE_SCOPE_RE.test(value)) {
    throw new Error(`AdminNotificationService.${method}: sourceModuleId is required and must be a module id.`);
  }
  return value;
}

function normalizeSourceModuleId(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > MESSAGE_SCOPE_MAX_LENGTH || !MESSAGE_SCOPE_RE.test(value)) {
    throw new Error('AdminNotificationService.record: sourceModuleId must be a module id.');
  }
  return value;
}

/**
 * An entry's required permission, or a refusal. The wildcard is no code to
 * require: a role holds it, an entry does not ask for it.
 */
function normalizeRequiredPermission(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > 128 || !/^[a-z0-9_][a-z0-9_:.-]*$/.test(value)) {
    throw new Error('AdminNotificationService.record: requiredPermission must be a permission code.');
  }
  return value;
}

/** A bundle namespace: a module id (`crm`, `_i18n`, `product_feeds`) or `core`. */
const MESSAGE_SCOPE_RE = /^[a-z_][a-z0-9_]*$/;
const MESSAGE_SCOPE_MAX_LENGTH = 64;
/** The length a translation key is held to wherever a manifest declares one. */
const MESSAGE_KEY_MAX_LENGTH = 255;

/**
 * The stored form of a message, or a refusal.
 *
 * The port is an in-process call and its TypeScript signature already says all
 * of this; it is checked again because the value is persisted and then drawn
 * in every administrator's browser, and a caller reaching the port through a
 * cast, or from a package compiled against another version, is not stopped by
 * a type. Params are strings and finite numbers only — they are interpolated
 * as text, and an object or an array has no text.
 */
function normalizeMessage(
  field: 'titleMessage' | 'bodyMessage',
  message: NotificationMessageInput | null | undefined,
): StoredNotificationMessage | null {
  if (message === null || message === undefined) return null;
  const refuse = (reason: string): never => {
    throw new Error(`AdminNotificationService.record: ${field} ${reason}.`);
  };
  if (typeof message !== 'object' || Array.isArray(message)) {
    return refuse('must be an object of scope, key and params');
  }
  const { scope, key, params } = message;
  if (
    typeof scope !== 'string' ||
    scope.length > MESSAGE_SCOPE_MAX_LENGTH ||
    !MESSAGE_SCOPE_RE.test(scope)
  ) {
    return refuse('scope must be a bundle namespace — a module id, or "core"');
  }
  if (typeof key !== 'string' || key.length === 0 || key.length > MESSAGE_KEY_MAX_LENGTH) {
    return refuse(`key must be a non-empty string of at most ${MESSAGE_KEY_MAX_LENGTH} characters`);
  }
  const stored: Record<string, string | number> = {};
  if (params !== undefined && params !== null) {
    if (typeof params !== 'object' || Array.isArray(params)) {
      return refuse('params must be an object of strings and numbers');
    }
    for (const [name, value] of Object.entries(params)) {
      const plain =
        typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
      if (!plain) return refuse(`param "${name}" must be a string or a finite number`);
      stored[name] = value;
    }
  }
  return { scope, key, params: stored };
}

interface RawNotificationRow {
  id: string;
  audience: string;
  targetAdminUserId: string | null;
  kind: string;
  subjectType: string | null;
  subjectId: string | null;
  title: string;
  body: string | null;
  linkPath: string | null;
  titleMessage: StoredNotificationMessage | null;
  bodyMessage: StoredNotificationMessage | null;
  createdAt: string | Date;
  readAt: string | Date | null;
  isRead: boolean;
}

export class NotificationNotFoundError extends Error {
  constructor(public readonly notificationId: string) {
    super(`Admin notification ${notificationId} not found or not visible.`);
    this.name = 'NotificationNotFoundError';
  }
}
