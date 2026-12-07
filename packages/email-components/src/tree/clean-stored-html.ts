// Pure, React-free: the builders' save paths in the backend import it.

import { sanitizeEmailHtml } from '../render/sanitize-email-html.js';

const RICH_TEXT = 'transactional_emails.EmailRichText';
const FOOTER_LEGAL = 'transactional_emails.EmailFooterLegal';

function cleanNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(cleanNode);
  if (!node || typeof node !== 'object') return node;
  const obj = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) out[key] = cleanNode(value);

  const props = out['props'];
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    const p = props as Record<string, unknown>;
    if (obj['type'] === RICH_TEXT && typeof p['html'] === 'string') {
      out['props'] = { ...p, html: sanitizeEmailHtml(p['html']) };
    } else if (obj['type'] === FOOTER_LEGAL && typeof p['text'] === 'string') {
      out['props'] = { ...p, text: sanitizeEmailHtml(p['text']) };
    }
  }
  return out;
}

/**
 * A copy of e-mail builder content with every rich-text block's `html` and
 * every footer block's `text` in the form the sent e-mail renders: through
 * the e-mail sanitizer. Accepts a single tree, a language envelope or an
 * automation's step list — any value, walked whole, so blocks nested in zones,
 * slots or sections are reached. The footer text keeps its line breaks as
 * typed; the renderer turns them into `<br />` when it writes the e-mail.
 * Running it again on its own output changes nothing.
 */
export function cleanEmailBuilderContent<T>(value: T): T {
  return cleanNode(value) as T;
}
