import type { InlineRichMark, InlineRichNode, InlineRichText } from '@endora-commerce/contracts';

/**
 * "Sanitised on save" for a consent text (`specs/196-newsletter-consents/`
 * FR-001, research R-1).
 *
 * A consent text is the `InlineRichText` grammar the page builder already
 * stores — one paragraph, no HTML — so the grammar is the whitelist and nothing
 * needs sanitising at render time. What this narrows further is presentation:
 * a consent is wording a person agrees to, so it keeps its words, line breaks,
 * bold, italic and links, and loses inline icons and emphasis. A link whose
 * target is not `http(s)://…`, `mailto:…` or a same-origin path loses its mark
 * and keeps its text.
 *
 * The normalised document is what is stored, and therefore what is shown and
 * what a consent record snapshots. Answers `null` for a document with no
 * visible text, which a caller refuses.
 */
export function normaliseConsentText(input: InlineRichText): InlineRichText | null {
  const paragraph = input.content[0];
  const nodes: InlineRichNode[] = [];
  for (const node of paragraph?.content ?? []) {
    if (node.type === 'text') {
      const marks = normaliseMarks(node.marks);
      nodes.push(marks.length > 0 ? { type: 'text', text: node.text, marks } : { type: 'text', text: node.text });
    } else if (node.type === 'hardBreak') {
      nodes.push({ type: 'hardBreak' });
    }
    // `inlineIcon` and any node the grammar adds later: presentation, dropped.
  }
  if (!nodes.some((node) => node.type === 'text' && node.text.trim().length > 0)) return null;
  return { type: 'doc', content: [{ type: 'paragraph', content: nodes }] };
}

function normaliseMarks(marks: readonly InlineRichMark[] | undefined): InlineRichMark[] {
  const kept: InlineRichMark[] = [];
  for (const mark of marks ?? []) {
    if (mark.type === 'bold' || mark.type === 'italic') {
      kept.push({ type: mark.type });
    } else if (mark.type === 'link' && isSafeHref(mark.attrs.href)) {
      const target = mark.attrs.target;
      kept.push({ type: 'link', attrs: target === undefined ? { href: mark.attrs.href } : { href: mark.attrs.href, target } });
    }
    // `emphasis` and an unsafe link: dropped.
  }
  return kept;
}

/** `https://…`, `http://…`, `mailto:…` or a path on this origin (`/…`, never `//…`). */
function isSafeHref(href: string): boolean {
  if (/^https?:\/\/[^\s]/i.test(href)) return true;
  if (/^mailto:[^\s]/i.test(href)) return true;
  return href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\');
}
