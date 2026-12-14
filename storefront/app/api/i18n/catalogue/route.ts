/**
 * The storefront's shipped message catalogue, for the backend's translation editor (spec 206,
 * `contracts/http-api.md` § Storefront app, `research.md` § R7.2).
 *
 * `_i18n` pulls this from `STOREFRONT_BASE_URL` so the operator's editor lists the keys this
 * deployment's storefront actually has — a theme's own namespaces included — and checks an
 * override against the text it replaces. The running storefront is the only source that is always
 * right for the instance.
 *
 * Public, with no secret: every entry already ships in the client bundle. The answer changes only
 * with a new build, so it carries a content hash as its `ETag` and a matching `If-None-Match` is
 * answered `304` with no body.
 */

import { createHash } from 'node:crypto';
import type { StorefrontCatalogueResponse } from '@endora-commerce/contracts';
import { MESSAGES } from '../../../../lib/i18n/messages';

let answer: { body: string; etag: string } | null = null;

/** Keys in sorted order at every level, so the hash follows the content and not its order. */
function canonical(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonical(record[key])]),
  );
}

function catalogue(): { body: string; etag: string } {
  if (answer === null) {
    const hash = createHash('sha256').update(JSON.stringify(canonical(MESSAGES))).digest('hex');
    const payload: StorefrontCatalogueResponse = { hash, locales: MESSAGES };
    answer = { body: JSON.stringify(payload), etag: `"${hash}"` };
  }
  return answer;
}

/** RFC 9110 § 13.1.2: `*`, or any listed tag, compared weakly. */
function matches(ifNoneMatch: string | null, etag: string): boolean {
  if (ifNoneMatch === null) return false;
  return ifNoneMatch
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => tag === '*' || tag.replace(/^W\//, '') === etag);
}

export function GET(request: Request): Response {
  const { body, etag } = catalogue();
  const headers = { ETag: etag, 'Cache-Control': 'public, no-cache' };
  if (matches(request.headers.get('if-none-match'), etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Type': 'application/json' } });
}
