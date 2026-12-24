import type { CategoryNode } from '@endora-commerce/contracts';

/** The category `id` anywhere in the tree, or `null`. */
export function categoryNodeById(tree: readonly CategoryNode[], id: string): CategoryNode | null {
  for (const node of tree) {
    if (node.id === id) return node;
    const child = categoryNodeById(node.children, id);
    if (child) return child;
  }
  return null;
}
