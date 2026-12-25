import type { EntityManager } from '@mikro-orm/postgresql';
import {
  channelUrlLanguages,
  storefrontPagePath,
  type ChannelUrlFacts,
  type RuleAtSource,
  type RuleAtSourceItem,
} from '@endora-commerce/contracts';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { pagesAtSource, sourceKey } from './source-page.js';

/**
 * `urlRedirectRuleReadPort.rulesAtSources` (issue #2682, `contracts/events-and-ports.md` §2) —
 * the `LAZY_RULE_OVER_LIVE_PAGE` matching read the other way round: given addresses an owner is
 * about to make live, which redirect rules already sit at them.
 *
 * A rule answers an item when it is enabled, matches **exactly**, is not bound to a query (a
 * `match` rule fires only with its query, never on the bare address), is on the channel or on all
 * channels, and is in the item's language or language-neutral (an item with no language is
 * answered by language-neutral rules only). Paths are compared as the compiled map compares them:
 * normalised, and case-folded unless the channel is case-sensitive. A rule targeting
 * `exceptTarget` is left out — the owner's own entity moving to the address is not a shadow.
 *
 * Which page a rule is on is {@link pagesAtSource}'s answer, the compile's and the validator's too:
 * each rule is compared with the path it is matched against at request time. A language rule
 * meets the **logical** path (`/c/akku`; the storefront strips the language prefix first). A
 * language-neutral rule meets the **browser** path — the item's page in its language as
 * `storefrontPagePath` composes it (`/en/c/akku` where English sits under `/en`, `/c/akku` for an
 * unprefixed default language) — or the logical path as given for an item with no language. An
 * item in a language the channel does not serve has no browser path there: language rules only.
 */

/** The columns of a stored rule this read looks at. */
export interface RuleAtSourceRow {
  readonly id: string;
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: 'exact' | 'prefix' | 'pattern';
  readonly sourcePath: string;
  readonly sourcePathFolded: string;
  readonly queryHandling: 'ignore' | 'pass' | 'match';
  readonly sourceQuery: unknown;
  readonly enabled: boolean;
  readonly applies: 'always' | 'if_not_found';
  readonly targetEntityType: string | null;
  readonly targetEntityId: string | null;
}

export interface RulesAtSourcesChannel {
  readonly salesChannelId: string;
  readonly caseSensitive: boolean;
  /** Where the channel serves each language; `null` for a channel not found — language rules only, then, for an item with a language. */
  readonly urlFacts: ChannelUrlFacts | null;
}

/** An item's two keys, normalised (folded unless `caseSensitive`): what language rules and language-neutral rules meet. */
interface ItemKeys {
  readonly logical: string | null;
  readonly browser: string | null;
}

function itemKeys(item: RuleAtSourceItem, caseSensitive: boolean, urlFacts: ChannelUrlFacts | null): ItemKeys {
  const logical = sourceKey(item.logicalPath, caseSensitive);
  if (logical === null) return { logical: null, browser: null };
  if (item.languageCode === null) return { logical, browser: logical };
  const wanted = item.languageCode.toLowerCase();
  const served = urlFacts !== null && channelUrlLanguages(urlFacts).some((l) => l.languageCode.toLowerCase() === wanted);
  if (!served) return { logical, browser: null };
  return { logical, browser: sourceKey(storefrontPagePath({ path: logical, languageCode: item.languageCode, channel: urlFacts }), caseSensitive) };
}

/** The match over rows already read; one list per item, in the order asked, each ordered by rule id. */
export function matchRulesAtSources(
  rows: readonly RuleAtSourceRow[],
  channel: RulesAtSourcesChannel,
  items: readonly RuleAtSourceItem[],
  exceptTarget?: { readonly entityType: string; readonly entityId: string },
): RuleAtSource[][] {
  const candidates = rows
    .filter(
      (row) =>
        row.enabled &&
        row.matchType === 'exact' &&
        row.queryHandling !== 'match' &&
        (row.salesChannelId === null || row.salesChannelId === channel.salesChannelId) &&
        !(exceptTarget !== undefined && row.targetEntityType === exceptTarget.entityType && row.targetEntityId === exceptTarget.entityId),
    )
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const pages = new Map(candidates.map((row) => [row.id, pagesAtSource(row, channel.urlFacts, channel.caseSensitive).served]));
  return items.map((item) => {
    const logical = sourceKey(item.logicalPath, channel.caseSensitive);
    if (logical === null) return [];
    const language = item.languageCode === null ? null : item.languageCode.toLowerCase();
    return candidates
      .filter((row) => {
        // An item with no language is a raw address: the rules without a language at it.
        if (language === null) return row.languageCode === null && sourceKey(row.sourcePath, channel.caseSensitive) === logical;
        const page = pages.get(row.id) ?? null;
        return page !== null && page.languageCode.toLowerCase() === language && page.logicalPath === logical;
      })
      .map((row) => ({ ruleId: row.id, applies: row.applies }));
  });
}

/**
 * The folded source paths an item can match — its logical path and its browser path — for
 * narrowing the read before {@link matchRulesAtSources}: at most two per item.
 */
export function foldedSourcesOf(items: readonly RuleAtSourceItem[], urlFacts: ChannelUrlFacts | null): string[] {
  const out = new Set<string>();
  for (const item of items) {
    const keys = itemKeys(item, false, urlFacts);
    if (keys.logical !== null) out.add(keys.logical);
    if (keys.browser !== null) out.add(keys.browser);
  }
  return [...out];
}

/**
 * The read: the channel's URL languages and case sensitivity (what the compile reads), then only
 * the rules whose folded source an item can match, then {@link matchRulesAtSources}.
 */
export async function readRulesAtSources(
  deps: {
    readonly emFactory: () => EntityManager;
    readonly caseSensitivity: (channelIds: readonly string[]) => Promise<Map<string, boolean>>;
    /** Every channel with its URL facts, as the rule validator reads them. */
    readonly channels: () => Promise<readonly (ChannelUrlFacts & { readonly id: string })[]>;
  },
  salesChannelId: string,
  items: readonly RuleAtSourceItem[],
  exceptTarget?: { readonly entityType: string; readonly entityId: string },
): Promise<RuleAtSource[][]> {
  const urlFacts = (await deps.channels()).find((channel) => channel.id === salesChannelId) ?? null;
  const folded = foldedSourcesOf(items, urlFacts);
  if (folded.length === 0) return items.map(() => []);
  const caseSensitive = (await deps.caseSensitivity([salesChannelId])).get(salesChannelId) === true;
  const rows = await deps.emFactory().find(UrlRedirectRule, {
    matchType: 'exact',
    enabled: true,
    sourcePathFolded: { $in: folded },
    $or: [{ salesChannelId }, { salesChannelId: null }],
  });
  // A loaded row leaves an empty nullable column `undefined`; the match reads `null` (as the compile does).
  const normalized = rows.map((row) => ({
    ...row,
    salesChannelId: row.salesChannelId ?? null,
    languageCode: row.languageCode ?? null,
    targetEntityType: row.targetEntityType ?? null,
    targetEntityId: row.targetEntityId ?? null,
  }));
  return matchRulesAtSources(normalized, { salesChannelId, caseSensitive, urlFacts }, items, exceptTarget);
}
