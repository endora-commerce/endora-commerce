import { createElement, Fragment, type ReactNode } from 'react';
import { linkNameOf, parseMessage, type MessageNode } from '@endora-commerce/contracts';

/**
 * A catalogue message as React elements (spec 206, FR-039, `contracts/message-format.md` § 6).
 *
 * `<b>` becomes `<strong>`, `<i>` becomes `<em>`, and `<link>` / `<link:name>` becomes whatever
 * the caller's `links[name]` returns for the link's children — normally a `LocalizedLink` to a
 * route the caller built. The address comes only from the caller, never from the message, and a
 * link the caller did not supply renders its text alone. Text is text: React escapes it, and no
 * translation is ever written as HTML.
 *
 * A `{name}` placeholder takes `values[name]`, which may be a React node — that is the old
 * `richText` (`lib/account/labels.tsx`), which is now this function's value half. A placeholder
 * with no value stays visible as `{name}`.
 *
 * Pure, with no hook: safe in a server and a client component alike. Written with `createElement`
 * rather than JSX because `./messages` imports it, and the backend's type-check reads the catalogue
 * through `./messages` without a JSX setting.
 */
export interface RichOptions {
  readonly values?: Readonly<Record<string, ReactNode>>;
  readonly links?: Readonly<Record<string, (children: ReactNode) => ReactNode>>;
}

export function renderRich(text: string, options: RichOptions = {}): ReactNode {
  const parsed = parseMessage(text);
  // A shipped message that does not parse is refused by the bundle check; read as plain text
  // with its placeholders filled, it still says its words.
  const nodes: readonly MessageNode[] = parsed.ok ? parsed.message.nodes : splitPlaceholders(text);
  return renderNodes(nodes, options);
}

function renderNodes(nodes: readonly MessageNode[], options: RichOptions): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.kind) {
      case 'text':
        return createElement(Fragment, { key: index }, node.text);
      case 'placeholder':
        return createElement(
          Fragment,
          { key: index },
          options.values && Object.prototype.hasOwnProperty.call(options.values, node.name)
            ? options.values[node.name]
            : `{${node.name}}`,
        );
      case 'tag': {
        const children = renderNodes(node.children, options);
        if (node.tag === 'b') return createElement('strong', { key: index }, children);
        if (node.tag === 'i') return createElement('em', { key: index }, children);
        const link = options.links?.[linkNameOf(node.tag)];
        return createElement(Fragment, { key: index }, link ? link(children) : children);
      }
    }
  });
}

function splitPlaceholders(text: string): MessageNode[] {
  return text
    .split(/\{(\w+)\}/g)
    .map((part, i): MessageNode | null =>
      i % 2 === 0 ? (part === '' ? null : { kind: 'text', text: part }) : { kind: 'placeholder', name: part },
    )
    .filter((node): node is MessageNode => node !== null);
}
