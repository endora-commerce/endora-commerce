import type {
  AdminQuoteRequestBranchSearchQuery,
  AdminQuoteRequestBranchSearchResponse,
  OrganizationDetailsPort,
} from '@endora-commerce/contracts';
import { rootIdOf } from './party-candidates-service.js';

/**
 * The branch search of the quote create screen — `specs/194-quote-request-parties/` T021
 * (contracts/admin-api.md §2a, FR-003, PQ-3 = A).
 *
 * Organizations are matched by name or tax ID, each match's tree is expanded from its root,
 * and only the Organizations the operator reaches are kept. A match on an out-of-scope head
 * office therefore finds the in-scope branches below it. Reads run under a system scope; only
 * the contract's fields leave here, each with its root's name and tax ID.
 */
export interface BranchSearchDeps {
  readonly organizations: Pick<OrganizationDetailsPort, 'searchByName' | 'findByTaxId' | 'listTree'>;
  /** `adminCanSeeOrganization` for the asking operator. */
  readonly canSee: (organizationId: string) => Promise<boolean>;
  /** `withSystemScope` in the composition. */
  readonly systemScope: <T>(reason: string, fn: () => Promise<T>) => Promise<T>;
}

export async function searchBranches(
  deps: BranchSearchDeps,
  query: AdminQuoteRequestBranchSearchQuery,
): Promise<AdminQuoteRequestBranchSearchResponse> {
  const trees = await deps.systemScope('quote_requests: branch search across trees (194 PQ-3)', async () => {
    const [byName, byTaxId] = await Promise.all([
      deps.organizations.searchByName(query.q, query.limit),
      deps.organizations.findByTaxId(query.q),
    ]);
    const roots = [...new Set([...byTaxId, ...byName].map((match) => rootIdOf(match)))];
    const out = [];
    for (const rootId of roots) out.push(await deps.organizations.listTree(rootId));
    return out;
  });

  const items: AdminQuoteRequestBranchSearchResponse['items'] = [];
  const seen = new Set<string>();
  for (const nodes of trees) {
    const root = nodes[0];
    if (root === undefined) continue;
    const rootRef = { organizationId: root.id, name: root.name, taxId: root.taxId };
    for (const node of nodes) {
      if (items.length >= query.limit) return { items };
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      if (!(await deps.canSee(node.id))) continue;
      items.push({
        organizationId: node.id,
        name: node.name,
        taxId: node.taxId,
        depth: node.depth,
        isRoot: node.id === root.id,
        root: rootRef,
      });
    }
  }
  return { items };
}
