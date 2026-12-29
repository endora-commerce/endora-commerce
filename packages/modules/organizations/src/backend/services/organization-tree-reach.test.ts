import { describe, expect, it } from 'vitest';
import type { OrganizationTreeNode } from '@endora-commerce/contracts';
import { reachableTree } from './organization-tree-service.js';

const node = (id: string, parentId: string | null, depth: number): OrganizationTreeNode => ({
  id,
  name: id.toUpperCase(),
  parentId,
  depth,
  status: 'active',
});

/** a (depth 1, below a head office) ─ b ─ c ─ d, and a ─ e ─ f; pre-order. */
const nodes = [node('a', 'head', 1), node('b', 'a', 2), node('c', 'b', 3), node('d', 'c', 4), node('e', 'a', 2), node('f', 'e', 3)];
const listed = (...reached: string[]) =>
  reachableTree(nodes, 'a', (id) => id === 'head' || reached.includes(id)).map(({ id, parentId, depth }) => [id, parentId, depth]);

describe('reachableTree', () => {
  it('answers the listing unchanged to a reader who reaches every organization', () => {
    expect(reachableTree(nodes, 'a', () => true)).toEqual(nodes);
  });

  it('holds the organizations the reader reaches, with everything below them in reach', () => {
    expect(listed('a', 'b', 'c', 'd')).toEqual([['a', 'head', 1], ['b', 'a', 2], ['c', 'b', 3], ['d', 'c', 4]]);
  });

  it('hangs a branch in reach from its nearest listed ancestor, one level below it', () => {
    expect(listed('a', 'd', 'f')).toEqual([['a', 'head', 1], ['d', 'a', 2], ['f', 'a', 2]]);
    expect(listed('a', 'c', 'd')).toEqual([['a', 'head', 1], ['c', 'a', 2], ['d', 'c', 3]]);
  });

  it('marks the organization asked about when its parent is out of reach, and leaves the parent id out', () => {
    const [own, below] = reachableTree(nodes, 'a', (id) => id === 'a' || id === 'b');
    expect(own).toEqual({ ...node('a', null, 1), parentOutOfReach: true });
    expect(below).toEqual(node('b', 'a', 2));
  });

  it('always holds the organization asked about', () => {
    expect(listed()).toEqual([['a', 'head', 1]]);
  });
});
