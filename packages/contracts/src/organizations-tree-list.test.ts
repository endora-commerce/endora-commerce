import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  organizationTreeListNodeSchema,
  type OrganizationDetailsPort,
  type OrganizationTreeListNode,
  type OrganizationTreeNode,
} from './organizations.js';

/**
 * `specs/199-quote-request-parties/` T006 (contracts/admin-api.md §11) — `listTree` on
 * `organizationDetailsPort`: a tree node with the company tax ID.
 */
describe('OrganizationDetailsPort.listTree', () => {
  it('answers tree nodes that carry a nullable tax ID', () => {
    expectTypeOf<OrganizationTreeListNode['taxId']>().toEqualTypeOf<string | null>();
    expectTypeOf<OrganizationTreeListNode>().toMatchTypeOf<OrganizationTreeNode>();
    expectTypeOf<OrganizationDetailsPort['listTree']>().toEqualTypeOf<
      (rootId: string, opts?: { limit?: number }) => Promise<readonly OrganizationTreeListNode[]>
    >();
  });

  it('parses a node with or without a tax ID, and refuses one without the key', () => {
    const node = { id: '00000000-0000-4000-8000-0000000000a1', name: 'Head', parentId: null, depth: 0, status: 'active' };
    expect(organizationTreeListNodeSchema.parse({ ...node, taxId: 'PL1234567890' }).taxId).toBe('PL1234567890');
    expect(organizationTreeListNodeSchema.parse({ ...node, taxId: null }).taxId).toBeNull();
    expect(organizationTreeListNodeSchema.safeParse(node).success).toBe(false);
  });
});
