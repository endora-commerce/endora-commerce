// Formatted messages as React elements — spec 206, WP-5 (FR-034, FR-039).
//
// A message's `<b>`, `<i>` and `<link[:name]>` tags become `<strong>`, `<em>`
// and whatever the caller's link render function returns. Every text node and
// every value is a React text node, so React escapes it; nothing here reads
// markup from a translation or writes an HTML string. A link's address comes
// only from the caller (`links`), never from the message.

import { Fragment, createElement, type ReactNode } from 'react';
import {
  formatPlain,
  parseMessage,
  renderMessageNodes,
  type MessageValues,
} from '@endora-commerce/contracts';

/** Renders a link's children — a router `Link`, an `<a>` the caller built. */
export type RichLinkRenderer = (children: ReactNode) => ReactNode;

export interface RichTranslationOptions {
  values?: MessageValues;
  /** By link name: `<link>` reads `link`, `<link:terms>` reads `terms`. */
  links?: Readonly<Record<string, RichLinkRenderer>>;
}

function group(children: ReactNode[]): ReactNode {
  // Spread as arguments, not passed as an array: React wants no keys then.
  return createElement(Fragment, null, ...children);
}

/**
 * Render a message's text as React nodes. A text that does not parse — an
 * operator's text the validator would refuse — degrades to plain text, never
 * to markup. A link without a render function renders its text only.
 */
export function renderRichText(template: string, options: RichTranslationOptions = {}): ReactNode {
  const parsed = parseMessage(template);
  if (!parsed.ok) return formatPlain(template, options.values);
  return group(
    renderMessageNodes<ReactNode>(parsed.message.nodes, options.values, {
      text: (text) => text,
      strong: (children) => createElement('strong', null, ...children),
      em: (children) => createElement('em', null, ...children),
      link: (name, children) => {
        const render = options.links?.[name];
        return render === undefined ? group(children) : render(group(children));
      },
    }),
  );
}
