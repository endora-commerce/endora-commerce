import { Fragment, type ReactNode } from 'react';
import { parseMessage, renderMessageNodes, type MessageValues } from '@endora-commerce/contracts';

/**
 * A message rendered as an operator's reader sees it: `<b>` bold, `<i>`
 * emphasis, a link underlined (its address is the calling code's, never the
 * message's, so the preview has none to follow). React elements only — never
 * HTML (FR-034, FR-039).
 *
 * **Seam — WP-5 (#2421).** `@endora-commerce/admin-kit` gains `tRich`, the
 * admin's React adapter over the same `renderMessageNodes`
 * (`contracts/message-format.md` § 6). It resolves a *key*; this previews a
 * *draft*, which has no key yet, so it walks the shared renderer directly.
 * When the kit publishes a node-level adapter, this component becomes a call
 * to it.
 *
 * A draft that does not parse is shown as typed: the findings beside it say
 * why it cannot be saved.
 */
export function MessagePreview({ text, values }: { text: string; values: MessageValues }): ReactNode {
  const parsed = parseMessage(text, { mode: 'override' });
  if (!parsed.ok) return text;
  let index = 0;
  const key = (): number => (index += 1);
  return renderMessageNodes<ReactNode>(parsed.message.nodes, values, {
    text: (value) => <Fragment key={key()}>{value}</Fragment>,
    strong: (children) => <strong key={key()}>{children}</strong>,
    em: (children) => <em key={key()}>{children}</em>,
    link: (_name, children) => <u key={key()}>{children}</u>,
  });
}
