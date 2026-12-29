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

/** A head office with `size` branches (25 by default), named `Branch 01` … `Branch 25`. */
function tree(options: { rootDeleted?: boolean; size?: number } = {}) {
  const branches = Array.from({ length: options.size ?? 25 }, (_, i) => ({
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
    size?: number;
    names?: (q: string) => OrganizationRecord[];
    taxIds?: (q: string) => OrganizationRecord[];
    canSee?: (organizationId: string) => boolean;
    extraTrees?: Record<string, OrganizationTreeListNode[]>;
  } = {},
) {
  const { branches, records, nodes } = tree(options);
  const listed: Array<{ rootId: string; limit: number | undefined }> = [];
  /** The organizations the reach predicate was asked about, and how often the reach was resolved. */
  const reached: string[] = [];
  const reach = { resolved: 0, resolvedInSystemScope: 0 };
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
        // Pre-order and capped, as `organizationDetailsPort.listTree` answers.
        return guard((rootId === HEAD ? nodes : (options.extraTrees?.[rootId] ?? [])).slice(0, opts?.limit));
      },
    },
    reach: async () => {
      reach.resolved += 1;
      if (inScope) reach.resolvedInSystemScope += 1;
      return (organizationId) => {
        reached.push(organizationId);
        return options.canSee ? options.canSee(organizationId) : true;
      };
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
  return { deps, branches, listed, reached, reach };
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
  });

  it('names a head office out of reach, and nothing else of it', async () => {
    const { deps, branches } = harness({ canSee: (orgId) => orgId === branches[3]!.id });
    const { items } = await searchBranches(deps, { q: 'Branch 04', limit: 20 });
    expect(items).toEqual([
      { organizationId: branches[3]!.id, name: 'Branch 04', taxId: null, depth: 1, isRoot: false, root: { name: 'Head office', outOfReach: true } },
    ]);
  });

  it('a match out of reach beside the branches in reach does not list them', async () => {
    const { deps, branches } = harness({ canSee: (orgId) => orgId === branches[3]!.id });
    expect((await searchBranches(deps, { q: 'Branch 25', limit: 20 })).items).toEqual([]);
  });

  it('a match out of reach between the root and a branch in reach lists what is below it', async () => {
    const [region, shop, sister] = [id(901), id(902), id(903)];
    const { deps } = harness({
      names: () => [record(region, 'Region', `/${OTHER}/${region}/`)],
      canSee: (orgId) => orgId === shop || orgId === sister,
      extraTrees: {
        [OTHER]: [node(OTHER, 'Other head', 0, null), node(region, 'Region', 1, OTHER), node(shop, 'Shop', 2, region), node(sister, 'Sister', 1, OTHER)],
      },
    });
    const { items } = await searchBranches(deps, { q: 'Region', limit: 20 });
    expect(items.map((i) => i.organizationId)).toEqual([shop]);
    expect(items[0]!.root).toEqual({ name: 'Other head', outOfReach: true });
  });

  it('stops asking for reach once the limit is filled', async () => {
    const { deps, reached } = harness();
    await searchBranches(deps, { q: 'Branch 25', limit: 3 });
    expect(new Set(reached).size).toBe(3);
  });

  it('resolves the operator\'s reach once per search, however many nodes it judges (PR B item 2)', async () => {
    for (const size of [25, 600]) {
      const { deps, reach, reached } = harness({ size, canSee: () => false });
      await searchBranches(deps, { q: 'Head office', limit: 20 });
      expect(reached.length).toBeGreaterThan(size === 25 ? 20 : 400);
      expect(reach).toEqual({ resolved: 1, resolvedInSystemScope: 0 });
    }
  });

  it('never drops a direct match that lies past the node cap (PR B item 1)', async () => {
    const size = BRANCH_SEARCH_MAX_NODES + 100;
    const { deps, branches, listed } = harness({ size });
    const last = branches[size - 1]!;
    const { items } = await searchBranches(deps, { q: last.name, limit: 5 });
    expect(items[0]).toEqual({
      organizationId: last.id,
      name: last.name,
      taxId: null,
      depth: 1,
      isRoot: false,
      root: { organizationId: HEAD, name: 'Head office', taxId: 'PL-HEAD' },
    });
    expect(items).toHaveLength(5);
    // The match counts against the cap; the tree fills only what is left of it.
    const read = listed.reduce((sum, call) => sum + (call.limit ?? Infinity), 0);
    expect(read + 1).toBeLessThanOrEqual(BRANCH_SEARCH_MAX_NODES);
  });

  it('a tax ID match past the node cap is listed too, with its root', async () => {
    const size = BRANCH_SEARCH_MAX_NODES + 100;
    const { branches } = tree({ size });
    const last = branches[size - 1]!;
    const { deps } = harness({
      size,
      taxIds: () => [record(last.id, last.name, `/${HEAD}/${last.id}/`, { taxId: 'PL-LAST' })],
      names: () => [],
    });
    const { items } = await searchBranches(deps, { q: 'PL-LAST', limit: 20 });
    expect(items[0]).toMatchObject({ organizationId: last.id, taxId: 'PL-LAST', depth: 1, isRoot: false });
    expect(items[0]!.root).toEqual({ organizationId: HEAD, name: 'Head office', taxId: 'PL-HEAD' });
    expect(items).toHaveLength(20);
  });

  it('a match the operator does not reach stays out, past the cap or not', async () => {
    const size = BRANCH_SEARCH_MAX_NODES + 100;
    const { branches } = tree({ size });
    const last = branches[size - 1]!;
    const { deps } = harness({ size, canSee: (orgId) => orgId !== last.id });
    const { items } = await searchBranches(deps, { q: last.name, limit: 5 });
    expect(items.map((i) => i.organizationId)).not.toContain(last.id);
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
