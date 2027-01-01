/**
 * The draft of a Project's Organizations and the roles they hold, and how it
 * meets somebody else's save (`specs/223-project-value-and-parties/` FR-028,
 * FR-030; `contracts/admin-surfaces.md` §3).
 *
 * A draft keeps the set and the `configurationVersion` it was opened from, so
 * a save is held to that version — never to one that moved under the open
 * editor — and a conflict can tell this editor's own changes (added, removed,
 * role changed) from everybody else's. {@link rebaseOrganizationsDraft} puts
 * only the former onto the set as it now is.
 */

/** An Organization as the editor holds it: its id and its name. */
export interface OrganizationChoice {
  readonly id: string;
  readonly name: string;
}

/** A set of Organizations with the role id each holds (`null` is none), at a version. */
export interface OrganizationSet {
  readonly configurationVersion: number;
  readonly organizations: readonly OrganizationChoice[];
  readonly roles: Readonly<Record<string, string | null>>;
}

/** What the editor holds while it is open: the set it was opened from, and the set being edited. */
export interface OrganizationsDraft {
  readonly base: OrganizationSet;
  readonly organizations: readonly OrganizationChoice[];
  readonly roles: Readonly<Record<string, string | null>>;
}

/** The set of a Project as it is read. */
export function organizationSetOf(project: {
  readonly configurationVersion: number;
  readonly organizations: readonly { readonly id: string; readonly name: string; readonly role?: { readonly id: string } | null | undefined }[];
}): OrganizationSet {
  return {
    configurationVersion: project.configurationVersion,
    organizations: project.organizations.map(({ id, name }) => ({ id, name })),
    roles: Object.fromEntries(project.organizations.map((organization) => [organization.id, organization.role?.id ?? null])),
  };
}

export interface RebasedOrganizationsDraft {
  /** The reread set with this editor's own changes on it, based on the reread version. */
  readonly draft: OrganizationsDraft;
  /** The Organizations whose role both changed differently: this editor's value is the one shown. */
  readonly contested: readonly string[];
  /**
   * The Organizations whose role this editor changed and somebody else removed:
   * they stay removed, and are named so the role chosen does not vanish unsaid.
   */
  readonly removed: readonly OrganizationChoice[];
}

/**
 * This editor's changes onto `reread`: its additions appended, its removals
 * taken out, and the role it changed kept — everything else as `reread` has
 * it. An Organization somebody else removed stays removed unless this editor
 * added it — one whose role this editor changed is listed in `removed`, to be
 * named; adding one without choosing a role changes no role.
 */
export function rebaseOrganizationsDraft(draft: OrganizationsDraft, reread: OrganizationSet): RebasedOrganizationsDraft {
  const opened = new Set(draft.base.organizations.map((row) => row.id));
  const kept = new Set(draft.organizations.map((row) => row.id));
  const now = new Set(reread.organizations.map((row) => row.id));
  const roleOf = (set: Pick<OrganizationSet, 'roles'>, id: string): string | null => set.roles[id] ?? null;
  const roleChanged = (id: string): boolean => kept.has(id) && roleOf(draft, id) !== roleOf(draft.base, id);

  const organizations = [
    ...reread.organizations.filter((row) => !(opened.has(row.id) && !kept.has(row.id))),
    ...draft.organizations.filter((row) => !opened.has(row.id) && !now.has(row.id)),
  ];
  const roles: Record<string, string | null> = {};
  const contested: string[] = [];
  for (const { id } of organizations) {
    if (!roleChanged(id)) {
      roles[id] = roleOf(reread, id);
      continue;
    }
    roles[id] = roleOf(draft, id);
    const theirs = now.has(id) ? roleOf(reread, id) : roleOf(draft.base, id);
    if (theirs !== roleOf(draft.base, id) && theirs !== roles[id]) contested.push(id);
  }
  const removed = draft.organizations.filter((row) => opened.has(row.id) && !now.has(row.id) && roleChanged(row.id));
  return { draft: { base: reread, organizations, roles }, contested, removed };
}

/** Whether the draft is the set it was opened from: the same Organizations, each with the same role. */
export function isUnchangedDraft(draft: OrganizationsDraft): boolean {
  const ids = (rows: readonly OrganizationChoice[]): string =>
    rows
      .map((row) => row.id)
      .sort()
      .join(',');
  return (
    ids(draft.organizations) === ids(draft.base.organizations) &&
    draft.organizations.every((row) => (draft.roles[row.id] ?? null) === (draft.base.roles[row.id] ?? null))
  );
}
