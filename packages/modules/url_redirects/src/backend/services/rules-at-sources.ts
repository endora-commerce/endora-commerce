import type { EntityManager } from '@mikro-orm/postgresql';
import { joinSegments, normalizeRequestPath, type RuleAtSource, type RuleAtSourceItem } from '@endora-commerce/contracts';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';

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
  return items.map((item) => {
    const normalized = normalizeRequestPath(item.logicalPath, { caseSensitive: channel.caseSensitive });
    if (normalized === null) return [];
    const path = joinSegments(normalized.folded);
    const language = item.languageCode === null ? null : item.languageCode.toLowerCase();
    return candidates
      .filter((row) => {
        if (row.languageCode !== null && row.languageCode.toLowerCase() !== language) return false;
        return (channel.caseSensitive ? row.sourcePath : row.sourcePathFolded) === path;
      })
      .map((row) => ({ ruleId: row.id, applies: row.applies }));
  });
}

/** The folded source paths an item can match, for narrowing the read before {@link matchRulesAtSources}. */
export function foldedSourcesOf(items: readonly RuleAtSourceItem[]): string[] {
  const out = new Set<string>();
  for (const item of items) {
    const normalized = normalizeRequestPath(item.logicalPath, { caseSensitive: false });
    if (normalized !== null) out.add(joinSegments(normalized.folded));
  }
  return [...out];
}

/**
 * The read: the channel's case sensitivity (the setting the compile reads), then only the rules
 * whose folded source an item can match, then {@link matchRulesAtSources}.
 */
export async function readRulesAtSources(
  deps: {
    readonly emFactory: () => EntityManager;
    readonly caseSensitivity: (channelIds: readonly string[]) => Promise<Map<string, boolean>>;
  },
  salesChannelId: string,
  items: readonly RuleAtSourceItem[],
  exceptTarget?: { readonly entityType: string; readonly entityId: string },
): Promise<RuleAtSource[][]> {
  const folded = foldedSourcesOf(items);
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
  return matchRulesAtSources(normalized, { salesChannelId, caseSensitive }, items, exceptTarget);
}
