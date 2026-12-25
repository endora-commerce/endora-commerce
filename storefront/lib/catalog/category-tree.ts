import { categoryLogicalPath, type CategoryNode } from '@endora-commerce/contracts';

/** The category `id` anywhere in the tree, or `null`. */
export function categoryNodeById(tree: readonly CategoryNode[], id: string): CategoryNode | null {
  for (const node of tree) {
    if (node.id === id) return node;
    const child = categoryNodeById(node.children, id);
    if (child) return child;
  }
  return null;
}

/**
 * The category `id` and every category above it, root first, or `[]` when the tree does not hold it
 * (issue #3213: a product's breadcrumb walks the whole tree down to its category).
 */
export function categoryTrail(tree: readonly CategoryNode[], id: string): CategoryNode[] {
  for (const node of tree) {
    if (node.id === id) return [node];
    const below = categoryTrail(node.children, id);
    if (below.length > 0) return [node, ...below];
  }
  return [];
}

/**
 * The crumbs of every category above `id`, root first, each at its address at this channel and
 * language (feature 214: `categoryLogicalPath(urlKey)`); `[]` for a root or a category the tree does
 * not hold. A category page and a filter landing page put them before their own crumb (issue #3213).
 */
export function categoryAncestorCrumbs(tree: readonly CategoryNode[], id: string): { href: string; label: string }[] {
  return categoryTrail(tree, id)
    .slice(0, -1)
    .map((category) => ({ href: categoryLogicalPath(category.urlKey), label: category.name }));
}
