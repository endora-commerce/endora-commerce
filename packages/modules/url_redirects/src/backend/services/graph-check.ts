import {
  addressClassKey,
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

/** A channel, with the storefront hosts that belong to it (IDNA ASCII). */
export interface GraphChannel {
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
}

export interface GraphReport {
  /** Each cycle once, in cycle order, starting at a changed rule. */
  readonly loops: string[][];
  readonly chains: GraphChain[];
  /** A pattern target whose sentinel substitution matches a rule: the concrete values are unknown. */
  readonly warnings: { readonly ruleId: string; readonly code: 'PATTERN_TARGET_MAY_CHAIN' }[];
}

export interface GraphCheckInput {
  /**
   * The rules being saved, in their draft state; each replaces the stored rule with its id. A
   * disabled draft is a rule leaving the graph.
   */
  readonly changed: readonly GraphRule[];
  readonly store: GraphRuleStore;
  readonly channels: readonly GraphChannel[];
  /** Every host an absolute target may name (research R-6). */
  readonly allowedHosts: readonly string[];
  readonly classify?: PathClassifier;
}

const MAX_HOPS = 20;
const CAPTURE_SENTINEL = 'url-redirect-capture';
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
 * segment, and a hit is only a warning. Entity and 410 rules start no edge.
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
 * Simplification, stated so the compile (which owns step 6) can be held to more: a language rule's
 * target is matched as its logical path with no language prefix.
 */
export async function checkRuleGraph(input: GraphCheckInput): Promise<GraphReport> {
  const drafts = new Map(input.changed.map((rule) => [rule.id, rule]));
  const changed = new Set(drafts.keys());
  /** Stored rules with the drafts applied; `channelId === null` reads the absolute-target set. */
  const overlay = (stored: readonly GraphRule[], channelId: string | null): GraphRule[] => {
    const out = stored.filter((rule) => !drafts.has(rule.id));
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

  // What to walk: each changed rule on its channels, and each stored rule feeding a changed rule's source.
  const starts = new Map<string, { rule: GraphRule; context: GraphChannel }>();
  for (const rule of drafts.values()) {
    if (!rule.enabled) continue;
    for (const context of contextsOf(rule)) starts.set(`${rule.id}@${context.id}`, { rule, context });
  }
  for (const rule of drafts.values()) {
    if (!rule.enabled) continue;
    for (const context of contextsOf(rule)) {
      const own = mapOf(context.id, [rule]);
      const candidates = [...(await channelRules(context.id)).rules, ...(await absoluteTargets())];
      for (const candidate of candidates) {
        if (changed.has(candidate.id)) continue;
        const target = staticTarget(candidate);
        if (target === null || highestCaptureReference(target) > 0) continue;
        for (const from of contextsOf(candidate)) {
          const step = locate(target, from, channelByHost);
          if (step === null || step.channel.id !== context.id) continue;
          if (matchRedirect(own, request(step.path, step.search, candidate.languageCode)) !== null) {
            starts.set(`${candidate.id}@${from.id}`, { rule: candidate, context: from });
          }
        }
      }
    }
  }

  const loops = new Map<string, string[]>();
  const chains = new Map<string, GraphChain>();
  const warnings: GraphReport['warnings'] = [];

  for (const { rule, context } of starts.values()) {
    const start = staticTarget(rule);
    if (start === null) continue;
    if (highestCaptureReference(start) > 0) {
      if (!changed.has(rule.id)) continue;
      const probe = start.replace(/\$[1-9]/g, CAPTURE_SENTINEL);
      const step = locate(probe, context, channelByHost);
      const map = step === null ? null : (await channelRules(step.channel.id)).map;
      if (step !== null && map !== null && matchRedirect(map, request(step.path, step.search, rule.languageCode)) !== null) {
        if (!warnings.some((w) => w.ruleId === rule.id)) warnings.push({ ruleId: rule.id, code: 'PATTERN_TARGET_MAY_CHAIN' });
      }
      continue;
    }
    const walk = await follow(rule, start, context);
    if (!walk.hops.some((hop) => changed.has(hop.id))) continue;
    if (walk.cycle !== null) {
      const cycle = rotateToChanged(walk.cycle, changed);
      const key = canonicalCycle(cycle);
      if (!loops.has(key)) loops.set(key, cycle);
      continue;
    }
    const chainKey = `${rule.id}@${context.id}`;
    const version = rule.version === undefined ? {} : { version: rule.version };
    if (walk.hops.length > 1) {
      // A keep-the-rest prefix: only prefix hops answer every address it sends (review item 4).
      let carry = rule.matchType === 'prefix' && rule.keepRemainder;
      let counted = 0;
      for (const hop of walk.hops.slice(1)) {
        if (carry && hop.matchType !== 'prefix') break;
        counted++;
        carry = carry && hop.keepRemainder;
      }
      const counting = walk.hops.slice(0, counted + 1);
      if (counted === 0 || !counting.some((hop) => changed.has(hop.id))) continue;
      chains.set(chainKey, {
        ruleId: rule.id,
        ...version,
        via: counting.slice(1).map((hop) => hop.id),
        channelId: context.id,
        formerKey: false,
        flattened: flatten(rule, walk, counted, carry, context),
      });
      continue;
    }
    // No rule answers the target: is it a former key an owner keeps?
    if (input.classify !== undefined && walk.end.kind === 'location' && walk.end.channel.id === context.id && walk.end.absolute === false) {
      const normalized = normalizeRequestPath(walk.end.path, { caseSensitive: context.caseSensitive });
      if (normalized === null) continue;
      const logicalPath = joinSegments(normalized.folded);
      const languageCode = rule.languageCode ?? context.defaultLanguage;
      const classes = await input.classify(context.id, [{ languageCode, logicalPath }]);
      if (classes.get(addressClassKey(languageCode, logicalPath)) === 'former') {
        chains.set(chainKey, { ruleId: rule.id, ...version, via: [], channelId: context.id, formerKey: true, flattened: null });
      }
    }
  }
  return { loops: [...loops.values()], chains: [...chains.values()], warnings };

  async function follow(start: GraphRule, target: string, context: GraphChannel): Promise<Walk> {
    const hops: GraphRule[] = [start];
    const steps: Array<{ location: string; channel: GraphChannel }> = [{ location: target, channel: context }];
    const seen = new Map<string, number>([[`${start.id}@${context.id}`, 0]]);
    let location = target;
    let channel = context;
    for (let i = 0; i < MAX_HOPS; i++) {
      const step = locate(location, channel, channelByHost);
      if (step === null) return { hops, steps, cycle: null, end: { kind: 'external', location } };
      const rules = await channelRules(step.channel.id);
      const decision: RedirectDecision | null = matchRedirect(rules.map, request(step.path, step.search, start.languageCode));
      if (decision === null) {
        const end = { kind: 'location' as const, path: `${step.path}${step.search}`, channel: step.channel, absolute: step.channel.id !== context.id };
        return { hops, steps, cycle: null, end };
      }
      const hit = rules.byId.get(decision.ruleId);
      if (hit === undefined) return { hops, steps, cycle: null, end: { kind: 'location', path: step.path, channel: step.channel, absolute: false } };
      const key = `${hit.id}@${step.channel.id}`;
      const at = seen.get(key);
      if (at !== undefined) return { hops, steps, cycle: hops.slice(at).map((hop) => hop.id), end: { kind: 'gone' } };
      seen.set(key, hops.length);
      hops.push(hit);
      if (decision.kind === 'gone') return { hops, steps, cycle: null, end: { kind: 'gone' } };
      if (decision.kind === 'entity') {
        return { hops, steps, cycle: null, end: { kind: 'entity', entityType: decision.entityType, entityId: decision.entityId } };
      }
      location = decision.location;
      channel = step.channel;
      steps.push({ location, channel });
    }
    return { hops, steps, cycle: hops.map((hop) => hop.id), end: { kind: 'gone' } };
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

function pathOrUrl(path: string, channel: GraphChannel, context: GraphChannel, carry: boolean, statusCode: Status): GraphChain['flattened'] {
  if (channel.id === context.id) return { target: { kind: 'path', path, keepRemainder: carry }, statusCode };
  const host = channel.hosts[0];
  return host === undefined ? null : { target: { kind: 'url', url: `https://${host}${path}` }, statusCode };
}

type WalkEnd =
  | { readonly kind: 'location'; readonly path: string; readonly channel: GraphChannel; readonly absolute: boolean }
  | { readonly kind: 'external'; readonly location: string }
  | { readonly kind: 'gone' }
  | { readonly kind: 'entity'; readonly entityType: string; readonly entityId: string };

interface Walk {
  readonly hops: GraphRule[];
  /** `steps[i]`: the location `hops[i]` sends to, and the channel it is a request on. */
  readonly steps: ReadonlyArray<{ readonly location: string; readonly channel: GraphChannel }>;
  readonly cycle: string[] | null;
  readonly end: WalkEnd;
}

/** The target a rule sends to, when it starts an edge: a path or an absolute URL. */
function staticTarget(rule: GraphRule): string | null {
  if (rule.statusCode === 410) return null;
  if (rule.targetKind === 'path') return rule.targetPath;
  if (rule.targetKind === 'url') return rule.targetUrl;
  return null;
}

/** Where a location is a request: its channel and its path and query; `null` for an external host. */
function locate(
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

function request(path: string, search: string, languageCode: string | null) {
  return {
    rawPath: path,
    search,
    language: languageCode === null ? null : { code: languageCode, logicalPath: path, prefix: '' },
  };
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
