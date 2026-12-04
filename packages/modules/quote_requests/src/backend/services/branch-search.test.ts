import { describe, expect, it } from 'vitest';
import type { OrganizationRecord, OrganizationTreeListNode } from '@endora-commerce/contracts';
import { BRANCH_SEARCH_MAX_ROOTS, BRANCH_SEARCH_MAX_NODES, searchBranches, type BranchSearchDeps } from './branch-search.js';

/**
 * `specs/199-quote-request-parties/` T021, reworked in the fix round after block 2 (item 2) —
 * the matched Organizations come first, each with its root, then the rest of their trees fill
 * up to `limit`. The root is taken from the root id, never from the first node of a listing, and
 * the matched roots and the nodes scanned are capped.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HEAD = id(1);
const OTHER = id(900);

function record(orgId: string, name: string, path: string, over: Partial<OrganizationRecord> = {}): OrganizationRecord {
  return { id: orgId, name, legalName: null, taxId: null, isPersonal: false, path, deletedAt: null, ...over } as OrganizationRecord;
}

function node(orgId: string, name: string, depth: number, parentId: string | null): OrganizationTreeListNode {
  return { id: orgId, name, parentId, depth, status: 'active', taxId: depth === 0 ? 'PL-HEAD' : null };
}

/** A head office with 25 branches, named `Branch 01` … `Branch 25`. */
function tree(options: { rootDeleted?: boolean } = {}) {
  const branches = Array.from({ length: 25 }, (_, i) => ({
    id: id(100 + i),
    name: `Branch ${String(i + 1).padStart(2, '0')}`,
  }));
  const records = new Map<string, OrganizationRecord>([
    [HEAD, record(HEAD, 'Head office', `/${HEAD}/`, { taxId: 'PL-HEAD', ...(options.rootDeleted ? { deletedAt: new Date() } : {}) })],
    ...branches.map((b) => [b.id, record(b.id, b.name, `/${HEAD}/${b.id}/`)] as const),
  ]);
  const nodes = [
    ...(options.rootDeleted ? [] : [node(HEAD, 'Head office', 0, null)]),
    ...branches.map((b) => node(b.id, b.name, 1, HEAD)),
  ];
  return { branches, records, nodes };
}

function harness(
  options: {
    rootDeleted?: boolean;
    names?: (q: string) => OrganizationRecord[];
    taxIds?: (q: string) => OrganizationRecord[];
    canSee?: (organizationId: string) => boolean;
    extraTrees?: Record<string, OrganizationTreeListNode[]>;
  } = {},
) {
  const { branches, records, nodes } = tree(options);
  const listed: Array<{ rootId: string; limit: number | undefined }> = [];
  const reached: string[] = [];
  let inScope = false;
  const guard = <T>(value: T): T => {
    if (!inScope) throw new Error('read outside the system scope');
    return value;
  };
  const deps: BranchSearchDeps = {
    organizations: {
      searchByName: async (q) =>
        guard(options.names ? options.names(q) : [...records.values()].filter((r) => r.deletedAt === null && r.name.includes(q))) as never,
      findByTaxId: async (q) => guard(options.taxIds ? options.taxIds(q) : []) as never,
      findByIds: async (ids) => guard(ids.map((i) => records.get(i)).filter((r) => r !== undefined)) as never,
      listTree: async (rootId, opts) => {
        listed.push({ rootId, limit: opts?.limit });
        return guard(rootId === HEAD ? nodes : (options.extraTrees?.[rootId] ?? []));
      },
    },
    canSee: async (organizationId) => {
      reached.push(organizationId);
      return options.canSee ? options.canSee(organizationId) : true;
    },
    systemScope: async (_reason, fn) => {
      inScope = true;
      try {
        return await fn();
      } finally {
        inScope = false;
      }
    },
  };
  return { deps, branches, listed, reached };
}

describe('searchBranches', () => {
  it('lists the matched branch first, with its root, though its tree is longer than the limit', async () => {
    const { deps, branches } = harness();
    const { items } = await searchBranches(deps, { q: 'Branch 25', limit: 20 });
    expect(items).toHaveLength(20);
    expect(items[0]).toEqual({
      organizationId: branches[24]!.id,
      name: 'Branch 25',
      taxId: null,
      depth: 1,
      isRoot: false,
      root: { organizationId: HEAD, name: 'Head office', taxId: 'PL-HEAD' },
    });
    // The rest of the tree fills up, root first, and the match is not repeated.
    expect(items[1]).toMatchObject({ organizationId: HEAD, isRoot: true, depth: 0 });
    expect(items.filter((i) => i.organizationId === branches[24]!.id)).toHaveLength(1);
  });

  it('applies the limit after the ordering: limit 1 answers the match', async () => {
    const { deps, branches } = harness();
    const { items } = await searchBranches(deps, { q: 'Branch 25', limit: 1 });
    expect(items.map((i) => i.organizationId)).toEqual([branches[24]!.id]);
  });

  it('a soft-deleted root does not make a child the head office: the root is named from its id', async () => {
    const { deps, branches } = harness({ rootDeleted: true });
    const { items } = await searchBranches(deps, { q: 'Branch 01', limit: 50 });
    expect(items[0]).toMatchObject({ organizationId: branches[0]!.id, isRoot: false });
    expect(items.some((i) => i.isRoot)).toBe(false);
    for (const item of items) expect(item.root).toEqual({ organizationId: HEAD, name: 'Head office', taxId: 'PL-HEAD' });
  });

  it('keeps only what the operator reaches, the match included', async () => {
    const { deps, branches } = harness({ canSee: (orgId) => orgId === branches[3]!.id });
    expect((await searchBranches(deps, { q: 'Head office', limit: 20 })).items.map((i) => i.organizationId)).toEqual([branches[3]!.id]);
    expect((await searchBranches(deps, { q: 'Branch 25', limit: 20 })).items.map((i) => i.organizationId)).toEqual([branches[3]!.id]);
  });

  it('stops asking for reach once the limit is filled', async () => {
    const { deps, reached } = harness();
    await searchBranches(deps, { q: 'Branch 25', limit: 3 });
    expect(reached).toHaveLength(3);
  });

  it('a tax ID match comes before a name match', async () => {
    const other = record(OTHER, 'Other head', `/${OTHER}/`, { taxId: 'PL-OTHER' });
    const { deps, branches } = harness({
      taxIds: () => [other],
      names: () => [record(branches[1]!.id, 'Branch 02', `/${HEAD}/${branches[1]!.id}/`)],
      extraTrees: { [OTHER]: [node(OTHER, 'Other head', 0, null)] },
    });
    const { items } = await searchBranches(deps, { q: 'whatever', limit: 3 });
    expect(items.map((i) => i.organizationId)).toEqual([OTHER, branches[1]!.id, HEAD]);
  });

  it('caps the matched roots and the nodes it scans', async () => {
    const many = Array.from({ length: BRANCH_SEARCH_MAX_ROOTS + 5 }, (_, i) => record(id(1000 + i), `Root ${i}`, `/${id(1000 + i)}/`));
    const { deps, listed } = harness({ names: () => many });
    await searchBranches(deps, { q: 'Root', limit: 50 });
    expect(listed).toHaveLength(BRANCH_SEARCH_MAX_ROOTS);
    for (const call of listed) expect(call.limit).toBeLessThanOrEqual(BRANCH_SEARCH_MAX_NODES);
  });

  it('reads under the system scope', async () => {
    const { deps } = harness();
    await expect(searchBranches(deps, { q: 'Branch', limit: 5 })).resolves.toBeDefined();
  });
});
