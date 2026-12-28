import type { Data } from '@puckeditor/core';

/** What an earlier version stored, by block type and prop — `DocumentBlockEditorConfig.formerEnglishDefaults`. */
export type FormerEnglishTexts = Readonly<
  Record<string, Readonly<Record<string, string>> | undefined>
>;

type Node = Data['content'][number];

function formerProps(node: Node, former: FormerEnglishTexts): string[] {
  const props = node.props as Record<string, unknown>;
  return Object.entries(former[node.type] ?? {})
    .filter(([prop, text]) => props[prop] === text)
    .map(([prop]) => prop);
}

function nodesOf(tree: Data): Node[] {
  return [...(tree.content ?? []), ...Object.values(tree.zones ?? {}).flat()];
}

/** How many texts of the layout are exactly what the editor used to fill in (issue #3443). */
export function countFormerEnglishTexts(tree: Data, former: FormerEnglishTexts): number {
  return nodesOf(tree).reduce((sum, node) => sum + formerProps(node, former).length, 0);
}

/** The layout with those texts emptied, and every other text as it was. */
export function clearFormerEnglishTexts(tree: Data, former: FormerEnglishTexts): Data {
  const clear = (node: Node): Node => {
    const props = formerProps(node, former);
    if (props.length === 0) return node;
    return {
      ...node,
      props: { ...node.props, ...Object.fromEntries(props.map((prop) => [prop, ''])) },
    };
  };
  return {
    ...tree,
    content: (tree.content ?? []).map(clear),
    ...(tree.zones
      ? {
          zones: Object.fromEntries(
            Object.entries(tree.zones).map(([zone, nodes]) => [zone, nodes.map(clear)]),
          ),
        }
      : {}),
  };
}
