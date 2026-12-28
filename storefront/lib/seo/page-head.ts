import { resolvePageHead, type PageHeadInput } from '@endora-commerce/contracts';
import { pairedAlternates } from './paired-alternates';

/**
 * `specs/220-page-robots-canonical/contracts/storefront-head.md` — a route's `robots` and
 * `alternates` from `resolvePageHead`, the one resolver of `page-head-resolution.md`.
 *
 * - `robots` is present only when the head restricts (FR-010): absent, the page leaves the layout's
 *   robots alone exactly as it does today. `noindex` is written as `{ index: false, follow }`, P's
 *   `nofollow` alone as `{ follow: false }` — never an `index` or a bare `follow` token of the page's
 *   own beside the channel's default robots, which the layout renders as a separate element and the
 *   middleware as a header (layer D, FR-014), so a crawler applies the most restrictive of them.
 * - `alternates.canonical` is always present, `null` when the head has no canonical (a page-level
 *   `noindex`). The route still names `alternates: { canonical: … }` in its own literal, which is
 *   what `check:storefront-indexability` reads.
 * - `alternates.languages` is present only when the head has alternates, and is the route's own
 *   object when nothing was excluded, so a page with no directive renders today's head (SC-002).
 *   Issue #3208 — and only when they pair two languages or more: a page left with one language, an
 *   excluded version's included, names none, as its sitemap entry names none (`paired-alternates.ts`).
 */
export type PageHeadRobotsMetadata = { readonly index: false; readonly follow: boolean } | { readonly follow: false };

export interface PageHeadMetadata {
  readonly robots?: PageHeadRobotsMetadata;
  readonly alternates: { readonly canonical: string | null; readonly languages?: Readonly<Record<string, string>> };
}

/** S: the state's own canonical and alternates, as a route holds them (`undefined` = none). */
export interface PageHeadOwn {
  readonly canonical: string;
  readonly languages?: Readonly<Record<string, string>> | undefined;
}

export function pageHeadMetadata(own: PageHeadOwn, input: Omit<PageHeadInput, 'own'>): PageHeadMetadata {
  const head = resolvePageHead({
    ...input,
    own: own.languages === undefined ? { canonical: own.canonical } : { canonical: own.canonical, languages: own.languages },
  });
  const languages = pairedAlternates(head.languages);
  const alternates = { canonical: head.canonical, ...(languages !== undefined ? { languages } : {}) };
  if (head.robots === null) return { alternates };
  const robots: PageHeadRobotsMetadata = head.robots.index ? { follow: false } : { index: false, follow: head.robots.follow };
  return { robots, alternates };
}
