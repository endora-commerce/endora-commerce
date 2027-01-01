import {
  channelUrlLanguageAliases,
  channelUrlLanguages,
  type CompiledRedirectMap,
  type UrlRedirectRule as UrlRedirectRuleResponse,
} from '@endora-commerce/contracts';
import type { CompilerChannel } from './compiler.js';
import type { HopChannelLanguages } from './hop-language.js';
import { isProtectedSource } from './protected-source.js';

/**
 * `specs/213-url-redirects/` T154 — a rule's `tier` and `health` read from its channel's last
 * compile (`contracts/admin-api.md` §1 *Tier and health*, `data-model.md` §1): the tier from the
 * rule ids of the two compiled maps, the health from the warnings stored on
 * `url_redirect_channel_states`. Nothing here asks an owner or compiles anything. One health is read
 * from the rule itself: a source in a protected area (issue #3689), since the last compile may be
 * older than the release that protected it.
 */

export type RuleTier = UrlRedirectRuleResponse['tier'];
export type RuleHealth = UrlRedirectRuleResponse['health'];

/** One channel's last compile, as far as a rule's standing reads it. */
export interface CompileSnapshot {
  /** An inactive channel serves no rule. */
  readonly active: boolean;
  /** When the last compile read the rules; `null` when the channel never compiled. */
  readonly compiledAt: Date | null;
  /** Rule ids in the public map. */
  readonly publicIds: ReadonlySet<string>;
  /** Rule ids in the lazy set. */
  readonly lazyIds: ReadonlySet<string>;
  /** Rule id → the codes the last compile recorded for it, in the order recorded. */
  readonly warnings: ReadonlyMap<string, readonly string[]>;
  /** Rule id left out of a loop → the other rules of that loop, as the compile recorded them (#3280). */
  readonly loops?: ReadonlyMap<string, readonly string[]>;
  /** The channel's URL languages. */
  readonly languages: HopChannelLanguages;
}

/** A rule's tier and health, and on `dropped_loop` the ids of the rules it loops with. */
export interface RuleStanding {
  readonly tier: RuleTier;
  readonly health: RuleHealth;
  readonly loopWith?: readonly string[];
}

/** A stored warning (`{ ruleId, code }`, with `loopWith` on a loop) or the trailing `{ truncated }` count. */
type StoredWarning = { ruleId?: unknown; code?: unknown; truncated?: unknown; loopWith?: unknown };

/** The rule ids a stored loop warning names; `null` for any other, and for one stored before they were recorded. */
export function loopRulesOf(warning: { readonly loopWith?: unknown }): string[] | null {
  return Array.isArray(warning.loopWith) ? warning.loopWith.filter((id): id is string => typeof id === 'string') : null;
}

/** Why the compile left an enabled rule out of both tiers, first reason first. */
const DROPPED: readonly RuleHealth[] = [
  'channel_inactive',
  'language_not_served',
  'unsafe_target',
  'shadowed_by_live_page',
  'behind_redirect_to_live_page',
  'dropped_loop',
];
/** The flags of a rule in force, the most urgent first. */
const FLAGGED: readonly RuleHealth[] = ['target_missing', 'target_unavailable', 'shadows_live_page', 'lazy_only_when_not_found', 'target_moved'];

/** The snapshot of one channel, from its two serving maps and its state row (`null` before the first compile). */
export function snapshotOf(input: {
  readonly active: boolean;
  readonly languages: HopChannelLanguages;
  readonly publicMap: Pick<CompiledRedirectMap, 'rules'>;
  readonly lazySet: Pick<CompiledRedirectMap, 'rules'>;
  readonly state: { readonly compiledAt: Date; readonly warnings: readonly unknown[] } | null;
}): CompileSnapshot {
  const warnings = new Map<string, string[]>();
  const loops = new Map<string, readonly string[]>();
  for (const entry of (input.state?.warnings ?? []) as StoredWarning[]) {
    if (typeof entry.ruleId !== 'string' || typeof entry.code !== 'string') continue;
    const codes = warnings.get(entry.ruleId) ?? [];
    codes.push(entry.code);
    warnings.set(entry.ruleId, codes);
    const loopWith = loopRulesOf(entry);
    if (loopWith !== null) loops.set(entry.ruleId, loopWith);
  }
  return {
    active: input.active,
    languages: input.languages,
    compiledAt: input.state?.compiledAt ?? null,
    publicIds: new Set(input.publicMap.rules.id),
    lazyIds: new Set(input.lazySet.rules.id),
    warnings,
    loops,
  };
}

/** A rule's tier and health on the channel whose last compile `snapshot` is; `null` ⇒ no compile known. */
export function ruleStanding(
  rule: { readonly id: string; readonly enabled: boolean; readonly updatedAt: Date; readonly sourcePath: string; readonly languageCode?: string | null },
  snapshot: CompileSnapshot | null,
): RuleStanding {
  if (!rule.enabled) return { tier: 'none', health: 'disabled' };
  if (snapshot !== null && !snapshot.active) return { tier: 'none', health: 'channel_inactive' };
  if (snapshot !== null && isProtectedSource({ sourcePath: rule.sourcePath, languageCode: rule.languageCode ?? null }, snapshot.languages)) {
    return { tier: 'none', health: 'source_protected' };
  }
  if (snapshot === null || snapshot.compiledAt === null || rule.updatedAt.getTime() > snapshot.compiledAt.getTime()) {
    return { tier: 'none', health: 'not_compiled' };
  }
  const codes = snapshot.warnings.get(rule.id) ?? [];
  const tier: RuleTier = snapshot.publicIds.has(rule.id) ? 'public' : snapshot.lazyIds.has(rule.id) ? 'lazy' : 'none';
  if (tier === 'none') {
    // A loop member may carry the flags it was placed with; being dropped is what counts.
    if (codes.includes('dropped_loop')) {
      const loopWith = snapshot.loops?.get(rule.id);
      return { tier, health: 'dropped_loop', ...(loopWith === undefined ? {} : { loopWith }) };
    }
    const dropped = DROPPED.find((code) => codes.includes(code));
    // Neither placed nor flagged: its warning was past the stored 1 000, or it changed since.
    return { tier, health: dropped ?? 'not_compiled' };
  }
  const flag = FLAGGED.find((code) => codes.includes(code));
  return { tier, health: flag ?? (tier === 'public' ? 'in_force' : 'in_force_lazy') };
}

/**
 * The rules a loop warning names, as the admin API shows them: read from the rules as stored now.
 * `undefined` when the warning records none, or when every rule it names is gone.
 */
export function loopWithOf(
  ids: readonly string[] | null | undefined,
  rules: ReadonlyMap<string, { readonly sourceDisplay: string; readonly languageCode?: string | null }>,
): UrlRedirectRuleResponse['loopWith'] {
  if (ids === null || ids === undefined) return undefined;
  const found = ids.flatMap((id) => {
    const rule = rules.get(id);
    return rule === undefined ? [] : [{ id, source: rule.sourceDisplay, languageCode: rule.languageCode ?? null }];
  });
  return ids.length > 0 && found.length === 0 ? undefined : found;
}

export interface SnapshotReaderDeps {
  readonly channels: () => Promise<readonly Pick<CompilerChannel, 'id' | 'active' | 'defaultLanguage' | 'prefixDefaultLanguage' | 'languages'>[]>;
  /** The serving copies; a missing one is compiled on the spot (data-model.md §6). */
  readonly maps: {
    publicMap(channelId: string): Promise<Pick<CompiledRedirectMap, 'rules'>>;
    lazySet(channelId: string): Promise<Pick<CompiledRedirectMap, 'rules'>>;
  };
  /** The channel's state row, `null` before its first compile. */
  readonly state: (channelId: string) => Promise<{ readonly compiledAt: Date; readonly warnings: readonly unknown[] } | null>;
}

/**
 * Reads the snapshots of the channels asked for; an unknown channel is left out. The maps are read
 * before the state row, so a compile a missing map starts is the one the row then describes.
 */
export function createSnapshotReader(deps: SnapshotReaderDeps): (channelIds: readonly string[]) => Promise<Map<string, CompileSnapshot>> {
  return async (channelIds) => {
    const channels = await deps.channels();
    const out = new Map<string, CompileSnapshot>();
    for (const channelId of new Set(channelIds)) {
      const channel = channels.find((c) => c.id === channelId);
      if (channel === undefined) continue;
      const languages = { urlLanguages: channelUrlLanguages(channel), aliases: channelUrlLanguageAliases(channel) };
      if (!channel.active) {
        out.set(channelId, { active: false, languages, compiledAt: null, publicIds: new Set(), lazyIds: new Set(), warnings: new Map() });
        continue;
      }
      const publicMap = await deps.maps.publicMap(channelId);
      const lazySet = await deps.maps.lazySet(channelId);
      out.set(channelId, snapshotOf({ active: true, languages, publicMap, lazySet, state: await deps.state(channelId) }));
    }
    return out;
  };
}
