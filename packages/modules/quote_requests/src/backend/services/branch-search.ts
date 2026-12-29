import {
  organizationCompanyTaxId,
  type AdminQuoteRequestBranchSearchQuery,
  type AdminQuoteRequestBranchSearchResponse,
  type OrganizationDetailsPort,
  type OrganizationRecord,
  type OrganizationTreeListNode,
} from '@endora-commerce/contracts';
import { rootIdOf } from './party-candidates-service.js';

/**
 * The branch search of the quote create screen — `specs/199-quote-request-parties/` T021
 * (contracts/admin-api.md §2a, FR-003, PQ-3 = A), reworked in the fix round after block 2
 * (item 2).
 *
 * Organizations are matched by tax ID, then by name. The matched Organizations come first, each
 * with its root; the rest of their trees then fill up to `limit`, and only the Organizations the
 * operator reaches are kept. A match on an out-of-scope head office therefore finds the in-scope
 * branches below it. A match on any other Organization out of reach adds only what is below it, so
 * it is not told by the branches beside it. A root out of reach is given by its name alone. A match on the 25th branch of a large tree is not crowded out by its
 * siblings. Reads run under a system scope; only the contract's fields leave here.
 *
 * Follow-up to #2291 (PR B): a matched Organization is listed from its own record, never looked
 * up in its tree's listing, so the node cap cannot drop it — the matches count against
 * {@link BRANCH_SEARCH_MAX_NODES} first and the trees fill what is left. The operator's reach is
 * resolved once per search and then asked synchronously, so the number of reach queries does not
 * grow with the number of nodes judged.
 */
export interface BranchSearchDeps {
  readonly organizations: Pick<OrganizationDetailsPort, 'searchByName' | 'findByTaxId' | 'findByIds' | 'listTree'>;
  /**
   * The asking operator's reach as a synchronous test (`adminOrganizationReach`), resolved
   * **once** per search and outside the system scope — inside it every Organization would be in
   * reach.
   */
  readonly reach: () => Promise<(organizationId: string) => boolean>;
  /** `withSystemScope` in the composition. */
  readonly systemScope: <T>(reason: string, fn: () => Promise<T>) => Promise<T>;
}

/** The trees expanded for one search, at most. */
export const BRANCH_SEARCH_MAX_ROOTS = 10;
/** The nodes read from all those trees together, at most — the direct matches counted first. */
export const BRANCH_SEARCH_MAX_NODES = 500;
/** The name matches asked for: more than `limit` allows, since some may lie out of reach. */
const NAME_MATCHES = 50;

type Item = AdminQuoteRequestBranchSearchResponse['items'][number];
type Ref = Exclude<Item['root'], { outOfReach: true }>;

interface Scanned {
  /** The matched Organizations, in match order, each as a node of its tree, with its root id. */
  readonly matches: ReadonlyArray<{ node: Pick<OrganizationTreeListNode, 'id' | 'name' | 'taxId' | 'depth'>; rootId: string }>;
  /** Each expanded tree, by root id, in pre-order. */
  readonly trees: ReadonlyMap<string, readonly OrganizationTreeListNode[]>;
  /** The root references, by root id. */
  readonly roots: ReadonlyMap<string, Ref>;
}

export async function searchBranches(
  deps: BranchSearchDeps,
  query: AdminQuoteRequestBranchSearchQuery,
): Promise<AdminQuoteRequestBranchSearchResponse> {
  const scanned = await deps.systemScope('quote_requests: branch search across trees (199 PQ-3)', () => scan(deps, query));
  const reaches = await deps.reach();

  const rootFor = (rootId: string): Item['root'] => {
    const root = scanned.roots.get(rootId)!;
    return reaches(rootId) ? root : { name: root.name, outOfReach: true };
  };
  const items: Item[] = [];
  const seen = new Set<string>();
  /** Lists the node when the operator reaches it; `false` once `limit` is filled. */
  const offer = (node: Scanned['matches'][number]['node'], rootId: string): boolean => {
    if (items.length >= query.limit) return false;
    if (seen.has(node.id)) return true;
    seen.add(node.id);
    if (!reaches(node.id)) return true;
    items.push({
      organizationId: node.id,
      name: node.name,
      taxId: node.taxId,
      depth: node.depth,
      isRoot: node.id === rootId,
      root: rootFor(rootId),
    });
    return true;
  };

  for (const match of scanned.matches) {
    if (!offer(match.node, match.rootId)) return { items };
  }
  for (const [rootId, nodes] of scanned.trees) {
    for (const node of filling(scanned, rootId, nodes, reaches)) {
      if (!offer(node, rootId)) return { items };
    }
  }
  return { items };
}

/**
 * The nodes that fill the answer after the matches: the whole tree when a match in it is in reach,
 * else only what lies below the matches.
 */
function filling(
  scanned: Scanned,
  rootId: string,
  nodes: readonly OrganizationTreeListNode[],
  reaches: (organizationId: string) => boolean,
): readonly OrganizationTreeListNode[] {
  const matched = scanned.matches.filter((match) => match.rootId === rootId).map((match) => match.node.id);
  if (matched.some((id) => id === rootId || reaches(id))) return nodes;
  // Pre-order: a parent is seen before its children.
  const below = new Set(matched);
  return nodes.filter((node) => {
    if (node.parentId === null || !below.has(node.parentId)) return below.has(node.id);
    below.add(node.id);
    return true;
  });
}

async function scan(deps: BranchSearchDeps, query: AdminQuoteRequestBranchSearchQuery): Promise<Scanned> {
  const [byTaxId, byName] = await Promise.all([
    deps.organizations.findByTaxId(query.q),
    deps.organizations.searchByName(query.q, NAME_MATCHES),
  ]);
  const matches: Array<Scanned['matches'][number]> = [];
  const matched = new Set<string>();
  const rootIds: string[] = [];
  for (const record of [...byTaxId, ...byName]) {
    if (record.deletedAt != null || matched.has(record.id)) continue;
    const rootId = rootIdOf(record);
    if (!rootIds.includes(rootId)) {
      if (rootIds.length >= BRANCH_SEARCH_MAX_ROOTS) continue;
      rootIds.push(rootId);
    }
    matched.add(record.id);
    matches.push({ node: nodeOf(record), rootId });
  }

  // The matches are already read, so they take their share of the cap first; the trees fill the
  // rest of it, root by root.
  const trees = new Map<string, readonly OrganizationTreeListNode[]>();
  let budget = BRANCH_SEARCH_MAX_NODES - matches.length;
  for (const rootId of rootIds) {
    if (budget <= 0) break;
    const nodes = await deps.organizations.listTree(rootId, { limit: budget });
    trees.set(rootId, nodes);
    budget -= nodes.length;
  }

  // The root is named from its id: from its own node, else — the listing leaves a soft-deleted
  // root out — from its record, so a child is never taken for the head office.
  const roots = new Map<string, Ref>();
  const missing: string[] = [];
  for (const [rootId, nodes] of trees) {
    const own = nodes.find((n) => n.id === rootId);
    if (own) roots.set(rootId, { organizationId: rootId, name: own.name, taxId: own.taxId });
    else missing.push(rootId);
  }
  if (missing.length > 0) {
    const records: readonly OrganizationRecord[] = await deps.organizations.findByIds(missing);
    for (const record of records) {
      roots.set(record.id, { organizationId: record.id, name: record.name, taxId: organizationCompanyTaxId(record) });
    }
    for (const rootId of missing) {
      if (!roots.has(rootId)) roots.set(rootId, { organizationId: rootId, name: '', taxId: null });
    }
  }
  return { matches, trees, roots };
}

/**
 * A matched record as the node its tree's listing would answer: the depth read off its path as
 * `listTree` reads it (the root is 0), the company tax ID as `organizationCompanyTaxId` gives it.
 */
function nodeOf(record: OrganizationRecord): Scanned['matches'][number]['node'] {
  const segments = record.path.split('/').filter((segment) => segment !== '');
  return {
    id: record.id,
    name: record.name,
    taxId: organizationCompanyTaxId(record),
    depth: Math.max(segments.length - 1, 0),
  };
}
