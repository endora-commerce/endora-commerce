import { createHash } from 'node:crypto';
import {
  addressClassKey,
  buildRedirectMap,
  channelUrlLanguageAliases,
  channelUrlLanguages,
  storefrontPagePath,
  validateTarget,
  type CompiledEntityAddresses,
  type CompiledRedirectMap,
  type QueryPair,
  type RedirectRuleDescriptor,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import type { GraphChannel } from './graph-check.js';
import { hopLanguages, type HopChannelLanguages, type HopLanguage } from './hop-language.js';
import { isProtectedSource } from './protected-source.js';
import { findLoops, ruleToLeaveOut, type RedirectLoop } from './loop-walk.js';
import { pagesAtSource, pageToCheck, sourceKey } from './source-page.js';

/**
 * The compile of one sales channel into its two tiers (`specs/213-url-redirects/contracts/
 * storefront-map.md` §2, research R-20): the **public map** — only rules whose outcome an anonymous
 * visitor may see, served to the storefront — and the **lazy set**, which never leaves the backend.
 *
 * Pure apart from the address sources it asks: no database, no Redis. The compile service reads the
 * rules and the previous state, calls this, and writes what it answers.
 */

/** What the compiler knows of the channel. */
export interface CompilerChannel {
  readonly id: string;
  readonly active: boolean;
  readonly anonymousAccess: boolean;
  readonly defaultLanguage: string;
  readonly prefixDefaultLanguage: boolean;
  readonly languages: readonly string[];
  readonly caseSensitive: boolean;
  /** `url_redirects.not_found_log_enabled` for the channel. */
  readonly notFoundLog: boolean;
}

/** A stored rule, as far as the compiler reads it (`url_redirect_rules`). */
export interface CompilerRule {
  readonly id: string;
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: 'exact' | 'prefix' | 'pattern';
  readonly sourcePath: string;
  readonly sourcePathFolded: string;
  readonly sourceQuery: readonly QueryPair[] | null;
  readonly queryHandling: 'ignore' | 'pass' | 'match';
  readonly applies: 'always' | 'if_not_found';
  readonly statusCode: 301 | 302 | 307 | 308 | 410;
  readonly targetKind: 'path' | 'url' | 'entity' | 'none';
  readonly targetPath: string | null;
  readonly targetUrl: string | null;
  readonly targetEntityType: string | null;
  readonly targetEntityId: string | null;
  readonly keepRemainder: boolean;
  readonly enabled: boolean;
  readonly origin: 'manual' | 'import' | 'automatic' | 'not_found_log';
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** The registry, as far as the compiler reads it: present sources only. */
export interface CompilerSources {
  list(): readonly { readonly source: UrlAddressSource }[];
  lookup(entityType: string): { readonly source: UrlAddressSource } | null;
}

/** The derived health codes a compile records per rule (data-model.md §1). */
export type CompileWarningCode =
  | 'disabled'
  | 'channel_inactive'
  | 'language_not_served'
  | 'source_protected'
  | 'unsafe_target'
  | 'dropped_loop'
  | 'shadowed_by_live_page'
  | 'behind_redirect_to_live_page'
  | 'shadows_live_page'
  | 'lazy_only_when_not_found'
  | 'target_moved'
  | 'target_missing'
  | 'target_unavailable';

export interface CompileWarning {
  readonly ruleId: string;
  readonly code: CompileWarningCode;
  /** On `dropped_loop`: the other rules of the loop, at most {@link MAX_LOOP_RULES}; empty for a rule that leads to itself. */
  readonly loopWith?: readonly string[];
}

export interface CompileInput {
  readonly channel: CompilerChannel;
  /** The channel's rules and every all-channels rule; any other channel's rule is ignored. */
  readonly rules: readonly CompilerRule[];
  /** Hosts an absolute target may name (research R-6). */
  readonly allowedHosts: readonly string[];
  /** The storefront hosts of this channel: an absolute target on one of them is followed when loops are looked for. */
  readonly ownHosts: readonly string[];
  readonly sources: CompilerSources;
  /** The channel's last compile, `null` when it never compiled. */
  readonly previous: { readonly revision: number; readonly publicHash: string; readonly lazyHash: string } | null;
}

export interface CompileResult {
  readonly publicMap: CompiledRedirectMap;
  readonly lazySet: CompiledRedirectMap;
  readonly revision: number;
  readonly publicHash: string;
  readonly lazyHash: string;
  readonly publicChanged: boolean;
  readonly lazyChanged: boolean;
  /** At most {@link MAX_WARNINGS}; the rest is counted in `truncatedWarnings`. */
  readonly warnings: readonly CompileWarning[];
  readonly truncatedWarnings: number;
  /** Rules in force, both tiers. */
  readonly counts: { readonly rules: number; readonly exact: number; readonly pattern: number; readonly prefix: number };
  /** The serialised public map, in bytes. */
  readonly byteSize: number;
}

export const MAX_WARNINGS = 1_000;
/** The rules a `dropped_loop` warning names beside its own. */
export const MAX_LOOP_RULES = 5;
/** Ids per `compileAddresses` / `missing` call, and items per `classifyPaths` call. */
const BATCH = 1_000;

/** The tier a compile puts a rule in on a channel (research R-20). */
export type CompiledTier = 'public' | 'lazy';
type Tier = CompiledTier;

/**
 * What the compile found of a rule's entity target on a channel (step 3): no entity target; an
 * address every visitor may see; an address only some may see; or no address there at all.
 */
export type EntityTargetStanding = 'none' | 'visible' | 'restricted' | 'unavailable';

/**
 * The tier step 5 puts a rule in on `channel`: lazy on a closed channel, or when its entity target
 * is restricted or has no address there; public otherwise. The validator reads the same decision
 * for its save-time warnings, so the two cannot disagree.
 */
export function ruleTier(channel: { readonly anonymousAccess: boolean }, entity: EntityTargetStanding): CompiledTier {
  if (!channel.anonymousAccess) return 'lazy';
  return entity === 'restricted' || entity === 'unavailable' ? 'lazy' : 'public';
}

interface Placed {
  readonly rule: CompilerRule;
  readonly tier: Tier;
  readonly descriptor: RedirectRuleDescriptor;
  /** `descriptor` with a record's address in place of the record, where known: for the loop walk alone, never published. */
  readonly walked: RedirectRuleDescriptor;
}

/** sha256 of the map with its revision zeroed: the revision is derived from the hash, not part of it. */
export function mapHash(map: CompiledRedirectMap): string {
  return createHash('sha256')
    .update(JSON.stringify({ ...map, revision: 0 }))
    .digest('hex');
}

/** The empty public map of a channel — what a channel with no rules, or a closed one, answers. */
export function emptyRedirectMap(header: {
  channelId: string;
  revision: number;
  caseSensitive: boolean;
  notFoundLog: boolean;
  allowedHosts: readonly string[];
  languages: readonly string[];
}): CompiledRedirectMap {
  return buildRedirectMap(header, []);
}

export async function compileChannel(input: CompileInput): Promise<CompileResult> {
  const { channel, allowedHosts, sources } = input;
  const languages: HopChannelLanguages = {
    urlLanguages: channelUrlLanguages(channel),
    aliases: channelUrlLanguageAliases(channel),
  };
  const served = new Set(channel.languages.map((code) => code.toLowerCase()));
  served.add(channel.defaultLanguage.toLowerCase());
  const warnings: CompileWarning[] = [];
  const warn = (ruleId: string, code: CompileWarningCode) => warnings.push({ ruleId, code });

  // Channel scope (review 16): another channel's rule is in neither tier, nor in the warnings.
  const scoped = input.rules.filter((rule) => rule.salesChannelId === null || rule.salesChannelId === channel.id);

  // 1. Rules out of force before anything is asked of an owner.
  const candidates: CompilerRule[] = [];
  for (const rule of scoped) {
    if (!rule.enabled) warn(rule.id, 'disabled');
    else if (!channel.active) warn(rule.id, 'channel_inactive');
    else if (rule.languageCode !== null && !served.has(rule.languageCode.toLowerCase())) warn(rule.id, 'language_not_served');
    else if (isProtectedSource(rule, languages)) warn(rule.id, 'source_protected');
    else if (!targetIsSafe(rule, allowedHosts)) warn(rule.id, 'unsafe_target');
    else candidates.push(rule);
  }

  // 2. A path target equal to an automatic rule's source: the entity moved under it (R-12 step 6).
  const moved = movedTargets(candidates, channel, languages);

  // 3. Entity addresses, batched per type.
  const entityIds = new Map<string, Set<string>>();
  for (const rule of candidates) {
    const entity = moved.get(rule.id) ?? entityOf(rule);
    if (entity === null) continue;
    const ids = entityIds.get(entity.entityType) ?? new Set<string>();
    ids.add(entity.entityId);
    entityIds.set(entity.entityType, ids);
  }
  const addresses = new Map<string, ReadonlyMap<string, CompiledEntityAddresses>>();
  const missing = new Map<string, ReadonlySet<string>>();
  for (const [entityType, idSet] of entityIds) {
    const entry = sources.lookup(entityType);
    if (entry === null) continue;
    const found = new Map<string, CompiledEntityAddresses>();
    const absent: string[] = [];
    for (const ids of chunks([...idSet], BATCH)) {
      const answer = await entry.source.compileAddresses(channel.id, ids);
      for (const [id, value] of answer) found.set(id, value);
      for (const id of ids) if (!answer.has(id)) absent.push(id);
    }
    const gone = new Set<string>();
    for (const ids of chunks(absent, BATCH)) for (const id of await entry.source.missing(ids)) gone.add(id);
    addresses.set(entityType, found);
    missing.set(entityType, gone);
  }

  // 4. Live addresses under each rule's bare source.
  const live = await liveSources(candidates, channel, sources);

  // 5. Tiers.
  const placed: Placed[] = [];
  for (const rule of candidates) {
    const flags: CompileWarningCode[] = [];
    const entity = moved.get(rule.id) ?? entityOf(rule);
    if (moved.has(rule.id)) flags.push('target_moved');
    let standing: EntityTargetStanding = 'none';
    let target: RedirectRuleDescriptor['target'] = descriptorTarget(rule);
    let walkedTarget = target;
    if (entity !== null) {
      const found = addresses.get(entity.entityType)?.get(entity.entityId);
      const path = found === undefined ? null : entityPath(found, rule, moved.has(rule.id) ? targetLanguage(rule, languages) : null, channel);
      if (found === undefined || path === null) {
        standing = 'unavailable';
        flags.push(missing.get(entity.entityType)?.has(entity.entityId) === true ? 'target_missing' : 'target_unavailable');
        target = { kind: 'entity', entityType: entity.entityType, entityId: entity.entityId };
        walkedTarget = target;
      } else if (found.visibility === 'restricted') {
        standing = 'restricted';
        target = { kind: 'entity', entityType: entity.entityType, entityId: entity.entityId };
        walkedTarget = { kind: 'path', path };
      } else {
        standing = 'visible';
        target = { kind: 'path', path };
        walkedTarget = target;
      }
    }
    const tier: Tier = ruleTier(channel, standing);
    if (!channel.anonymousAccess) {
      // On a closed channel the lazy set still asks the owner, so the visitor's own visibility decides.
      if (entity !== null) target = { kind: 'entity', entityType: entity.entityType, entityId: entity.entityId };
    }
    if (live.has(rule.id)) {
      if (rule.applies === 'if_not_found') {
        // The same two states, under the same names, as the rule form tells apart.
        const served = pagesAtSource(rule, channel, channel.caseSensitive).served !== null;
        warn(rule.id, served ? 'shadowed_by_live_page' : 'behind_redirect_to_live_page');
        continue;
      }
      flags.push(tier === 'public' ? 'shadows_live_page' : 'lazy_only_when_not_found');
    }
    for (const code of flags) warn(rule.id, code);
    placed.push({ rule, tier, descriptor: descriptorOf(rule, channel, target), walked: descriptorOf(rule, channel, walkedTarget) });
  }

  // 6. Loops (R-12 step 3, amended by #3280): a race between two saves, or a record that moved.
  const header = {
    channelId: channel.id,
    revision: 0,
    caseSensitive: channel.caseSensitive,
    notFoundLog: channel.notFoundLog,
    allowedHosts,
    languages: channel.languages,
  };
  const walkChannel: GraphChannel = {
    ...languages,
    id: channel.id,
    defaultLanguage: channel.defaultLanguage,
    hosts: input.ownHosts,
    caseSensitive: channel.caseSensitive,
  };
  const byId = new Map(placed.map((p) => [p.rule.id, { ...p.rule, tier: p.tier }]));
  let inForce = placed;
  // Until none is left: each pass drops at least one rule, so it ends within the rule count.
  for (;;) {
    const loops = findLoops(inForce.map((p) => ({ rule: p.rule, tier: p.tier, descriptor: p.walked })), header, walkChannel);
    if (loops.length === 0) break;
    const atLivePage = await answeringLivePages(loops, channel, sources);
    const dropped = new Set<string>();
    for (const loop of loops) {
      // A loop that lost a rule in this pass is looked at again in the next, on what is left.
      if (loop.ruleIds.some((id) => dropped.has(id))) continue;
      const out = ruleToLeaveOut(loop.ruleIds.map((id) => byId.get(id)!), atLivePage);
      dropped.add(out);
      const at = loop.ruleIds.indexOf(out);
      const loopWith = [...loop.ruleIds.slice(at + 1), ...loop.ruleIds.slice(0, at)].slice(0, MAX_LOOP_RULES);
      warnings.push({ ruleId: out, code: 'dropped_loop', loopWith });
    }
    inForce = inForce.filter((p) => !dropped.has(p.rule.id));
  }

  // 7. The two tiers and their hashes.
  const publicRules = inForce.filter((p) => p.tier === 'public').map((p) => p.descriptor);
  const lazyRules = inForce.filter((p) => p.tier === 'lazy').map((p) => p.descriptor);
  const draftPublic = buildRedirectMap(header, publicRules);
  const lazySet = buildRedirectMap(header, lazyRules);
  const publicHash = mapHash(draftPublic);
  const lazyHash = mapHash(lazySet);
  const previous = input.previous;
  const publicChanged = previous === null || previous.publicHash !== publicHash;
  const lazyChanged = previous === null || previous.lazyHash !== lazyHash;
  const revision = previous === null ? 1 : publicChanged ? previous.revision + 1 : previous.revision;
  const publicMap: CompiledRedirectMap = { ...draftPublic, revision };

  const counts = { rules: inForce.length, exact: 0, pattern: 0, prefix: 0 };
  for (const p of inForce) counts[p.rule.matchType]++;
  const kept = warnings.slice(0, MAX_WARNINGS);
  return {
    publicMap,
    lazySet,
    revision,
    publicHash,
    lazyHash,
    publicChanged,
    lazyChanged,
    warnings: kept,
    truncatedWarnings: warnings.length - kept.length,
    counts,
    byteSize: Buffer.byteLength(JSON.stringify(publicMap)),
  };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function entityOf(rule: CompilerRule): { entityType: string; entityId: string } | null {
  if (rule.targetKind !== 'entity' || rule.targetEntityType === null || rule.targetEntityId === null) return null;
  return { entityType: rule.targetEntityType, entityId: rule.targetEntityId };
}

function targetIsSafe(rule: CompilerRule, allowedHosts: readonly string[]): boolean {
  if (rule.targetKind === 'path') return rule.targetPath !== null && validateTarget(rule.targetPath, allowedHosts);
  if (rule.targetKind === 'url') return rule.targetUrl !== null && validateTarget(rule.targetUrl, allowedHosts);
  if (rule.targetKind === 'entity') return entityOf(rule) !== null;
  return rule.statusCode === 410;
}

function descriptorTarget(rule: CompilerRule): RedirectRuleDescriptor['target'] {
  if (rule.targetKind === 'path') return { kind: 'path', path: rule.targetPath ?? '/' };
  if (rule.targetKind === 'url') return { kind: 'url', url: rule.targetUrl ?? '' };
  return { kind: 'none' };
}

function descriptorOf(rule: CompilerRule, channel: CompilerChannel, target: RedirectRuleDescriptor['target']): RedirectRuleDescriptor {
  return {
    id: rule.id,
    scope: rule.salesChannelId === null ? 'all' : 'channel',
    matchType: rule.matchType,
    sourcePath: channel.caseSensitive ? rule.sourcePath : rule.sourcePathFolded,
    sourceQuery: rule.queryHandling === 'match' ? (rule.sourceQuery ?? []) : [],
    languageCode: rule.languageCode,
    status: rule.statusCode,
    queryHandling: rule.queryHandling,
    keepRemainder: rule.keepRemainder,
    createdAt: rule.createdAt.toISOString(),
    ...(rule.origin === 'automatic' ? { automatic: true } : {}),
    target,
  };
}

/** The path a request would take to `pathname` with no query, normalised as the map keys are. */
function keyPath(pathname: string, caseSensitive: boolean): string | null {
  return sourceKey(pathname, caseSensitive);
}

/** The language and logical path a rule's path target lands on: its own language, or the parse of the address. */
function targetLanguage(rule: CompilerRule, languages: HopChannelLanguages): HopLanguage | null {
  const target = rule.targetPath;
  if (target === null) return null;
  const pathname = target.split(/[?#]/)[0] ?? target;
  if (rule.languageCode !== null) {
    const own = languages.urlLanguages.find((l) => l.languageCode.toLowerCase() === rule.languageCode!.toLowerCase());
    return { code: own?.languageCode ?? rule.languageCode, prefix: '', logicalPath: pathname };
  }
  return hopLanguages(pathname, languages)[0] ?? null;
}

/** Rule id → the entity of the automatic rule whose source its path target names (R-12 step 6). */
function movedTargets(
  rules: readonly CompilerRule[],
  channel: CompilerChannel,
  languages: HopChannelLanguages,
): Map<string, { entityType: string; entityId: string }> {
  const automatic = new Map<string, { entityType: string; entityId: string }>();
  for (const rule of rules) {
    const entity = entityOf(rule);
    if (rule.origin !== 'automatic' || rule.matchType !== 'exact' || rule.languageCode === null || entity === null) continue;
    const source = keyPath(rule.sourcePath, channel.caseSensitive);
    if (source === null) continue;
    automatic.set(addressClassKey(rule.languageCode.toLowerCase(), source), entity);
  }
  const out = new Map<string, { entityType: string; entityId: string }>();
  if (automatic.size === 0) return out;
  for (const rule of rules) {
    if (rule.targetKind !== 'path' || rule.targetPath === null || rule.targetPath.includes('$')) continue;
    const language = targetLanguage(rule, languages);
    if (language === null) continue;
    const path = keyPath(language.logicalPath, channel.caseSensitive);
    if (path === null) continue;
    const entity = automatic.get(addressClassKey(language.code.toLowerCase(), path));
    if (entity !== undefined) out.set(rule.id, entity);
  }
  return out;
}

/**
 * The address an entity target is served at: a language rule gets the logical path in its language
 * (the matcher adds the prefix); a language-less rule gets the full browser path — in the language
 * of the address its moved target named, else in the channel's default language.
 */
function entityPath(found: CompiledEntityAddresses, rule: CompilerRule, language: HopLanguage | null, channel: CompilerChannel): string | null {
  const pick = (code: string): string | null => {
    for (const [key, path] of found.paths) if (key.toLowerCase() === code.toLowerCase()) return path;
    return null;
  };
  if (rule.languageCode !== null) return pick(rule.languageCode);
  const code = language?.code ?? channel.defaultLanguage;
  const logical = pick(code);
  if (logical === null) return null;
  return storefrontPagePath({ path: logical, languageCode: code, channel });
}

/** Ids of the rules whose bare source is on a live page of the channel ({@link pageToCheck}; exact and prefix rules). */
async function liveSources(
  rules: readonly CompilerRule[],
  channel: CompilerChannel,
  sources: CompilerSources,
): Promise<Set<string>> {
  const byKey = new Map<string, string[]>();
  const items: { languageCode: string; logicalPath: string }[] = [];
  for (const rule of rules) {
    if (rule.matchType === 'pattern') continue;
    const page = pageToCheck(rule, pagesAtSource(rule, channel, channel.caseSensitive));
    if (page === null) continue;
    const key = addressClassKey(page.languageCode, page.logicalPath);
    const ids = byKey.get(key);
    if (ids === undefined) {
      byKey.set(key, [rule.id]);
      items.push(page);
    } else {
      ids.push(rule.id);
    }
  }
  const out = new Set<string>();
  if (items.length === 0) return out;
  for (const entry of sources.list()) {
    for (const batch of chunks(items, BATCH)) {
      const classes = await entry.source.classifyPaths(channel.id, batch);
      for (const [key, cls] of classes) {
        if (cls !== 'live') continue;
        for (const id of byKey.get(key) ?? []) out.add(id);
      }
    }
  }
  return out;
}

/** Ids of the rules of `loops` that answer there at the address of a live page. */
async function answeringLivePages(loops: readonly RedirectLoop[], channel: CompilerChannel, sources: CompilerSources): Promise<Set<string>> {
  const byKey = new Map<string, { item: { languageCode: string; logicalPath: string }; ids: Set<string> }>();
  for (const { requests } of loops) {
    for (const request of requests) {
      for (const language of request.languages) {
        if (language === null) continue;
        const logicalPath = keyPath(language.logicalPath, channel.caseSensitive);
        if (logicalPath === null) continue;
        const key = addressClassKey(language.code, logicalPath);
        const entry = byKey.get(key) ?? { item: { languageCode: language.code, logicalPath }, ids: new Set<string>() };
        entry.ids.add(request.ruleId);
        byKey.set(key, entry);
      }
    }
  }
  const items = [...byKey.values()].map((entry) => entry.item);
  const out = new Set<string>();
  for (const entry of sources.list()) {
    for (const batch of chunks(items, BATCH)) {
      for (const [key, cls] of await entry.source.classifyPaths(channel.id, batch)) {
        if (cls === 'live') for (const id of byKey.get(key)?.ids ?? []) out.add(id);
      }
    }
  }
  return out;
}
