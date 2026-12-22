import type { AudienceEntry, StaffAnnouncementAudienceOptions } from '@endora-commerce/contracts';

/**
 * How many active staff members a selection reaches now, from
 * `GET /audience-options` — the number the publish question names. An
 * administrator holds one role, so the roles' counts add up without overlap; a
 * role that no longer exists reaches no one.
 */
export function reachOf(audience: readonly AudienceEntry[], options: StaffAnnouncementAudienceOptions | null): number | null {
  if (options === null) return null;
  if (audience.some((entry) => entry.kind === 'everyone')) return options.everyone.activeMemberCount;
  const counts = new Map(options.roles.map((role) => [role.id, role.activeMemberCount] as const));
  return audience.reduce((sum, entry) => sum + (entry.kind === 'role' ? (counts.get(entry.refId) ?? 0) : 0), 0);
}

/**
 * The names of a selection's roles: the snapshot written at publication, else
 * the role's live name, else `null` for a role that no longer exists.
 */
export function roleNamesOf(
  audience: readonly AudienceEntry[],
  options: StaffAnnouncementAudienceOptions | null,
): Array<string | null> {
  const names = new Map((options?.roles ?? []).map((role) => [role.id, role.name] as const));
  return audience.flatMap((entry) => (entry.kind === 'role' ? [entry.labelSnapshot ?? names.get(entry.refId) ?? null] : []));
}
