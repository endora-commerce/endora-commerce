import type { SitemapCandidate, UrlRedirectMapPort } from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/**
 * The backend sitemap's redirect filter — `specs/213-url-redirects/` FR-038, research R-11.
 *
 * An address a **public** URL redirect rule in force on the channel would redirect is not listed:
 * one batched `urlRedirectMapPort.redirectSources` question per generation, answered in booleans.
 * A live page that is a lazy rule's source stays listed (ruling R2) — the port reads the public
 * map alone, so it answers `false` there.
 *
 * `url_redirects` is an independent switch (ruling OQ-1) and this edge is `degrades-without`:
 * presence is asked **first**, and only a present module's port is called. With the module absent
 * nothing redirects, so nothing is omitted. A refusal from a port that turned absent between the two
 * questions reaches the caller as it is; rules that cannot be read are a
 * {@link SitemapRedirectsUnreadableError}, never "nothing redirects": a sitemap must not list an
 * address that redirects, so the caller builds nothing and keeps what it has.
 */

/** The URL redirect rules could not be read. The message is shown to an operator; the cause is logged. */
export class SitemapRedirectsUnreadableError extends Error {
  override readonly name = 'SitemapRedirectsUnreadableError';
  constructor(cause: unknown) {
    super('The URL redirect rules could not be read.', { cause });
  }
}

/** An entry the filter decides on: what it is, as the storefront would parse its address. */
export interface SitemapRedirectFilterEntry {
  readonly address: SitemapCandidate;
}

export type SitemapRedirectFilter = <T extends SitemapRedirectFilterEntry>(
  salesChannelId: string,
  entries: readonly T[],
) => Promise<T[]>;

export interface SitemapRedirectFilterDeps {
  /** `effectiveState.isPresent('url_redirects')`, asked before the port is touched. */
  readonly isPresent: () => boolean;
  /** Resolved per call (`lazyPort`), and only after {@link isPresent} answered true. */
  readonly redirects: Pick<UrlRedirectMapPort, 'redirectSources'>;
}

/** The filter of an instance without URL redirects: every address is listed. */
export const listEveryAddress: SitemapRedirectFilter = async (_salesChannelId, entries) => [...entries];

export function createSitemapRedirectFilter(deps: SitemapRedirectFilterDeps): SitemapRedirectFilter {
  return async (salesChannelId, entries) => {
    if (!deps.isPresent()) return [...entries];
    if (entries.length === 0) return [];
    let redirected: readonly boolean[];
    try {
      redirected = await deps.redirects.redirectSources(
        salesChannelId,
        entries.map((entry) => entry.address),
      );
    } catch (error) {
      rethrowIfModuleDisabled(error);
      throw new SitemapRedirectsUnreadableError(error);
    }
    return entries.filter((_entry, index) => redirected[index] !== true);
  };
}
