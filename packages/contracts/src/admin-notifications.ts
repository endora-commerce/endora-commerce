/**
 * `admin_notifications` module contracts — the in-process port surface
 * (feature 075, Phase P).
 *
 * The cross-module demand is one method wherever it comes from: something
 * finished, and the administrator who asked for it should see a bell entry.
 * `organizations` records one when a new organisation registers; `catalog`,
 * `product_feeds` and `pim_ergonode` record one when a bulk operation, a feed
 * generation or an import run ends. So the port is that one method, not the
 * module's five — the other four are its own admin surface (listing, marking
 * read, archiving, counting) and stay unpublished.
 *
 * Plain TypeScript rather than Zod: this describes an in-process call.
 */

export type AdminNotificationAudience = 'admin_user' | 'all_admins';

/**
 * A translatable sentence: where its template is, and what fills it.
 *
 * One entry is read by many administrators, each in a language of their own,
 * and long after it was written — so the writer cannot translate it
 * (`specs/conventions/module-i18n.md`, the case where the reader is plural or
 * reads later). It ships the address of the template instead, and the Admin UI
 * resolves it in the reader's language when it draws the entry.
 *
 * `scope` and `key` are the two arguments of the admin translation lookup: the
 * bundle namespace — a module id, or `core` — and a key inside that bundle.
 * `params` fill the template's `{name}` placeholders and are strings and
 * numbers only: they are drawn as text, never as markup.
 *
 * A message never travels alone. The finished English sentence beside it —
 * `title`, `body` — is what is shown whenever the template cannot be resolved:
 * its module is switched off or not installed, the bundle has no such key, or
 * the consumer predates this field.
 */
export interface AdminNotificationMessage {
  scope: string;
  key: string;
  params?: Record<string, string | number>;
}

export interface RecordAdminNotificationInput {
  audience: AdminNotificationAudience;
  /** Required when `audience` is `admin_user`; rejected otherwise. */
  targetAdminUserId?: string | null;
  /**
   * With `audience: 'all_admins'`: only the administrators who hold this permission code see the
   * entry (issue #2909). It is asked when the bell is read, never when the entry is written: whoever
   * is given the permission later sees it, and whoever loses it does not any more. A role with every
   * permission (`*`) has it, and `admin:read`, which the other `all_admins` entries need, is not asked.
   *
   * Name the code that opens the screen in `linkPath`. Needs a `sourceModuleId`, so that a module that
   * is off notifies nobody; refused with `admin_user`, whose reader is named already.
   */
  requiredPermission?: string | null;
  kind: string;
  subjectType?: string | null;
  subjectId?: string | null;
  /** The finished English sentence — always, also beside a `titleMessage`. */
  title: string;
  body?: string | null;
  linkPath?: string | null;
  /** `title`, translatable. Optional: a caller that omits it is shown `title` as before. */
  titleMessage?: AdminNotificationMessage | null;
  /** `body`, translatable. Rejected without a `body` to fall back to. */
  bodyMessage?: AdminNotificationMessage | null;
  /**
   * The writing module's id (`specs/212-staff-announcements/` R-7). When set, the
   * entry is shown, counted and bulk-marked only while that module is
   * effectively present (Principle XVII); `null`/absent keeps today's behaviour.
   * A module id: `^[a-z_][a-z0-9_]*$`, at most 64 characters — anything else is
   * refused like a bad message scope.
   */
  sourceModuleId?: string | null;
}

/** What was recorded, for a caller that wants to correlate its own log. */
export interface AdminNotificationRecord {
  id: string;
  audience: AdminNotificationAudience;
  targetAdminUserId: string | null;
  kind: string;
  subjectType: string | null;
  subjectId: string | null;
  title: string;
  body: string | null;
  linkPath: string | null;
  createdAt: Date;
  /** The permission its readers need, `null` when it names none. Optional for the reason `titleMessage` is. */
  requiredPermission?: string | null;
  /**
   * Optional in the type so that an implementation written before the field
   * existed — a test double, another package's fake — still satisfies the
   * port. `admin_notifications` itself always answers it, `null` when the
   * entry carries no message.
   */
  titleMessage?: AdminNotificationMessage | null;
  bodyMessage?: AdminNotificationMessage | null;
  /**
   * The writing module's id, `null` when the entry names none. Optional in the
   * type for the reason `titleMessage` is; `admin_notifications` always answers it.
   */
  sourceModuleId?: string | null;
}

/** The input of {@link AdminNotificationRecordPort.removeBySubjectWithin}. */
export interface RemoveAdminNotificationsBySubjectInput {
  subjectType: string;
  subjectId?: string;
  targetAdminUserId?: string;
  /** The calling module's id: only the entries it wrote (`sourceModuleId`) are removed. */
  sourceModuleId: string;
  /** Remove the `all_admins` entries about the subject too, with or without a `requiredPermission`. Default: personal entries only. */
  includeBroadcasts?: boolean;
}

/** The input of {@link AdminNotificationRecordPort.markReadBySubjectWithin}. */
export interface MarkAdminNotificationsReadBySubjectInput {
  subjectType: string;
  subjectId: string;
  targetAdminUserId: string;
  /** The calling module's id: only the entries it wrote (`sourceModuleId`) are marked. */
  sourceModuleId: string;
}

/** The input of {@link AdminNotificationRecordPort.rewordBySubjectWithin}. */
export interface RewordAdminNotificationsBySubjectInput {
  subjectType: string;
  subjectId: string;
  /** Only the entries of this kind. */
  kind: string;
  /** The calling module's id. Entries that name no writing module are taken too, so `kind` has to be the caller's own. */
  sourceModuleId: string;
  /** The finished English sentence, and its translatable form. A `body` the entries had goes. */
  title: string;
  titleMessage: AdminNotificationMessage;
}

/**
 * Container name: `adminNotificationRecordPort`. Owner: `admin_notifications`.
 *
 * When `admin_notifications` is off the call fails closed, and every caller
 * decides absence in front of it rather than catching the refusal behind it
 * (D-60). `organizations` records *after* the organisation has been created
 * and committed, so a swallowed refusal there would be indistinguishable from
 * a call that never happened; the three run-completion callers compose the
 * presence question into their own return type — `'recorded' | 'not-present'`
 * — so an operator reading "not notified" can tell their own choice from a
 * defect.
 *
 * **Two ways to write.** `record` writes on an EntityManager of its own and
 * commits on its own, whatever the caller's transaction does. `recordWithin`
 * writes on the **caller's** EntityManager, with no fork and no flush (the
 * kernel's `AuditPort.recordWithin` shape): the entry commits or rolls back
 * with the caller's transaction, so a caller whose own row is the claim — a
 * reminder's delivery row under a unique key — tells the bell exactly once
 * (`specs/165-task-management/` SC-004). It refuses what `record` refuses,
 * before anything is persisted. The older entries of the recipient are pruned
 * by the next `record` for them, not here: pruning is a statement of its own.
 *
 * `EM` is the caller's MikroORM `EntityManager`; it is a type parameter
 * because this package holds no `@mikro-orm` import (the lifecycle events'
 * `EM` in `modules.ts` is the precedent). A consumer writes
 * `AdminNotificationRecordPort<EntityManager>`.
 */
export interface AdminNotificationRecordPort<EM = unknown> {
  record(input: RecordAdminNotificationInput): Promise<AdminNotificationRecord>;
  recordWithin(em: EM, input: RecordAdminNotificationInput): AdminNotificationRecord;

  /**
   * Delete the entries about a subject — every recipient's (`subjectId`), one
   * person's (`targetAdminUserId`), or one person's entry about one subject
   * (both) — with their per-admin read cursors, on the caller's `em` and
   * transaction. Refuses an input naming neither `subjectId` nor
   * `targetAdminUserId`. Answers how many entries went.
   *
   * Scoped to the caller's own entries: only rows whose `sourceModuleId` is
   * the one named (required — a subject type is not a namespace another
   * module cannot write into, 212 review F2), and only personal
   * (`admin_user`) entries unless `includeBroadcasts` is `true`.
   *
   * Bookkeeping of the bell, not an audited Command of its own: the caller's
   * Command is the write (`specs/212-staff-announcements/` R-6).
   */
  removeBySubjectWithin(em: EM, input: RemoveAdminNotificationsBySubjectInput): Promise<number>;

  /**
   * Mark one person's entries about one subject read (`read_at = now()` where
   * null), on the caller's `em` and transaction — only the entries written by
   * `sourceModuleId` (required). Answers how many changed.
   */
  markReadBySubjectWithin(em: EM, input: MarkAdminNotificationsReadBySubjectInput): Promise<number>;

  /**
   * Issue #3914 — put another sentence in place of what the entries of one kind say about a
   * subject, on the caller's `em` and transaction: a text that was removed elsewhere must not stay
   * readable here. Archived entries are taken too, because they are kept. Who the entries are for,
   * whether they were read, their date and their link stay. Answers how many changed; a repeat
   * answers 0. The replacement also checks that the account is anonymised.
   *
   * @deprecated since 0.119.0; use {@link AdminNotificationErasurePort} instead.
   */
  rewordBySubjectWithin(em: EM, input: RewordAdminNotificationsBySubjectInput): Promise<number>;
}

/**
 * Container name: `adminNotificationErasurePort`. Owner: `admin_notifications`.
 *
 * Issue #3915 — what a module's erasure pass asks of the bell: put a neutral sentence in place of
 * one that names something about an anonymised customer, in the entries the calling module wrote,
 * as `AdminNotificationRecordPort.rewordBySubjectWithin` does.
 *
 * Which module calls is the platform's to say (`erasureCaller()`), and so is that the account is to be
 * erased: it answers only within an erasure pass, and reaches no entry that another module wrote. It
 * sends nothing and deletes nothing; idempotent. On the caller's `em` and transaction.
 */
export interface AdminNotificationErasurePort<EM = unknown> {
  rewordForAccountWithin(em: EM, input: Omit<RewordAdminNotificationsBySubjectInput, 'sourceModuleId'>): Promise<number>;
}
