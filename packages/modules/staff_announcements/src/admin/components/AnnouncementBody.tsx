import { Fragment, type ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * An announcement's text as its author wrote it — **plain text with links**
 * (`specs/212-staff-announcements/` A-7, research R-15; `contracts/admin-ui.md`
 * §3.7).
 *
 * A blank line starts a paragraph, a single newline is a `<br>`, and an
 * `http://` or `https://` address becomes a link that opens in a new tab with
 * `rel="noopener noreferrer"` — unless it carries a user name or password
 * (`https://user:pass@host`), which stays text. Everything else — markup, `javascript:` or
 * `data:` addresses — is React text, so it is escaped and never interpreted.
 * No HTML is ever injected and no markdown is parsed.
 */

/** An address: the scheme is matched literally, so nothing but http(s) can become a link. */
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/gi;
/** Sentence punctuation an address ends before rather than with. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]+$/;

interface Token {
  kind: 'text' | 'link';
  value: string;
}

/** One line split into text and links. Exported for its tests. */
export function tokenizeLine(line: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  for (const match of line.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    let address = match[0];
    const trailing = TRAILING_PUNCTUATION.exec(address)?.[0] ?? '';
    address = address.slice(0, address.length - trailing.length);
    if (!isSafeAddress(address)) continue;
    if (start > last) tokens.push({ kind: 'text', value: line.slice(last, start) });
    tokens.push({ kind: 'link', value: address });
    last = start + address.length;
  }
  if (last < line.length) tokens.push({ kind: 'text', value: line.slice(last) });
  return tokens;
}

/** Parsed again, so only an absolute http(s) URL with a host is linked. */
function isSafeAddress(address: string): boolean {
  try {
    const url = new URL(address);
    // An address carrying credentials stays text: linking it would hand them on in a click (review B10).
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

export function AnnouncementBody(props: { text: string; className?: string }): ReactNode {
  const t = useTranslation('staff_announcements');
  const paragraphs = props.text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n+/)
    .map((paragraph) => paragraph.replace(/^\n+|\n+$/g, ''))
    .filter((paragraph) => paragraph.trim() !== '');

  return (
    <div className={`min-w-0 space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere] ${props.className ?? ''}`}>
      {paragraphs.map((paragraph, p) => (
        <p key={p}>
          {paragraph.split('\n').map((line, l) => (
            <Fragment key={l}>
              {l > 0 ? <br /> : null}
              {tokenizeLine(line).map((token, i) =>
                token.kind === 'link' ? (
                  <a
                    key={i}
                    href={token.value}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {token.value}
                    <span className="sr-only"> {t('body.newTab')}</span>
                  </a>
                ) : (
                  <Fragment key={i}>{token.value}</Fragment>
                ),
              )}
            </Fragment>
          ))}
        </p>
      ))}
    </div>
  );
}
