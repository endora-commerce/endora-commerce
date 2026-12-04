import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { OrganizationDetailsService } from './organization-details-port.js';
import { OrganizationTreeService } from './organization-tree-service.js';

/**
 * `specs/199-quote-request-parties/` T018 (contracts/admin-api.md §11) —
 * `organizationDetailsPort.listTree`: the tree rooted at an Organization, pre-order, root
 * included, deleted Organizations left out, capped at `limit`, each node with its tax ID.
 * No reach is checked: the caller (the quote requests branch search) filters.
 *
 * No database: the connection answers the root's own row and the prefix scan, and records the
 * statements, so what is asserted is the scan the port issues and the nodes it answers.
 */
const ROOT = '11111111-1111-4111-8111-111111111111';
const REGION = '22222222-2222-4222-8222-222222222222';
const BRANCH = '33333333-3333-4333-8333-333333333333';

interface Issued {
  sql: string;
  params: unknown[];
}

type Row = {
  id: string;
  name: string;
  parent_id: string | null;
  status: string;
  path: string;
  tax_id: string | null;
  is_personal: boolean;
};

const TREE: Row[] = [
  { id: ROOT, name: 'Head office', parent_id: null, status: 'active', path: `/${ROOT}/`, tax_id: 'PL1111111111', is_personal: false },
  { id: REGION, name: 'Region', parent_id: ROOT, status: 'active', path: `/${ROOT}/${REGION}/`, tax_id: null, is_personal: false },
  { id: BRANCH, name: 'Branch', parent_id: REGION, status: 'blocked', path: `/${ROOT}/${REGION}/${BRANCH}/`, tax_id: ' ', is_personal: false },
];

function portOver(rows: Row[] = TREE): { port: OrganizationDetailsService; issued: Issued[] } {
  const issued: Issued[] = [];
  const em = {
    getTransactionContext: () => undefined,
    getConnection: () => ({
      execute: async (sql: string, params: unknown[] = []) => {
        issued.push({ sql, params });
        if (/like/i.test(sql)) return rows.slice(0, Number(params[params.length - 1]));
        if (/where "id" = \?/.test(sql)) {
          const own = rows.find((r) => r.id === params[0]);
          return own ? [{ ...own, deleted_at: null }] : [];
        }
        return [];
      },
    }),
  } as unknown as EntityManager;
  const tree = new OrganizationTreeService(() => em);
  const port = new OrganizationDetailsService(() => em, undefined, undefined, () => tree);
  return { port, issued };
}

describe('organizationDetailsPort.listTree (199 T018)', () => {
  it('answers the tree pre-order, root included, with depth and tax ID', async () => {
    const { port } = portOver();
    expect(await port.listTree(ROOT)).toEqual([
      { id: ROOT, name: 'Head office', parentId: null, depth: 0, status: 'active', taxId: 'PL1111111111' },
      { id: REGION, name: 'Region', parentId: ROOT, depth: 1, status: 'active', taxId: null },
      { id: BRANCH, name: 'Branch', parentId: REGION, depth: 2, status: 'blocked', taxId: null },
    ]);
  });

  it('scans the root’s path prefix in path order, without deleted Organizations', async () => {
    const { port, issued } = portOver();
    await port.listTree(ROOT);
    const scan = issued.find((s) => /like/i.test(s.sql))!;
    expect(scan.sql).toMatch(/"deleted_at" is null/);
    expect(scan.sql).toMatch(/order by "path"/);
    expect(scan.params[0]).toBe(`/${ROOT}/%`);
  });

  it('honours `limit`, 500 by default', async () => {
    const { port, issued } = portOver();
    expect(await port.listTree(ROOT, { limit: 2 })).toHaveLength(2);
    await port.listTree(ROOT);
    const limits = issued.filter((s) => /like/i.test(s.sql)).map((s) => s.params[s.params.length - 1]);
    expect(limits).toEqual([2, 500]);
  });

  it('a personal Organization has no tax ID', async () => {
    const { port } = portOver([{ ...TREE[0]!, is_personal: true }]);
    expect((await port.listTree(ROOT))[0]!.taxId).toBeNull();
  });

  it('an unknown root answers no nodes', async () => {
    const { port } = portOver();
    expect(await port.listTree('44444444-4444-4444-8444-444444444444')).toEqual([]);
  });
});
