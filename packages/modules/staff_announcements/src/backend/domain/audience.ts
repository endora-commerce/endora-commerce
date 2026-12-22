import type { AdminRoleRecord, AdminUserRecord, AudienceEntry } from '@endora-commerce/contracts';

/**
 * Who an announcement reaches (`specs/212-staff-announcements/` research R-5,
 * FR-002, FR-003, FR-005) — a pure function over plain records, so the publish
 * Command fetches and this decides.
 *
 * `candidates` are the accounts the Command read for the audience
 * (`adminUserReadPort.listAll` for `everyone`, `listByRoleId` per selected role);
 * `roles` is `adminRolePort.list()`. Only active, not deleted accounts are
 * recipients, deduplicated by id in the order first seen (several roles are a
 * union). Each recipient carries the role they hold now — the report's "role at
 * publication" — with its name, `null` when they hold none or it is unknown.
 */

export interface ResolvedRecipient {
  adminUserId: string;
  roleIdAtPublication: string | null;
  roleNameAtPublication: string | null;
}

export interface ResolvedAudience {
  recipients: ResolvedRecipient[];
  /** Selected role ids that no longer exist — publish refuses them as `role_missing`. */
  missingRoleIds: string[];
}

export function isActiveAccount(account: Pick<AdminUserRecord, 'status' | 'deletedAt'>): boolean {
  return account.status === 'active' && account.deletedAt === null;
}

export function resolveRecipients(
  audience: readonly AudienceEntry[],
  candidates: readonly AdminUserRecord[],
  roles: readonly AdminRoleRecord[],
): ResolvedAudience {
  const roleNames = new Map(roles.map((r) => [r.id, r.name]));
  const everyone = audience.some((entry) => entry.kind === 'everyone');
  const selectedRoleIds = new Set(
    audience.flatMap((entry) => (entry.kind === 'role' ? [entry.refId] : [])),
  );
  const missingRoleIds = [...selectedRoleIds].filter((id) => !roleNames.has(id));

  const seen = new Set<string>();
  const recipients: ResolvedRecipient[] = [];
  for (const account of candidates) {
    if (seen.has(account.id) || !isActiveAccount(account)) continue;
    const reached =
      everyone || (account.adminRoleId !== null && selectedRoleIds.has(account.adminRoleId));
    if (!reached) continue;
    seen.add(account.id);
    recipients.push({
      adminUserId: account.id,
      roleIdAtPublication: account.adminRoleId,
      roleNameAtPublication:
        account.adminRoleId === null ? null : (roleNames.get(account.adminRoleId) ?? null),
    });
  }
  return { recipients, missingRoleIds };
}
