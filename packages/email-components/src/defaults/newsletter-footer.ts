import { renderDirectives } from '../directives/directive-engine.js';
import { isPolishLocale } from '../render/order-labels.js';
import type { PuckDataTree } from '../schema/envelope.js';
import { DEFAULT_FOOTER_TEXT, LAYOUT_TEXT_KEYS, type EmailLayoutTexts } from './layout-texts.js';

/**
 * What sets a newsletter e-mail's footer apart from a transactional one's. The
 * newsletter's sending and the editor's preview both take it from here, so the
 * preview reads as the sent e-mail does.
 */

/** The `core` bundle key of each text of a newsletter's default footer (issue #2520). */
export const NEWSLETTER_LAYOUT_TEXT_KEYS = {
  footerReason: 'emailComponents.newsletterFooter.reason',
  footerUnsubscribe: LAYOUT_TEXT_KEYS.footerUnsubscribe,
} as const;

/** The bundle's English and Polish: the last answer, for a caller that cannot reach it. */
const FOOTER_REASON = {
  en: 'You receive this e-mail because this address is subscribed to our newsletter.',
  pl: 'Otrzymujesz tę wiadomość, bo zapisano ten adres do naszego newslettera.',
};

/**
 * The default footer's texts in a newsletter e-mail written in `language`; the ones the caller
 * resolved from the bundle win.
 */
export function newsletterLayoutTexts(
  language: string | null | undefined,
  resolved: EmailLayoutTexts = {},
): EmailLayoutTexts {
  return { footerReason: FOOTER_REASON[isPolishLocale(language ?? undefined) ? 'pl' : 'en'], ...resolved };
}

/**
 * `content` with a line that says why the e-mail arrives and holds the
 * unsubscribe link, for a composition whose author left the link out (FR-029).
 */
function withUnsubscribeLine(content: PuckDataTree): PuckDataTree {
  const nodes = Array.isArray(content.content) ? content.content : [];
  return {
    ...content,
    content: [
      ...nodes,
      {
        type: 'transactional_emails.EmailFooterLegal',
        props: { id: 'newsletter-unsubscribe', text: DEFAULT_FOOTER_TEXT, align: 'center' },
      },
    ],
  };
}

/**
 * `render(content)`, and once more with the unsubscribe line when the address is
 * not in what came out. Looked for in the finished part, not in the tree: a link
 * inside an `{{if}}` that did not hold, or in an embedded block that is gone,
 * reaches nobody.
 */
export function renderWithUnsubscribeLink(
  content: PuckDataTree,
  unsubscribeUrl: string,
  render: (content: PuckDataTree) => string,
  { escape = false }: { escape?: boolean } = {},
): string {
  const out = render(content);
  const link = renderDirectives('{{var url}}', { url: unsubscribeUrl }, { escape });
  return out.includes(link) ? out : render(withUnsubscribeLine(content));
}
