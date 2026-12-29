import {
  ADMIN_PERMISSION_WILDCARD,
  type AdminNotificationRecordPort,
  type AdminTenantScopePort,
  type AdminUserReadPort,
  type PermissionReadPort,
  type RecordAdminNotificationInput,
} from '@endora-commerce/contracts';

/**
 * The admin bell entry for a new case (`specs/180-off-platform-complaints/` FR-A03,
 * FR-A04, research R-3).
 *
 * **Who.** One `admin_user` entry per active administrator whose effective
 * permissions include `returns:read` — the wildcard role included, as `requireAdmin`
 * judges it — resolved through `admin_users`' and `admin_roles`' published reads, as
 * `quote_requests`' operator side does (179 R-5).
 *
 * **What.** The case's kind, its reference and the day it was filed, linking to the
 * case. **No customer and no organization**: an organization-scoped administrator
 * may hold `returns:read` without being able to open that organization's case, and
 * the bell must not disclose what the case read refuses. The shop e-mail, which goes
 * to addresses the operator chose, carries the detail. Title and body travel as
 * translatable messages in the `returns` scope beside the English sentence.
 *
 * **A guest's case** (`specs/181-guest-complaints/` FR-051, research R-10) has no
 * organization, so only an administrator whose reach is every organization can open it:
 * its entry goes to those `returns:read` holders alone, as `organizations`'
 * `adminTenantScopePort` answers `allowAll`. Any other answer — a narrower reach, an
 * unresolved one, a throw, no port — leaves the administrator out (fail closed).
 *
 * **Presence.** `admin_notifications` is deactivatable and declared
 * `degrades-without`: its presence is asked first, and an absent module is an
 * outcome (`not_present`), never a caught refusal (D-60).
 */

export const RETURNS_READ_PERMISSION = 'returns:read';
export const NEW_CASE_BELL_KIND = 'returns.case_submitted';
export const UNSENT_ACKNOWLEDGEMENT_BELL_KIND = 'returns.withdrawal_acknowledgement_unsent';
export const REFUND_ACCOUNT_NOT_CLEARED_BELL_KIND = 'returns.refund_account_not_cleared';

export interface BellCase {
  readonly id: string;
  readonly kind: 'return' | 'complaint';
  readonly reference: string;
  readonly submittedAt: Date;
  /** 181 — filed by a guest: no organization, so the audience narrows to unrestricted administrators. */
  readonly guest?: boolean;
}

export type BellOutcome = { status: 'recorded'; adminUserIds: string[] } | { status: 'not_present' };

/** Which administrators a recorded attempt already told — `bell:<adminUserId>` keys, added to as it goes. */
export interface BellAttempt {
  readonly done: Set<string>;
}

export interface AdminBell {
  announceNewCase(rc: BellCase, attempt: BellAttempt): Promise<BellOutcome>;
  /** Issue #905 — a withdrawal's acknowledgement was tried and could not be sent: somebody has to. */
  announceUnsentAcknowledgement(rc: Pick<BellCase, 'id' | 'reference'>): Promise<BellOutcome>;
  /** Issue #905 — the hourly pass could not clear a refund account number after its 30 days. */
  announceRefundAccountNotCleared(rc: Pick<BellCase, 'id' | 'reference'>): Promise<BellOutcome>;
}

export interface AdminBellDeps {
  /** `effectiveState.isPresent('admin_notifications')`, asked before anything else. */
  readonly isPresent: () => boolean;
  readonly adminUsers: Pick<AdminUserReadPort, 'listAll'>;
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
  readonly notifications: Pick<AdminNotificationRecordPort, 'record'>;
  /** `organizations`' reach of an administrator; asked for a guest's case only (181 R-10). */
  readonly tenantScope?: Pick<AdminTenantScopePort, 'resolveForAdmin'>;
}

export const bellKey = (adminUserId: string): string => `bell:${adminUserId}`;

/** The active administrators holding `returns:read`, in `listAll`'s order. */
export async function bellRecipients(deps: Pick<AdminBellDeps, 'adminUsers' | 'permissions'>): Promise<string[]> {
  const kept: string[] = [];
  for (const admin of await deps.adminUsers.listAll({ activeOnly: true })) {
    if (admin.status !== 'active' || admin.deletedAt !== null) continue;
    const held = await deps.permissions.listPermissions(admin.id);
    if (held.includes(ADMIN_PERMISSION_WILDCARD) || held.includes(RETURNS_READ_PERMISSION)) kept.push(admin.id);
  }
  return kept;
}

/** Whether an administrator reaches every organization; anything else — a throw included — is no. */
async function reachesEveryOrganization(
  tenantScope: AdminBellDeps['tenantScope'],
  adminUserId: string,
): Promise<boolean> {
  if (!tenantScope) return false;
  try {
    const scope = await tenantScope.resolveForAdmin(adminUserId);
    return scope.allowAll === true;
  } catch {
    return false;
  }
}

/** The entry for one administrator. */
export function newCaseBellEntry(rc: BellCase, adminUserId: string): RecordAdminNotificationInput {
  const day = rc.submittedAt.toISOString().slice(0, 10);
  return {
    audience: 'admin_user',
    targetAdminUserId: adminUserId,
    kind: NEW_CASE_BELL_KIND,
    subjectType: 'return_case',
    subjectId: rc.id,
    sourceModuleId: 'returns',
    title: rc.kind === 'complaint' ? `New complaint ${rc.reference}` : `New return ${rc.reference}`,
    body: `Filed on ${day}.`,
    linkPath: `/returns/${rc.id}`,
    titleMessage: { scope: 'returns', key: `notifications.newCase.title.${rc.kind}`, params: { reference: rc.reference } },
    bodyMessage: { scope: 'returns', key: 'notifications.newCase.body', params: { date: day } },
  };
}

/** The entry about an acknowledgement that could not be sent: the case, never the consumer. */
export function unsentAcknowledgementBellEntry(
  rc: Pick<BellCase, 'id' | 'reference'>,
  adminUserId: string,
): RecordAdminNotificationInput {
  return {
    audience: 'admin_user',
    targetAdminUserId: adminUserId,
    kind: UNSENT_ACKNOWLEDGEMENT_BELL_KIND,
    subjectType: 'return_case',
    subjectId: rc.id,
    sourceModuleId: 'returns',
    title: `Withdrawal ${rc.reference}: acknowledgement not sent`,
    body: 'The e-mail that confirms the withdrawal has not gone out. The case says why. Send it again from there, or send the customer its text yourself.',
    linkPath: `/returns/${rc.id}`,
    titleMessage: {
      scope: 'returns',
      key: 'notifications.unsentAcknowledgement.title',
      params: { reference: rc.reference },
    },
    bodyMessage: { scope: 'returns', key: 'notifications.unsentAcknowledgement.body' },
  };
}

/** The entry about an account number the pass could not clear: the case, never the number. */
export function refundAccountNotClearedBellEntry(
  rc: Pick<BellCase, 'id' | 'reference'>,
  adminUserId: string,
): RecordAdminNotificationInput {
  return {
    audience: 'admin_user',
    targetAdminUserId: adminUserId,
    kind: REFUND_ACCOUNT_NOT_CLEARED_BELL_KIND,
    subjectType: 'return_case',
    subjectId: rc.id,
    sourceModuleId: 'returns',
    title: `Case ${rc.reference}: account number not cleared`,
    body: 'The bank account number of the refund is kept longer than it is needed: the hourly pass could not clear it. It keeps trying. Clear it on the case if it is still there tomorrow.',
    linkPath: `/returns/${rc.id}`,
    titleMessage: {
      scope: 'returns',
      key: 'notifications.refundAccountNotCleared.title',
      params: { reference: rc.reference },
    },
    bodyMessage: { scope: 'returns', key: 'notifications.refundAccountNotCleared.body' },
  };
}

export function createAdminBell(deps: AdminBellDeps): AdminBell {
  return {
    async announceNewCase(rc, attempt) {
      if (!deps.isPresent()) return { status: 'not_present' };
      const told: string[] = [];
      for (const adminUserId of await bellRecipients(deps)) {
        const key = bellKey(adminUserId);
        if (attempt.done.has(key)) continue;
        if (rc.guest && !(await reachesEveryOrganization(deps.tenantScope, adminUserId))) continue;
        await deps.notifications.record(newCaseBellEntry(rc, adminUserId));
        attempt.done.add(key);
        told.push(adminUserId);
      }
      return { status: 'recorded', adminUserIds: told };
    },
    async announceUnsentAcknowledgement(rc) {
      if (!deps.isPresent()) return { status: 'not_present' };
      const recipients = await bellRecipients(deps);
      for (const adminUserId of recipients) {
        await deps.notifications.record(unsentAcknowledgementBellEntry(rc, adminUserId));
      }
      return { status: 'recorded', adminUserIds: recipients };
    },
    async announceRefundAccountNotCleared(rc) {
      if (!deps.isPresent()) return { status: 'not_present' };
      const recipients = await bellRecipients(deps);
      for (const adminUserId of recipients) {
        await deps.notifications.record(refundAccountNotClearedBellEntry(rc, adminUserId));
      }
      return { status: 'recorded', adminUserIds: recipients };
    },
  };
}
