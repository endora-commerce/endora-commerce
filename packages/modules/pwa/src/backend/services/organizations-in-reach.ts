import { orgConstraintFor, orgScopeTest, reachesNoOrganization, type OrgConstraint } from '@endora-commerce/platform/tenancy';

/**
 * The first `limit` Organizations of `search` that the caller reaches, in name
 * order. `Organization` is the tenant itself, so its port answers whoever asks
 * and the reach is applied here. A caller with a narrower reach has the page
 * widened until it holds `limit` of theirs or the matches run out.
 */
export async function organizationsInReach<T extends { readonly id: string }>(
  search: (limit: number) => Promise<readonly T[]>,
  limit: number,
  constraint: OrgConstraint = orgConstraintFor(),
): Promise<readonly T[]> {
  if (constraint.kind === 'all') return search(limit);
  if (reachesNoOrganization(constraint)) return [];
  const reaches = await orgScopeTest(constraint);
  for (let page = limit * 2; ; page *= 2) {
    const rows = await search(page);
    const reached = rows.filter((row) => reaches(row.id));
    if (reached.length >= limit || rows.length < page) return reached.slice(0, limit);
  }
}

/** The Organizations of `rows` that the caller reaches; the others are left out. */
export async function reachedAmong<T extends { readonly id: string }>(
  rows: readonly T[],
  constraint: OrgConstraint = orgConstraintFor(),
): Promise<readonly T[]> {
  const reaches = await orgScopeTest(constraint);
  return rows.filter((row) => reaches(row.id));
}
