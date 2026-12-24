import type { FilterLandingPageRedirectConfirmationDetails, RuleAtSource, RuleAtSourceItem, UrlRedirectRuleReadPort } from '@endora-commerce/contracts';
import type { LandingChannel } from './landing-page-admin.service.js';
import { landingLogicalPath, landingStorefrontPath, sameLanguage } from './landing-page-addresses.js';

/**
 * `specs/218-filter-landing-pages/` T073 (FR-031, research R-10) — the redirect-shadow check of a
 * landing page save: the addresses the save gives the page that it did not have, and the URL
 * redirects rules that already start at them, read through `url_redirects`' published
 * `urlRedirectRuleReadPort.rulesAtSources`.
 *
 * The manifest declares the port `degrades-without`: presence is decided first, and while URL
 * redirects is absent the port is **not resolved**, nothing is asked and nothing is reported, as if
 * it were never installed (Constitution XVII). There is no `catch` around the call: a failing read
 * fails the save rather than silently dropping a confirmation the operator was promised. The check
 * is a read before the save's Command, so a rule created between the two is not reported, which is
 * acceptable for a confirmation.
 *
 * Rules that target the page itself are left out: an automatic rule from one of the page's former
 * addresses pointing back at it is the expected case when an address is taken back.
 */

export const LANDING_REDIRECT_ENTITY_TYPE = 'filter_landing_page';

/**
 * How the check reaches `url_redirects`: `isPresent` is `effectiveState.isPresent('url_redirects')`,
 * and `port` resolves the port per use — called only after `isPresent()` answered `true`.
 */
export interface LandingRedirectShadowSource {
  isPresent(): boolean;
  port(): Pick<UrlRedirectRuleReadPort, 'rulesAtSources'>;
}

/** One address the save gives the page: its language (the channel's spelling) and both paths. */
export interface NewLandingAddress {
  readonly languageCode: string;
  /** `/c/<category key>/<slug>` — what `rulesAtSources` is asked with. */
  readonly logicalPath: string;
  /** The storefront path under the language's prefix — what the operator is shown. */
  readonly path: string;
}

/** One rule at a new address: the `428`'s `details.shadows[]` entry. */
export type LandingRedirectShadow = FilterLandingPageRedirectConfirmationDetails['shadows'][number];

/** A version as the check reads it. */
export interface LandingVersionSlug {
  readonly languageCode: string;
  readonly slug: string;
}

/**
 * The addresses `requested` gives the page that `stored` did not (`null` for a new page): per
 * version in a language of the channel its category has a path in, its address, unless the stored
 * version of that language had the same one. Whether the page is active or served is not
 * considered: the address is the page's whenever it is served, so a rule at it is reported now.
 */
export function newlyLiveLandingAddresses(
  channel: LandingChannel,
  categoryPaths: ReadonlyMap<string, string> | null,
  requested: readonly LandingVersionSlug[],
  stored: readonly LandingVersionSlug[] | null,
): NewLandingAddress[] {
  if (categoryPaths === null) return [];
  const out: NewLandingAddress[] = [];
  for (const version of requested) {
    const languageCode = channel.languages.find((offered) => sameLanguage(offered, version.languageCode));
    const categoryPath = languageCode === undefined ? undefined : categoryPaths.get(languageCode);
    if (languageCode === undefined || categoryPath === undefined) continue;
    const slug = version.slug.normalize('NFC').toLowerCase();
    const before = stored?.find((entry) => sameLanguage(entry.languageCode, languageCode));
    if (before !== undefined && before.slug.normalize('NFC').toLowerCase() === slug) continue;
    out.push({ languageCode, logicalPath: landingLogicalPath(categoryPath, slug), path: landingStorefrontPath(categoryPath, slug, languageCode, channel) });
  }
  return out;
}

/**
 * The rules at `addresses` on the channel, one entry per (address, rule) in the order given, leaving
 * out those that target the page `exceptPageId`. With URL redirects absent, or no address, `[]` and
 * no port resolved.
 */
export async function landingRedirectShadows(
  source: LandingRedirectShadowSource | undefined,
  channelId: string,
  exceptPageId: string | null,
  addresses: readonly NewLandingAddress[],
): Promise<LandingRedirectShadow[]> {
  if (source === undefined || addresses.length === 0 || !source.isPresent()) return [];
  const items = addresses.map((address) => ({ languageCode: address.languageCode, logicalPath: address.logicalPath }));
  const port = source.port();
  const answers: RuleAtSource[][] =
    exceptPageId === null
      ? await port.rulesAtSources(channelId, items)
      : await port.rulesAtSources(channelId, items, { entityType: LANDING_REDIRECT_ENTITY_TYPE, entityId: exceptPageId });
  return addresses.flatMap((address, index) =>
    (answers[index] ?? []).map((rule) => ({ languageCode: address.languageCode, path: address.path, ruleId: rule.ruleId, applies: rule.applies })),
  );
}

/** The shadows whose rule the operator has not accepted. */
export function unacceptedShadows(shadows: readonly LandingRedirectShadow[], accepted: readonly string[]): LandingRedirectShadow[] {
  const ids = new Set(accepted.map((id) => id.toLowerCase()));
  return shadows.filter((shadow) => !ids.has(shadow.ruleId.toLowerCase()));
}

/** One address an import row gives its page, as {@link importRedirectShadows} asks about it. */
export interface ImportRowAddress {
  readonly line: number;
  readonly channelId: string;
  /** The stored page the row belongs to; `null` for a page the file creates, which no rule can lead to yet. */
  readonly pageId: string | null;
  readonly languageCode: string;
  readonly logicalPath: string;
}

/**
 * The most addresses one `rulesAtSources` call asks about: the port looks the paths up in one `$in`,
 * and Postgres takes at most 65 535 parameters in a statement. Catalog's categories file uses the
 * same bound.
 */
export const RULES_AT_SOURCES_CHUNK = 1_000;

/**
 * The landing pages file's `shadows_redirect` (`contracts/csv-format.md` §3): per line, the rules at
 * the address the row gives its page. One read for the file — a `rulesAtSources` call per channel
 * (the port is scoped to one), of at most {@link RULES_AT_SOURCES_CHUNK} distinct addresses. The port
 * leaves out one target per call, and a file writes many pages, so the first read leaves none out;
 * a stored page that has a rule at its address is then asked about again with itself left out, as
 * the editor asks ({@link landingRedirectShadows}): a rule that leads to the row's own page — its
 * automatic rule from a former address, when the file sets that address back — is not reported.
 * Lines with no rule are absent. With URL redirects absent, or nothing to ask, the port is not
 * resolved.
 */
export async function importRedirectShadows(
  source: LandingRedirectShadowSource | undefined,
  addresses: readonly ImportRowAddress[],
): Promise<Map<number, RuleAtSource[]>> {
  const found = new Map<number, RuleAtSource[]>();
  if (source === undefined || addresses.length === 0 || !source.isPresent()) return found;
  const itemKey = (address: ImportRowAddress): string => `${address.languageCode.toLowerCase()}\u0000${address.logicalPath}`;
  const byChannel = new Map<string, Map<string, RuleAtSourceItem>>();
  for (const address of addresses) {
    const items = byChannel.get(address.channelId) ?? new Map<string, RuleAtSourceItem>();
    if (!items.has(itemKey(address))) items.set(itemKey(address), { languageCode: address.languageCode, logicalPath: address.logicalPath });
    byChannel.set(address.channelId, items);
  }
  const port = source.port();
  const answered = new Map<string, RuleAtSource[]>();
  for (const [channelId, items] of byChannel) {
    const entries = [...items];
    for (let start = 0; start < entries.length; start += RULES_AT_SOURCES_CHUNK) {
      const chunk = entries.slice(start, start + RULES_AT_SOURCES_CHUNK);
      const answers = await port.rulesAtSources(channelId, chunk.map(([, item]) => item));
      chunk.forEach(([key], index) => answered.set(`${channelId}\u0000${key}`, answers[index] ?? []));
    }
  }
  const again = new Map<string, ImportRowAddress[]>();
  for (const address of addresses) {
    const rules = answered.get(`${address.channelId}\u0000${itemKey(address)}`) ?? [];
    if (rules.length === 0) continue;
    if (address.pageId === null) found.set(address.line, rules);
    else again.set(`${address.channelId}\u0000${address.pageId}`, [...(again.get(`${address.channelId}\u0000${address.pageId}`) ?? []), address]);
  }
  for (const own of again.values()) {
    const { channelId, pageId } = own[0]!;
    const except = { entityType: LANDING_REDIRECT_ENTITY_TYPE, entityId: pageId! };
    for (let start = 0; start < own.length; start += RULES_AT_SOURCES_CHUNK) {
      const chunk = own.slice(start, start + RULES_AT_SOURCES_CHUNK);
      const answers = await port.rulesAtSources(channelId, chunk.map((address) => ({ languageCode: address.languageCode, logicalPath: address.logicalPath })), except);
      chunk.forEach((address, index) => {
        const rules = answers[index] ?? [];
        if (rules.length > 0) found.set(address.line, rules);
      });
    }
  }
  return new Map([...found].sort(([left], [right]) => left - right));
}
