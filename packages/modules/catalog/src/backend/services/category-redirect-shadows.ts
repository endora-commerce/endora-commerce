import {
  categoryLogicalPath,
  categoryPath,
  sameLanguage,
  type CategoryUrlKeyShadowsRedirectDetails,
  type CategoryUrlKeyWriteOutcome,
  type RuleAtSource,
  type RuleAtSourceItem,
  type UrlRedirectRuleReadPort,
} from '@endora-commerce/contracts';
import { liveCategoryKeysAt } from './category-storefront-paths.js';
import type { CategoryKeyChannel } from './category-url-key.service.js';
import type { KeyRowLike } from './url-key.service.js';

/**
 * Feature 214 (T064; ruling OQ-4a, research R-19, `contracts/ports-and-events.md` §8) — the
 * redirect-shadow check: which addresses a category key write makes **newly live**, and which URL
 * redirects rules already sit at them.
 *
 * Catalog asks `url_redirects` through its published `urlRedirectRuleReadPort.rulesAtSources`, which
 * the manifest declares `degrades-without`: presence is decided first, and while the module is
 * absent the port is **not resolved**, nothing is asked and nothing is reported — as if it were
 * never installed (Constitution XVII). There is no `catch` around the call
 * (`check:port-catches`): a failing read fails the save rather than silently dropping a warning the
 * operator was promised.
 *
 * The check is a pre-flight read before the write's Command — the port call is its own unit of work
 * (composition item 2a.7), so a rule created between the check and the commit is not reported,
 * which is acceptable for a warning. Its three callers are the admin create and update (a `409` the
 * operator confirms), the command port's `setUrlKeys` and the categories file (warnings).
 */

/** One shadowed address: `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`'s `details.shadows[]` entry. */
export type CategoryRedirectShadow = CategoryUrlKeyShadowsRedirectDetails['shadows'][number];

/**
 * How the check reaches `url_redirects`: `isPresent` is `effectiveState.isPresent('url_redirects')`,
 * and `port` resolves the port per use — called only after `isPresent()` answered `true`.
 */
export interface RedirectShadowSource {
  isPresent(): boolean;
  port(): Pick<UrlRedirectRuleReadPort, 'rulesAtSources'>;
}

/** A category's keys at one moment: the Global key and its own Channel and Channel × language rows. */
export interface CategoryKeySnapshotLike {
  readonly slug: string;
  readonly rows: readonly KeyRowLike[];
}

/** An address the write makes live: the (channel, language), the key, and its paths. */
export interface NewlyLiveCategoryAddress {
  channelId: string;
  /** What the operator is shown for the channel. */
  channelCode: string;
  languageCode: string;
  key: string;
  /**
   * `/c/<key>` — what `rulesAtSources` is asked with. The port compares a language rule with it and
   * a language-neutral rule with the browser path it composes from it in `languageCode` (`path`
   * below), as the request-time matcher does (url_redirects PR #2890).
   */
  logicalPath: string;
  /**
   * The storefront path under the language's prefix (`/en/c/<key>`) — what the operator is shown, and
   * the path a language-neutral rule must sit at to shadow this address.
   */
  path: string;
}

/**
 * The addresses that become live through a write: for every channel and each of its languages,
 * the keys that are a live address of the category after the write and were not before — its
 * effective key, its Channel key or its Global key at (C, L), the keys resolve steps 1–2 serve
 * (`liveCategoryKeysAt`). `before` is `null` for a new category. A key that stays is not listed,
 * so a save that changes no key asks nothing.
 *
 * The category's reachability (an inactive category or ancestor) is not considered: the keys are
 * its addresses whenever it is reachable, so a rule at one is reported now rather than missed.
 */
export function newlyLiveCategoryAddresses(
  before: CategoryKeySnapshotLike | null,
  after: CategoryKeySnapshotLike,
  channels: Iterable<CategoryKeyChannel>,
): NewlyLiveCategoryAddress[] {
  const out: NewlyLiveCategoryAddress[] = [];
  for (const channel of channels) {
    for (const languageCode of channel.languages) {
      const was = before === null ? new Set<string>() : liveCategoryKeysAt(before.rows, before.slug, channel.id, languageCode);
      for (const key of liveCategoryKeysAt(after.rows, after.slug, channel.id, languageCode)) {
        if (was.has(key)) continue;
        out.push({
          channelId: channel.id,
          channelCode: channel.code,
          languageCode,
          key,
          logicalPath: categoryLogicalPath(key),
          path: categoryPath({ key, languageCode, channel }),
        });
      }
    }
  }
  return out;
}

/**
 * The most addresses one `rulesAtSources` call asks about. The port looks the paths up in one `$in`,
 * and Postgres takes at most 65,535 parameters in a statement; a categories file can make far more
 * addresses live on one channel (rows × languages). The same bound as `url_redirects`' own
 * `classifyPaths` chunks.
 */
export const RULES_AT_SOURCES_CHUNK = 1_000;

/**
 * Per address given, in order, the rules at it: per channel, the distinct addresses of that channel
 * asked in calls of at most {@link RULES_AT_SOURCES_CHUNK}, leaving out the rules that target `exceptCategoryId` (an
 * automatic rule pointing back at the category is the expected dormant case, 213 R-8). With
 * `url_redirects` absent the port is not resolved and every answer is `[]`.
 *
 * `exceptCategoryId` `null` leaves no rule out: the categories file asks once per channel for every
 * category it writes, and the port takes one target to leave out per call.
 */
export async function rulesAtCategoryAddresses(
  source: RedirectShadowSource,
  exceptCategoryId: string | null,
  addresses: readonly NewlyLiveCategoryAddress[],
): Promise<RuleAtSource[][]> {
  if (!source.isPresent() || addresses.length === 0) return addresses.map(() => []);
  const byChannel = new Map<string, Map<string, RuleAtSourceItem>>();
  const itemKey = (address: NewlyLiveCategoryAddress) => `${address.languageCode}\u0000${address.logicalPath}`;
  for (const address of addresses) {
    const items = byChannel.get(address.channelId) ?? new Map<string, RuleAtSourceItem>();
    items.set(itemKey(address), { languageCode: address.languageCode, logicalPath: address.logicalPath });
    byChannel.set(address.channelId, items);
  }
  const port = source.port();
  const except = exceptCategoryId === null ? undefined : { entityType: 'category', entityId: exceptCategoryId };
  const answered = new Map<string, RuleAtSource[]>();
  for (const [channelId, items] of byChannel) {
    const entries = [...items];
    for (let start = 0; start < entries.length; start += RULES_AT_SOURCES_CHUNK) {
      const chunk = entries.slice(start, start + RULES_AT_SOURCES_CHUNK);
      const list = chunk.map(([, item]) => item);
      const answers = except === undefined ? await port.rulesAtSources(channelId, list) : await port.rulesAtSources(channelId, list, except);
      chunk.forEach(([key], index) => answered.set(`${channelId}\u0000${key}`, answers[index] ?? []));
    }
  }
  return addresses.map((address) => answered.get(`${address.channelId}\u0000${itemKey(address)}`) ?? []);
}

/**
 * The shadowed addresses among `addresses`: one entry per (address, rule), in the order of
 * `addresses` ({@link rulesAtCategoryAddresses}). With `url_redirects` absent, `[]`.
 */
export async function findRedirectShadows(
  source: RedirectShadowSource,
  exceptCategoryId: string | null,
  addresses: readonly NewlyLiveCategoryAddress[],
): Promise<CategoryRedirectShadow[]> {
  const rules = await rulesAtCategoryAddresses(source, exceptCategoryId, addresses);
  return addresses.flatMap((address, index) =>
    (rules[index] ?? []).map((rule) => ({
      channelId: address.channelId,
      channelCode: address.channelCode,
      languageCode: address.languageCode,
      key: address.key,
      path: address.path,
      ruleId: rule.ruleId,
      applies: rule.applies,
    })),
  );
}

/**
 * Whether a key write at (`channelId`, `languageCode`) — `null` channel the Global key, `null`
 * language the Channel key — is what put `key` live at a shadowed (channel, language).
 */
export function writeCovers(
  write: { channelId: string | null; languageCode: string | null; key: string | null },
  shadow: Pick<CategoryRedirectShadow, 'channelId' | 'languageCode' | 'key'>,
): boolean {
  if (write.key === null || write.key !== shadow.key) return false;
  if (write.channelId === null) return true;
  if (write.channelId !== shadow.channelId) return false;
  return write.languageCode === null || (shadow.languageCode !== null && sameLanguage(write.languageCode, shadow.languageCode));
}

/**
 * `setUrlKeys`' outcomes with their redirect-shadow warnings (ruling OQ-4a, `ports-and-events.md`
 * §2): a written key whose address is a rule's source carries one `shadows_redirect` warning per
 * rule. A key not written carries none.
 */
export function withShadowWarnings(
  outcomes: readonly CategoryUrlKeyWriteOutcome[],
  shadows: readonly CategoryRedirectShadow[],
): CategoryUrlKeyWriteOutcome[] {
  if (shadows.length === 0) return [...outcomes];
  return outcomes.map((outcome) => {
    if (!outcome.written) return outcome;
    const rules = new Map<string, CategoryRedirectShadow['applies']>();
    for (const shadow of shadows) if (writeCovers(outcome, shadow)) rules.set(shadow.ruleId, shadow.applies);
    if (rules.size === 0) return outcome;
    return {
      ...outcome,
      warnings: [...rules].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([ruleId, applies]) => ({ kind: 'shadows_redirect' as const, ruleId, applies })),
    };
  });
}

/**
 * What an audit entry records of the shadows the operator confirmed (data-model §6,
 * `after.confirmedRedirectShadows`): each key once, with the rules it shadows.
 */
export function confirmedShadowsRecord(shadows: readonly CategoryRedirectShadow[]): Array<{ key: string; ruleIds: string[] }> {
  const byKey = new Map<string, Set<string>>();
  for (const shadow of shadows) byKey.set(shadow.key, (byKey.get(shadow.key) ?? new Set()).add(shadow.ruleId));
  return [...byKey].map(([key, ruleIds]) => ({ key, ruleIds: [...ruleIds].sort() }));
}
