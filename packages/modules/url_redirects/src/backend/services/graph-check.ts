import {
  addressClassKey,
  answeringRuleIds,
  buildRedirectMap,
  highestCaptureReference,
  httpsTargetHost,
  joinSegments,
  matchRedirect,
  normalizeRequestPath,
  type AddressClass,
  type CompiledRedirectMap,
  type QueryPair,
  type RedirectDecision,
  type RedirectRuleDescriptor,
} from '@endora-commerce/contracts';
import { hopLanguages, underLanguage, type HopChannelLanguages, type HopLanguage } from './hop-language.js';

/** A rule as the graph check reads it — the stored columns that matter (data-model §1). */
export interface GraphRule {
  readonly id: string;
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: 'exact' | 'prefix' | 'pattern';
  /** Normalised with its case kept (owner ruling OD-2). */
  readonly sourcePath: string;
  /** The same source case-folded: what a case-insensitive channel matches. */
  readonly sourcePathFolded: string;
  /** The source as the operator wrote it, for a refusal to name; the stored source stands in without it. */
  readonly sourceDisplay?: string;
  readonly sourceQuery: readonly QueryPair[] | null;
  readonly queryHandling: 'ignore' | 'pass' | 'match';
  readonly keepRemainder: boolean;
  readonly statusCode: 301 | 302 | 307 | 308 | 410;
  readonly targetKind: 'path' | 'url' | 'entity' | 'none';
  readonly targetPath: string | null;
  readonly targetUrl: string | null;
  readonly targetEntityType: string | null;
  readonly targetEntityId: string | null;
  readonly enabled: boolean;
  /** The stored version, carried to a flattening rewrite as its `expectedVersion` (review item 6). */
  readonly version?: number;
  readonly createdAt: Date;
}

/**
 * A channel, with the storefront hosts that belong to it (IDNA ASCII) and its URL languages
 * (`channelUrlLanguages` / `channelUrlLanguageAliases`, ruling Q1).
 */
export interface GraphChannel extends HopChannelLanguages {
  readonly id: string;
  readonly defaultLanguage: string;
  readonly hosts: readonly string[];
  /** `url_redirects.case_sensitive` on this channel (ruling Q4). */
  readonly caseSensitive: boolean;
}

/**
 * The stored rules the check reads, loaded per need rather than all at once (review: cost). Both
 * answer enabled rules only.
 */
export interface GraphRuleStore {
  /** The rules that apply on a channel: its own and every all-channels rule. */
  inForce(channelId: string): Promise<readonly GraphRule[]>;
  /** The rules with an absolute target, on any channel — the only rules that can reach another channel. */
  absoluteTargets(): Promise<readonly GraphRule[]>;
}

/** A {@link GraphRuleStore} over rules already in memory. */
export function memoryGraphStore(rules: readonly GraphRule[]): GraphRuleStore {
  const enabled = rules.filter((rule) => rule.enabled);
  return {
    inForce: async (channelId) => enabled.filter((rule) => rule.salesChannelId === null || rule.salesChannelId === channelId),
    absoluteTargets: async () => enabled.filter((rule) => rule.targetKind === 'url'),
  };
}

/** Which (language, logical path) pairs are a live address or a former key an owner keeps. */
export type PathClassifier = (
  channelId: string,
  items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
) => Promise<ReadonlyMap<string, AddressClass>>;

export type FlattenedTarget =
  | { readonly kind: 'path'; readonly path: string; readonly keepRemainder?: boolean }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'entity'; readonly entityType: string; readonly entityId: string }
  | { readonly kind: 'none' };

/** An edge without a cycle: the upstream rule, the rules its target passes through, and where it ends. */
export interface GraphChain {
  readonly ruleId: string;
  /** The upstream rule's stored version, when it has one. */
  readonly version?: number;
  readonly via: readonly string[];
  /** The channel the upstream rule was evaluated on. */
  readonly channelId: string;
  /** The chain ends in a former key a product or blog post keeps (step 5): refused, not flattened. */
  readonly formerKey: boolean;
  /** What flattening rewrites the upstream rule to (step 4); `null` for a former key. */
  readonly flattened: { readonly target: FlattenedTarget; readonly statusCode: 301 | 302 | 307 | 308 | 410 } | null;
  /**
   * Why no flattening can remove the chain, when that is the reason `flattened` is `null`:
   * `keep_remainder` — a keep-the-rest prefix whose bare source reaches a non-prefix rule
   * (research R-12 amendment N2); rewriting the prefix would break every longer address.
   */
  readonly unflattenable?: 'keep_remainder';
}

export interface GraphReport {
  /** Each cycle once, in cycle order, starting at a changed rule. */
  readonly loops: string[][];
  /**
   * The loops of `loops` that were in force before the change (review of #2726 delta, D3): no rule
   * of the cycle is changed, and the graph before the change answers each of its addresses with
   * the same rule. Still refused (amendment N1); the refusal says the loop already existed.
   */
  readonly preexisting: string[][];
  /**
   * Every rule a loop names, by id: its source as written (`sourceDisplay`, else the stored source)
   * and its language — what the refusal shows the operator.
   */
  readonly sources: Readonly<Record<string, LoopSource>>;
  readonly chains: GraphChain[];
  /**
   * `PATTERN_TARGET_MAY_CHAIN`: a pattern target whose sentinel substitution matches a rule — the
   * concrete values are unknown. `KEEP_REMAINDER_CHAIN_LEFT`: a removal leaves a stored keep-the-rest
   * prefix whose bare source reaches a non-prefix rule (`via`), the chain amendment N2 refuses on a
   * save; a removal is refused only for a loop (amendment N1), so this one is only reported. It
   * names the rule left by its source and language (`left`), and the removed or moved rules that
   * answered for it (`exposedBy`), so an import can report it on their rows (T140).
   */
  readonly warnings: {
    readonly ruleId: string;
    readonly code: 'PATTERN_TARGET_MAY_CHAIN' | 'KEEP_REMAINDER_CHAIN_LEFT';
    readonly via?: readonly string[];
    readonly left?: LoopSource;
    readonly exposedBy?: readonly string[];
  }[];
}

/** A rule of a loop as the refusal names it. */
export interface LoopSource {
  readonly source: string;
  readonly languageCode: string | null;
}

export interface GraphCheckInput {
  /**
   * The rules being saved, in their draft state; each replaces the stored rule with its id. A
   * disabled draft is a rule leaving the graph.
   */
  readonly changed: readonly GraphRule[];
  /**
   * The stored state of each updated, disabled or deleted rule (research R-12 amendment N1): every
   * stored rule whose target a previous state answered is walked against the graph after the change,
   * for the loop the write exposes by taking that match away. So are the addresses the previous
   * state answered, and those of other stored rules that the graph before the change sent to it.
   */
  readonly previous?: readonly GraphRule[];
  /** Ids of the rules being deleted: they leave the graph. */
  readonly removed?: readonly string[];
  readonly store: GraphRuleStore;
  readonly channels: readonly GraphChannel[];
  /** Every host an absolute target may name (research R-6). */
  readonly allowedHosts: readonly string[];
  readonly classify?: PathClassifier;
  /**
   * Called on each step a walk takes: `step` counts from 1 within the walk, `walk` numbers the walks
   * of one check from 0. A probe for tests of the step bound; the check does not depend on it.
   */
  readonly onWalkStep?: (step: number, walk: number) => void;
}

export const MAX_HOPS = 20;
/**
 * The steps one walk may take across all its language branches (review N5): each branch copies its
 * visited set, so a walk fanning out at every hop multiplies per hop. Reaching it ends the walk as
 * reaching {@link MAX_HOPS} does — a loop, so the check stays fail-closed.
 */
const MAX_STEPS = 1000;
/** {@link MAX_STEPS}, for the tests that assert the bound through {@link GraphCheckInput.onWalkStep}. */
export const GRAPH_WALK_MAX_STEPS = MAX_STEPS;
/** Stands for a captured segment. */
export const CAPTURE_SENTINEL = 'url-redirect-capture';
const PERMANENT = new Set([301, 308]);

type Status = 301 | 302 | 307 | 308 | 410;

/**
 * The one graph check of research R-12, used on a single save, a bulk enable (and, later, on
 * import): for each rule with a path target, or a same-platform absolute target, the matcher runs
 * on the target as a request — on the rule's channel, or for an absolute target on **the channel
 * its host belongs to** — and follows what answers it. A revisited rule is a loop; a hop without a
 * cycle is a chain, with the final target flattening would write (every hop permanent ⇒ the
 * upstream status, else 302). A path target no rule answers is classified, so a product or blog
 * former key is a chain through its owner. A pattern target with captures is tried with a sentinel
 * segment and walked like any other target (ruling Q2): a walk back to the rule itself is a loop,
 * because it loops for every value no more specific rule intercepts; any other hit is only a
 * warning. Entity and 410 rules start no edge.
 *
 * Only what a save can change is walked (review: cost): each changed rule, and the stored rules
 * whose target a changed rule's source answers — every loop or chain through a changed rule
 * starts at one of the two. Rules are loaded per channel walked.
 *
 * A keep-the-rest prefix rule passes the rest of the address on, so only a prefix hop answers
 * every address it sends: an exact or pattern hop answers the bare address alone and ends the
 * chain there (review item 4). Loops are found on the bare address all the same.
 *
 * Each channel is matched with its own `url_redirects.case_sensitive` (ruling Q4).
 *
 * Every hop is parsed for its language as the storefront parses the request ({@link hopLanguages},
 * ruling Q1), on the channel the hop lands on; a language rule's first location is its target under
 * its language's prefix (FR-003), every later one the matcher's location as it is. Where the
 * storefront would choose a language by cookie or Accept-Language the walk branches, each branch
 * with its own visited set: a loop on any branch is a loop, and branches that disagree are a chain
 * nothing can flatten (`flattened: null`). One walk takes at most {@link MAX_STEPS} steps over all
 * its branches; reaching that is a loop.
 */
export async function checkRuleGraph(input: GraphCheckInput): Promise<GraphReport> {
  /** Numbers the walks of this check for {@link GraphCheckInput.onWalkStep}. */
  let walksStarted = 0;
  const drafts = new Map(input.changed.map((rule) => [rule.id, rule]));
  const changed = new Set(drafts.keys());
  const removed = new Set(input.removed ?? []);
  /** Stored rules with the drafts applied; `channelId === null` reads the absolute-target set. */
  const overlay = (stored: readonly GraphRule[], channelId: string | null): GraphRule[] => {
    const out = stored.filter((rule) => !drafts.has(rule.id) && !removed.has(rule.id));
    for (const draft of drafts.values()) {
      if (!draft.enabled) continue;
      const belongs =
        channelId === null ? draft.targetKind === 'url' : draft.salesChannelId === null || draft.salesChannelId === channelId;
      if (belongs) out.push(draft);
    }
    return out;
  };
  const channelByHost = new Map<string, GraphChannel>();
  for (const channel of input.channels) for (const host of channel.hosts) if (!channelByHost.has(host)) channelByHost.set(host, channel);

  const loaded = new Map<string, { rules: GraphRule[]; map: CompiledRedirectMap; byId: Map<string, GraphRule> }>();
  const channelRules = async (channelId: string) => {
    let entry = loaded.get(channelId);
    if (entry === undefined) {
      const rules = overlay(await input.store.inForce(channelId), channelId);
      entry = { rules, byId: new Map(rules.map((rule) => [rule.id, rule])), map: mapOf(channelId, rules) };
      loaded.set(channelId, entry);
    }
    return entry;
  };
  let absolute: GraphRule[] | null = null;
  const absoluteTargets = async () => (absolute ??= overlay(await input.store.absoluteTargets(), null));
  const channelById = new Map(input.channels.map((channel) => [channel.id, channel]));
  const mapOf = (channelId: string, rules: readonly GraphRule[]): CompiledRedirectMap => {
    const caseSensitive = channelById.get(channelId)?.caseSensitive === true;
    return buildRedirectMap(
      { channelId, revision: 0, caseSensitive, notFoundLog: false, allowedHosts: input.allowedHosts, languages: [] },
      rules.map(descriptor(channelId, caseSensitive)),
    );
  };
  const contextsOf = (rule: GraphRule) =>
    rule.salesChannelId === null ? input.channels : input.channels.filter((c) => c.id === rule.salesChannelId);

  /** The graph before the change on a channel: the stored rules, each previous state in place of its rule. */
  const previousById = new Map((input.previous ?? []).map((rule) => [rule.id, rule]));
  const loadedBefore = new Map<string, { rules: GraphRule[]; map: CompiledRedirectMap }>();
  const rulesBefore = async (channelId: string) => {
    let entry = loadedBefore.get(channelId);
    if (entry === undefined) {
      const stored = (await input.store.inForce(channelId)).filter((rule) => !previousById.has(rule.id));
      for (const rule of previousById.values()) {
        if (rule.enabled && (rule.salesChannelId === null || rule.salesChannelId === channelId)) stored.push(rule);
      }
      entry = { rules: stored, map: mapOf(channelId, stored) };
      loadedBefore.set(channelId, entry);
    }
    return entry;
  };
  /**
   * The addresses of other stored rules that the graph before the change sent to `before` on
   * `context` — a narrower rule `before` was answering for (review of #2726 delta, D1). Once
   * `before` no longer answers them they reach their own rule, which may close a loop no address
   * of `before` itself leads to. Put under the rule's language prefix, as {@link firstLocation} does.
   */
  async function shadowedAddresses(before: GraphRule, context: GraphChannel): Promise<string[]> {
    const own = mapOf(context.id, [before]);
    const { rules, map } = await rulesBefore(context.id);
    const out: string[] = [];
    for (const candidate of rules) {
      if (previousById.has(candidate.id) || changed.has(candidate.id) || removed.has(candidate.id)) continue;
      for (const address of answeredAddresses(candidate)) {
        const location = firstLocation(candidate, address, context);
        const step = location === null ? null : locate(location, context, channelByHost);
        if (location === null || step === null) continue;
        const routed = hopLanguages(step.path, context, step.search).some((language) => {
          const request = { rawPath: step.path, search: step.search, language };
          // The rule alone first: only an address it can answer is matched against the whole graph.
          return matchRedirect(own, request) !== null && matchRedirect(map, request)?.ruleId === before.id;
        });
        if (routed) out.push(location);
      }
    }
    return out;
  }

  // What to walk: each changed rule on its channels, and each stored rule feeding a changed rule's
  // source. An `exposure` start feeds only a previous state (amendment N1): it is walked for loops.
  const starts = new Map<string, { rule: GraphRule; context: GraphChannel; exposure: boolean; exposedBy: readonly string[] }>();
  for (const rule of drafts.values()) {
    if (!rule.enabled) continue;
    for (const context of contextsOf(rule)) starts.set(`${rule.id}@${context.id}`, { rule, context, exposure: false, exposedBy: [] });
  }
  /**
   * Adds every stored rule whose static target one of `sources`' states answers on its channels:
   * a feeder of any of them. Asked of one map of all the sources per channel, never one map per
   * source — `answeringRuleIds` names each rule that alone would answer, so the answer is the same,
   * and an import of 50 000 rows is not 50 000 scans of the channel's rules (T082, SC-003).
   */
  const addFeeders = async (sources: readonly GraphRule[], exposure: boolean): Promise<void> => {
    for (const context of input.channels) {
      const own = sources.filter((source) => source.salesChannelId === null || source.salesChannelId === context.id);
      if (own.length === 0) continue;
      const map = mapOf(context.id, own);
      const candidates = [...(await channelRules(context.id)).rules, ...(await absoluteTargets())];
      for (const candidate of candidates) {
        if (changed.has(candidate.id)) continue;
        const target = staticTarget(candidate);
        if (target === null || highestCaptureReference(target) > 0) continue;
        for (const from of contextsOf(candidate)) {
          const first = firstLocation(candidate, target, from);
          const step = first === null ? null : locate(first, from, channelByHost);
          if (step === null || step.channel.id !== context.id) continue;
          const reached = new Set(
            hopLanguages(step.path, step.channel, step.search).flatMap((language) =>
              answeringRuleIds(map, { rawPath: step.path, search: step.search, language }),
            ),
          );
          const key = `${candidate.id}@${from.id}`;
          if (reached.size > 0 && !(exposure && starts.has(key))) {
            starts.set(key, { rule: candidate, context: from, exposure, exposedBy: exposure ? [...reached] : [] });
          }
        }
      }
    }
  };
  await addFeeders(
    [...drafts.values()].filter((rule) => rule.enabled),
    false,
  );
  /**
   * The addresses a previous state answered, walked as requests on the graph after the change
   * (review of #2726, finding 1): a loop through a capture target or a keep-the-rest prefix has no
   * feeder the search above can find, but it starts at the address the previous state gave up.
   */
  const addressStarts = new Map<string, { address: string; context: GraphChannel; exposedBy: Set<string> }>();
  const addAddressStart = (address: string, context: GraphChannel, before: GraphRule) => {
    const key = `${address}@${context.id}`;
    const start = addressStarts.get(key) ?? { address, context, exposedBy: new Set<string>() };
    start.exposedBy.add(before.id);
    addressStarts.set(key, start);
  };
  // A stored rule that was off answered nothing; one whose matching state is unchanged takes nothing away.
  const exposed = (input.previous ?? []).filter((before) => {
    if (!before.enabled) return false;
    const after = drafts.get(before.id);
    return !(after !== undefined && after.enabled && !removed.has(before.id) && sameMatch(before, after));
  });
  await addFeeders(exposed, true);
  for (const before of exposed) {
    for (const context of contextsOf(before)) {
      for (const address of answeredAddresses(before)) {
        const location = firstLocation(before, address, context);
        if (location !== null) addAddressStart(location, context, before);
      }
      for (const location of await shadowedAddresses(before, context)) addAddressStart(location, context, before);
    }
  }

  const loops = new Map<string, string[]>();
  /** The requests that answered each rule of a loop, for telling whether it was in force before. */
  const loopRequests = new Map<string, readonly CycleRequest[]>();
  const sources: Record<string, LoopSource> = {};
  const chains = new Map<string, GraphChain>();
  const warnings: GraphReport['warnings'] = [];

  const addLoop = (walk: Walk) => {
    const cycle = walk.cycle ?? [];
    for (const hop of walk.hops) {
      if (cycle.includes(hop.id)) sources[hop.id] = { source: hop.sourceDisplay ?? hop.sourcePath, languageCode: hop.languageCode };
    }
    const rotated = rotateToChanged(cycle, changed);
    const key = canonicalCycle(rotated);
    if (!loops.has(key)) loops.set(key, rotated);
    if (walk.cycleRequests !== null && !loopRequests.has(key)) loopRequests.set(key, walk.cycleRequests);
  };

  /** Stored keep-the-rest prefixes a removal may leave answering their bare source into a non-prefix rule. */
  const leftBehind = new Map<string, { rule: GraphRule; context: GraphChannel; exposedBy: Set<string> }>();
  const mayBeLeft = (rule: GraphRule, context: GraphChannel, exposedBy: Iterable<string>) => {
    if (rule.matchType !== 'prefix' || !rule.keepRemainder || changed.has(rule.id)) return;
    const key = `${rule.id}@${context.id}`;
    const left = leftBehind.get(key) ?? { rule, context, exposedBy: new Set<string>() };
    for (const id of exposedBy) left.exposedBy.add(id);
    leftBehind.set(key, left);
  };

  for (const { rule, context, exposure, exposedBy } of starts.values()) {
    if (exposure) mayBeLeft(rule, context, exposedBy);
    const target = staticTarget(rule);
    if (target === null) continue;
    if (highestCaptureReference(target) > 0) {
      if (!changed.has(rule.id)) continue;
      const probe = firstLocation(rule, target.replace(/\$[1-9]/g, CAPTURE_SENTINEL), context);
      if (probe === null) continue;
      const walks = await follow(rule, probe, context);
      const selfLoops = walks.filter((walk) => walk.cycle !== null && walk.cycle.includes(rule.id));
      for (const walk of selfLoops) addLoop(walk);
      if (selfLoops.length === 0 && walks.some((walk) => walk.hops.length > 1)) {
        if (!warnings.some((w) => w.ruleId === rule.id)) warnings.push({ ruleId: rule.id, code: 'PATTERN_TARGET_MAY_CHAIN' });
      }
      continue;
    }
    const first = firstLocation(rule, target, context);
    if (first === null) continue;
    const every = await follow(rule, first, context);
    const walks = every.filter((walk) => walk.hops.some((hop) => changed.has(hop.id)));
    // An exposure walk keeps its loops though no hop is a changed rule; it reports no chain (amendment N1).
    const looping = (exposure ? every : walks).filter((walk) => walk.cycle !== null);
    if (looping.length > 0) {
      for (const walk of looping) addLoop(walk);
      continue;
    }
    if (exposure || walks.length === 0) continue;
    const chainKey = `${rule.id}@${context.id}`;
    const version = rule.version === undefined ? {} : { version: rule.version };
    const bare = await answersOwnBareSource(rule, context);
    // Every branch counts towards agreement, the ones that never reach a changed rule included.
    const found = every.map((walk) => chainOf(rule, walk, context, bare));
    const reported = found.find((chain) => chain !== null && chain.counting.some((hop) => changed.has(hop.id)));
    if (reported !== undefined && reported !== null) {
      const agreed = found.every((chain) => chain !== null && sameChain(chain, reported));
      const flattened = agreed ? reported.flattened : null;
      chains.set(chainKey, {
        ruleId: rule.id,
        ...version,
        via: reported.counting.slice(1).map((hop) => hop.id),
        channelId: context.id,
        formerKey: false,
        flattened,
        ...(reported.unflattenable === undefined ? {} : { unflattenable: reported.unflattenable }),
      });
      continue;
    }
    if (found.some((chain) => chain !== null)) continue;
    // No rule answers the target: is it a former key an owner keeps?
    if (input.classify === undefined) continue;
    const items: { languageCode: string; logicalPath: string }[] = [];
    for (const walk of walks) {
      const end = walk.end;
      if (walk.hops.length !== 1 || end.kind !== 'location' || end.channel.id !== context.id || end.absolute || end.language === null) continue;
      const normalized = normalizeRequestPath(end.language.logicalPath, { caseSensitive: context.caseSensitive });
      if (normalized !== null) items.push({ languageCode: end.language.code, logicalPath: joinSegments(normalized.folded) });
    }
    if (items.length === 0) continue;
    const classes = await input.classify(context.id, items);
    if (items.some((item) => classes.get(addressClassKey(item.languageCode, item.logicalPath)) === 'former')) {
      chains.set(chainKey, { ruleId: rule.id, ...version, via: [], channelId: context.id, formerKey: true, flattened: null });
    }
  }
  // After the rule starts, so a loop they find keeps the order they give it.
  for (const { address, context, exposedBy } of addressStarts.values()) {
    // Only loops: whatever else the address now reaches, the operator meant to take it away.
    for (const walk of await follow(null, address, context)) {
      if (walk.cycle !== null) addLoop(walk);
      // A keep-the-rest prefix now answering the address may be answering its own bare source.
      const first = walk.hops[0];
      if (first !== undefined) mayBeLeft(first, context, exposedBy);
    }
  }
  /** Each rule left once, whatever the number of channels it is left on, with every rule that exposed it. */
  const left = new Map<string, { rule: GraphRule; via: string; exposedBy: Set<string> }>();
  for (const { rule, context, exposedBy } of leftBehind.values()) {
    const via = await keepRemainderChainOf(rule, context);
    if (via === null) continue;
    const known = left.get(rule.id) ?? { rule, via, exposedBy: new Set<string>() };
    for (const id of exposedBy) known.exposedBy.add(id);
    left.set(rule.id, known);
  }
  for (const { rule, via, exposedBy } of left.values()) {
    warnings.push({
      ruleId: rule.id,
      code: 'KEEP_REMAINDER_CHAIN_LEFT',
      via: [via],
      left: { source: rule.sourceDisplay ?? rule.sourcePath, languageCode: rule.languageCode },
      exposedBy: [...exposedBy],
    });
  }
  const preexisting: string[][] = [];
  for (const [key, loop] of loops) {
    const requests = loopRequests.get(key);
    if (requests === undefined || loop.some((id) => changed.has(id))) continue;
    if (await answeredBefore(requests)) preexisting.push(loop);
  }
  return { loops: [...loops.values()], preexisting, sources, chains: [...chains.values()], warnings };

  /** Whether the graph before the change answers every request of a cycle with the same rule. */
  async function answeredBefore(requests: readonly CycleRequest[]): Promise<boolean> {
    for (const { ruleId, channel, path, search, language } of requests) {
      const { map } = await rulesBefore(channel.id);
      if (matchRedirect(map, { rawPath: path, search, language })?.ruleId !== ruleId) return false;
    }
    return true;
  }

  /**
   * The first hop of the unflattenable chain a keep-the-rest prefix makes on `context` after the
   * change (amendment N2): it answers its own bare source, and its target reaches a non-prefix rule.
   * `null` when it makes none.
   */
  async function keepRemainderChainOf(rule: GraphRule, context: GraphChannel): Promise<string | null> {
    if (!(await answersOwnBareSource(rule, context))) return null;
    const target = staticTarget(rule);
    if (target === null || highestCaptureReference(target) > 0) return null;
    const first = firstLocation(rule, target, context);
    if (first === null) return null;
    for (const walk of await follow(rule, first, context)) {
      const chain = chainOf(rule, walk, context, true);
      if (chain?.unflattenable !== undefined) return chain.counting[1]?.id ?? null;
    }
    return null;
  }

  /**
   * Whether a keep-the-rest prefix rule answers its own bare source on `context` — under its
   * language's prefix for a language rule — in any language the address parses to (amendment N2).
   * A more specific rule intercepting it means no visitor takes the two hops.
   */
  async function answersOwnBareSource(rule: GraphRule, context: GraphChannel): Promise<boolean> {
    if (rule.matchType !== 'prefix' || !rule.keepRemainder) return false;
    const location = firstLocation(rule, rule.sourcePath, context);
    if (location === null) return false;
    const { map } = await channelRules(context.id);
    return hopLanguages(location, context).some(
      (language) => matchRedirect(map, { rawPath: location, search: '', language })?.ruleId === rule.id,
    );
  }

  /** Where a rule's target is first requested on `context`: under its language's prefix for a language rule. */
  function firstLocation(rule: GraphRule, target: string, context: GraphChannel): string | null {
    return rule.languageCode === null ? target : underLanguage(target, rule.languageCode, context);
  }

  /**
   * Every walk from `start` sending to `target`: one per language branch the hops parse into.
   * Branches whose decision is the same are walked once. With no `start`, `target` is a request
   * nothing sent: the walk begins at the rule that answers it.
   */
  async function follow(start: GraphRule | null, target: string, context: GraphChannel): Promise<Walk[]> {
    const walks: Walk[] = [];
    let stepsLeft = MAX_STEPS;
    let exhausted = false;
    const walkNumber = walksStarted++;
    const seen = new Map<string, number>(start === null ? [] : [[`${start.id}@${context.id}`, 0]]);
    await go(start === null ? [] : [start], start === null ? [] : [null], [{ location: target, channel: context }], seen, target, context);
    return walks;

    /** `answered[i]`: the request `hops[i]` answered; `null` for the start rule, which none did. */
    async function go(
      hops: readonly GraphRule[],
      answered: readonly (CycleRequest | null)[],
      steps: ReadonlyArray<{ location: string; channel: GraphChannel }>,
      visited: ReadonlyMap<string, number>,
      location: string,
      channel: GraphChannel,
    ): Promise<void> {
      if (exhausted) return;
      if (stepsLeft > 0) input.onWalkStep?.(MAX_STEPS - stepsLeft + 1, walkNumber);
      if (--stepsLeft < 0) {
        // One walk stands for every branch cut off: refused as a loop through the rules it took.
        exhausted = true;
        walks.push({ hops: [...hops], steps, cycle: hops.map((hop) => hop.id), cycleRequests: null, end: { kind: 'gone' } });
        return;
      }
      if (hops.length > MAX_HOPS) {
        walks.push({ hops: [...hops], steps, cycle: hops.map((hop) => hop.id), cycleRequests: null, end: { kind: 'gone' } });
        return;
      }
      const step = locate(location, channel, channelByHost);
      if (step === null) {
        walks.push({ hops: [...hops], steps, cycle: null, cycleRequests: null, end: { kind: 'external', location } });
        return;
      }
      const rules = await channelRules(step.channel.id);
      const taken = new Set<string>();
      for (const language of hopLanguages(step.path, step.channel, step.search)) {
        const decision: RedirectDecision | null = matchRedirect(rules.map, { rawPath: step.path, search: step.search, language });
        if (decision === null) {
          const absolute = step.channel.id !== context.id;
          walks.push({ hops: [...hops], steps, cycle: null, cycleRequests: null, end: { kind: 'location', path: `${step.path}${step.search}`, channel: step.channel, absolute, language } });
          continue;
        }
        const branchKey = decision.kind === 'redirect' ? `${decision.ruleId} ${decision.location}` : `${decision.ruleId} ${decision.kind}`;
        if (taken.has(branchKey)) continue;
        taken.add(branchKey);
        const hit = rules.byId.get(decision.ruleId);
        if (hit === undefined) {
          walks.push({ hops: [...hops], steps, cycle: null, cycleRequests: null, end: { kind: 'location', path: step.path, channel: step.channel, absolute: false, language } });
          continue;
        }
        const key = `${hit.id}@${step.channel.id}`;
        const request: CycleRequest = { ruleId: hit.id, channel: step.channel, path: step.path, search: step.search, language };
        const at = visited.get(key);
        if (at !== undefined) {
          // The request closing the cycle answered `hops[at]`; the rest of the cycle answered their own.
          const rest = answered.slice(at + 1);
          const cycleRequests = rest.every((r): r is CycleRequest => r !== null) ? [request, ...rest] : null;
          walks.push({ hops: [...hops], steps, cycle: hops.slice(at).map((hop) => hop.id), cycleRequests, end: { kind: 'gone' } });
          continue;
        }
        const next = [...hops, hit];
        if (decision.kind === 'gone') {
          walks.push({ hops: next, steps, cycle: null, cycleRequests: null, end: { kind: 'gone' } });
          continue;
        }
        if (decision.kind === 'entity') {
          walks.push({ hops: next, steps, cycle: null, cycleRequests: null, end: { kind: 'entity', entityType: decision.entityType, entityId: decision.entityId } });
          continue;
        }
        const branchVisited = new Map(visited);
        branchVisited.set(key, hops.length);
        await go(next, [...answered, request], [...steps, { location: decision.location, channel: step.channel }], branchVisited, decision.location, step.channel);
      }
    }
  }

  /**
   * The chain a walk makes, counted as far as the keep-the-rest rule allows; `null` when none. A
   * keep-the-rest prefix whose first hop is not a prefix rule is a chain only for its bare source,
   * and only while it answers that source itself (`bare`): nothing can flatten it (amendment N2).
   */
  function chainOf(
    rule: GraphRule,
    walk: Walk,
    context: GraphChannel,
    bare: boolean,
  ): { counting: readonly GraphRule[]; flattened: GraphChain['flattened']; unflattenable?: 'keep_remainder' } | null {
    if (walk.hops.length <= 1) return null;
    // A keep-the-rest prefix: only prefix hops answer every address it sends (review item 4).
    let carry = rule.matchType === 'prefix' && rule.keepRemainder;
    let counted = 0;
    for (const hop of walk.hops.slice(1)) {
      if (carry && hop.matchType !== 'prefix') break;
      counted++;
      carry = carry && hop.keepRemainder;
    }
    if (counted === 0) {
      if (!bare) return null;
      return { counting: walk.hops.slice(0, 2), flattened: null, unflattenable: 'keep_remainder' };
    }
    return { counting: walk.hops.slice(0, counted + 1), flattened: flatten(rule, walk, counted, carry, context) };
  }

  /**
   * The upstream rule rewritten past `counted` hops: to the walk's end when it counted them all,
   * else to where the last counted hop sends. The rest is kept when every counted hop kept it.
   */
  function flatten(upstream: GraphRule, walk: Walk, counted: number, carry: boolean, context: GraphChannel): GraphChain['flattened'] {
    const permanent = walk.hops.slice(0, counted + 1).every((hop) => PERMANENT.has(hop.statusCode));
    const statusCode: Status = permanent ? upstream.statusCode : 302;
    if (counted < walk.hops.length - 1) {
      const at = walk.steps[counted];
      if (at === undefined) return null;
      const step = locate(at.location, at.channel, channelByHost);
      if (step === null) return { target: { kind: 'url', url: at.location }, statusCode };
      return pathOrUrl(`${step.path}${step.search}`, step.channel, context, carry, statusCode);
    }
    const end = walk.end;
    if (end.kind === 'gone') return { target: { kind: 'none' }, statusCode: 410 };
    if (end.kind === 'entity') return { target: { kind: 'entity', entityType: end.entityType, entityId: end.entityId }, statusCode };
    if (end.kind === 'external') return { target: { kind: 'url', url: end.location }, statusCode };
    return pathOrUrl(end.path, end.channel, context, carry, statusCode);
  }
}

/**
 * The requests a rule answers, as paths with their query: an exact rule's source (with the
 * parameters a `match` rule requires), a prefix rule's source and one placeholder segment below
 * it, a pattern rule's source with each wildcard a placeholder segment. A language rule's are
 * logical paths, put under its language's prefix by the caller.
 */
export function answeredAddresses(rule: Pick<GraphRule, 'matchType' | 'sourcePath' | 'queryHandling' | 'sourceQuery'>): string[] {
  const query =
    rule.queryHandling === 'match' && rule.sourceQuery !== null && rule.sourceQuery.length > 0
      ? `?${rule.sourceQuery.map(([key, value]) => `${key}=${value}`).join('&')}`
      : '';
  if (rule.matchType === 'exact') return [`${rule.sourcePath}${query}`];
  if (rule.matchType === 'pattern') return [rule.sourcePath.replace(/\*\*?/g, CAPTURE_SENTINEL)];
  const below = rule.sourcePath === '/' ? `/${CAPTURE_SENTINEL}` : `${rule.sourcePath}/${CAPTURE_SENTINEL}`;
  return [rule.sourcePath, below];
}

/** Whether two states of a rule answer the same requests: source, query, match type, language and scope. */
function sameMatch(a: GraphRule, b: GraphRule): boolean {
  return (
    a.salesChannelId === b.salesChannelId &&
    a.languageCode === b.languageCode &&
    a.matchType === b.matchType &&
    a.sourcePath === b.sourcePath &&
    a.sourcePathFolded === b.sourcePathFolded &&
    a.queryHandling === b.queryHandling &&
    JSON.stringify(a.sourceQuery) === JSON.stringify(b.sourceQuery)
  );
}

function sameChain(
  a: { counting: readonly GraphRule[]; flattened: GraphChain['flattened']; unflattenable?: 'keep_remainder' },
  b: { counting: readonly GraphRule[]; flattened: GraphChain['flattened']; unflattenable?: 'keep_remainder' },
): boolean {
  return (
    a.unflattenable === b.unflattenable &&
    a.counting.length === b.counting.length &&
    a.counting.every((hop, i) => hop.id === b.counting[i]?.id) &&
    JSON.stringify(a.flattened) === JSON.stringify(b.flattened)
  );
}

function pathOrUrl(path: string, channel: GraphChannel, context: GraphChannel, carry: boolean, statusCode: Status): GraphChain['flattened'] {
  if (channel.id === context.id) return { target: { kind: 'path', path, keepRemainder: carry }, statusCode };
  const host = channel.hosts[0];
  return host === undefined ? null : { target: { kind: 'url', url: `https://${host}${path}` }, statusCode };
}

type WalkEnd =
  | {
      readonly kind: 'location';
      readonly path: string;
      readonly channel: GraphChannel;
      readonly absolute: boolean;
      /** The language the address was matched with; `null` for a file or a language-neutral path. */
      readonly language: HopLanguage | null;
    }
  | { readonly kind: 'external'; readonly location: string }
  | { readonly kind: 'gone' }
  | { readonly kind: 'entity'; readonly entityType: string; readonly entityId: string };

interface Walk {
  readonly hops: readonly GraphRule[];
  /** `steps[i]`: the location `hops[i]` sends to, and the channel it is a request on. */
  readonly steps: ReadonlyArray<{ readonly location: string; readonly channel: GraphChannel }>;
  readonly cycle: string[] | null;
  /** The request each rule of `cycle` answered, in cycle order; `null` without a cycle or past the hop limit. */
  readonly cycleRequests: readonly CycleRequest[] | null;
  readonly end: WalkEnd;
}

/** A request a rule of a walk answered: on which channel, what path and query, in which language. */
interface CycleRequest {
  readonly ruleId: string;
  readonly channel: GraphChannel;
  readonly path: string;
  readonly search: string;
  readonly language: HopLanguage | null;
}

/** The target a rule sends to, when it starts an edge: a path or an absolute URL. */
function staticTarget(rule: GraphRule): string | null {
  if (rule.statusCode === 410) return null;
  if (rule.targetKind === 'path') return rule.targetPath;
  if (rule.targetKind === 'url') return rule.targetUrl;
  return null;
}

/** Where a location is a request: its channel and its path and query; `null` for an external host. */
export function locate(
  location: string,
  current: GraphChannel,
  channelByHost: ReadonlyMap<string, GraphChannel>,
): { channel: GraphChannel; path: string; search: string } | null {
  let channel = current;
  let rest = location;
  if (!location.startsWith('/')) {
    const host = httpsTargetHost(location, [...channelByHost.keys()]);
    if (typeof host !== 'string') return null;
    const owner = channelByHost.get(host);
    if (owner === undefined) return null;
    channel = owner;
    const afterScheme = location.slice('https://'.length);
    const slash = afterScheme.search(/[/?#]/);
    rest = slash < 0 ? '/' : afterScheme.slice(slash);
    if (!rest.startsWith('/')) rest = `/${rest}`;
  }
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const q = rest.indexOf('?');
  return { channel, path: q < 0 ? rest : rest.slice(0, q), search: q < 0 ? '' : rest.slice(q) };
}

/** A rule as the matcher reads it on a channel: its source folded unless the channel is case-sensitive. */
function descriptor(channelId: string, caseSensitive: boolean) {
  return (rule: GraphRule): RedirectRuleDescriptor => ({
    id: rule.id,
    scope: rule.salesChannelId === channelId ? 'channel' : 'all',
    matchType: rule.matchType,
    sourcePath: caseSensitive ? rule.sourcePath : rule.sourcePathFolded,
    sourceQuery: rule.sourceQuery ?? [],
    languageCode: rule.languageCode,
    status: rule.statusCode,
    queryHandling: rule.queryHandling,
    keepRemainder: rule.keepRemainder,
    createdAt: rule.createdAt.toISOString(),
    target:
      rule.targetKind === 'path'
        ? { kind: 'path', path: rule.targetPath ?? '/' }
        : rule.targetKind === 'url'
          ? { kind: 'url', url: rule.targetUrl ?? '' }
          : rule.targetKind === 'entity'
            ? { kind: 'entity', entityType: rule.targetEntityType ?? '', entityId: rule.targetEntityId ?? '' }
            : { kind: 'none' },
  });
}

function rotateToChanged(cycle: readonly string[], changed: ReadonlySet<string>): string[] {
  const at = cycle.findIndex((id) => changed.has(id));
  return at <= 0 ? [...cycle] : [...cycle.slice(at), ...cycle.slice(0, at)];
}

function canonicalCycle(cycle: readonly string[]): string {
  return [...cycle].sort().join(',');
}
