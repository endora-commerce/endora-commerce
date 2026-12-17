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
  readonly sourcePath: string;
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
  readonly createdAt: Date;
}

/** A channel, with the storefront hosts that belong to it (IDNA ASCII). */
export interface GraphChannel {
  readonly id: string;
  readonly defaultLanguage: string;
  readonly hosts: readonly string[];
}

/** Which (language, logical path) pairs are a live address or a former key an owner keeps. */
export type PathClassifier = (
  channelId: string,
  items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
) => Promise<ReadonlyMap<string, AddressClass>>;

export type FlattenedTarget =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'entity'; readonly entityType: string; readonly entityId: string }
  | { readonly kind: 'none' };

/** An edge without a cycle: the upstream rule, the rules its target passes through, and where it ends. */
export interface GraphChain {
  readonly ruleId: string;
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
  /** The draft set: existing rules with the changed ones applied. Disabled rules are ignored. */
  readonly rules: readonly GraphRule[];
  /** Only loops and chains that involve one of these are reported. */
  readonly changedIds: ReadonlySet<string>;
  readonly channels: readonly GraphChannel[];
  /** Every host an absolute target may name (research R-6). */
  readonly allowedHosts: readonly string[];
  readonly classify?: PathClassifier;
}

const MAX_HOPS = 20;
const CAPTURE_SENTINEL = 'url-redirect-capture';
const PERMANENT = new Set([301, 308]);

/**
 * The one graph check of research R-12, used on a single save (and, later, on import): for each
 * rule with a path target, or a same-platform absolute target, the matcher runs on the target as a
 * request — on the rule's channel, or for an absolute target on **the channel its host belongs
 * to** — and follows what answers it. A revisited rule is a loop; a hop without a cycle is a chain,
 * with the final target flattening would write (every hop permanent ⇒ the upstream status, else
 * 302). A path target no rule answers is classified, so a product or blog former key is a chain
 * through its owner. A pattern target with captures is tried with a sentinel segment, and a hit is
 * only a warning. Entity and 410 rules start no edge.
 *
 * Simplifications, stated so the compile (which owns step 6) can be held to more: every path is
 * matched case-insensitively, and a language rule's target is matched as its logical path with no
 * language prefix.
 */
export async function checkRuleGraph(input: GraphCheckInput): Promise<GraphReport> {
  const enabled = input.rules.filter((rule) => rule.enabled);
  const byId = new Map(enabled.map((rule) => [rule.id, rule]));
  const channelByHost = new Map<string, GraphChannel>();
  for (const channel of input.channels) for (const host of channel.hosts) if (!channelByHost.has(host)) channelByHost.set(host, channel);
  const maps = new Map<string, CompiledRedirectMap>();
  const mapFor = (channelId: string): CompiledRedirectMap => {
    let map = maps.get(channelId);
    if (map === undefined) {
      const rules = enabled.filter((rule) => rule.salesChannelId === null || rule.salesChannelId === channelId).map(descriptor(channelId));
      map = buildRedirectMap(
        { channelId, revision: 0, caseSensitive: false, notFoundLog: false, allowedHosts: input.allowedHosts, languages: [] },
        rules,
      );
      maps.set(channelId, map);
    }
    return map;
  };

  const loops = new Map<string, string[]>();
  const chains = new Map<string, GraphChain>();
  const warnings: GraphReport['warnings'] = [];
  const changed = input.changedIds;

  for (const rule of enabled) {
    const contexts = rule.salesChannelId === null ? input.channels : input.channels.filter((c) => c.id === rule.salesChannelId);
    const start = staticTarget(rule);
    if (start === null) continue;
    if (highestCaptureReference(start) > 0) {
      if (!changed.has(rule.id)) continue;
      const probe = start.replace(/\$[1-9]/g, CAPTURE_SENTINEL);
      const hits = contexts.some((context) => {
        const step = locate(probe, context, channelByHost);
        return step !== null && matchRedirect(mapFor(step.channel.id), request(step.path, step.search, rule.languageCode)) !== null;
      });
      if (hits) warnings.push({ ruleId: rule.id, code: 'PATTERN_TARGET_MAY_CHAIN' });
      continue;
    }
    for (const context of contexts) {
      const walk = follow(rule, start, context);
      const involved = walk.hops.some((hop) => changed.has(hop.id));
      if (!involved) continue;
      if (walk.cycle !== null) {
        const cycle = rotateToChanged(walk.cycle, changed);
        const key = canonicalCycle(cycle);
        if (!loops.has(key)) loops.set(key, cycle);
        continue;
      }
      const via = walk.hops.slice(1).map((hop) => hop.id);
      const chainKey = `${rule.id}@${context.id}`;
      if (via.length > 0) {
        chains.set(chainKey, {
          ruleId: rule.id,
          via,
          channelId: context.id,
          formerKey: false,
          flattened: flatten(rule, walk, context),
        });
        continue;
      }
      // No rule answers the target: is it a former key an owner keeps?
      if (input.classify !== undefined && walk.end.kind === 'location' && walk.end.channel.id === context.id && walk.end.absolute === false) {
        const normalized = normalizeRequestPath(walk.end.path, { caseSensitive: false });
        if (normalized === null) continue;
        const logicalPath = joinSegments(normalized.folded);
        const languageCode = rule.languageCode ?? context.defaultLanguage;
        const classes = await input.classify(context.id, [{ languageCode, logicalPath }]);
        if (classes.get(addressClassKey(languageCode, logicalPath)) === 'former') {
          chains.set(chainKey, { ruleId: rule.id, via: [], channelId: context.id, formerKey: true, flattened: null });
        }
      }
    }
  }
  return { loops: [...loops.values()], chains: [...chains.values()], warnings };

  function follow(start: GraphRule, target: string, context: GraphChannel): Walk {
    const hops: GraphRule[] = [start];
    const seen = new Map<string, number>([[`${start.id}@${context.id}`, 0]]);
    let location = target;
    let channel = context;
    for (let i = 0; i < MAX_HOPS; i++) {
      const step = locate(location, channel, channelByHost);
      if (step === null) return { hops, cycle: null, end: { kind: 'external', location } };
      const decision: RedirectDecision | null = matchRedirect(mapFor(step.channel.id), request(step.path, step.search, start.languageCode));
      if (decision === null) {
        return { hops, cycle: null, end: { kind: 'location', path: `${step.path}${step.search}`, channel: step.channel, absolute: step.channel.id !== context.id } };
      }
      const hit = byId.get(decision.ruleId);
      if (hit === undefined) return { hops, cycle: null, end: { kind: 'location', path: step.path, channel: step.channel, absolute: false } };
      const key = `${hit.id}@${step.channel.id}`;
      const at = seen.get(key);
      if (at !== undefined) return { hops, cycle: hops.slice(at).map((hop) => hop.id), end: { kind: 'gone' } };
      seen.set(key, hops.length);
      hops.push(hit);
      if (decision.kind === 'gone') return { hops, cycle: null, end: { kind: 'gone' } };
      if (decision.kind === 'entity') {
        return { hops, cycle: null, end: { kind: 'entity', entityType: decision.entityType, entityId: decision.entityId } };
      }
      location = decision.location;
      channel = step.channel;
    }
    return { hops, cycle: hops.map((hop) => hop.id), end: { kind: 'gone' } };
  }

  function flatten(upstream: GraphRule, walk: Walk, context: GraphChannel): GraphChain['flattened'] {
    const permanent = walk.hops.every((hop) => PERMANENT.has(hop.statusCode));
    const statusCode = permanent ? (upstream.statusCode as 301 | 308) : 302;
    const end = walk.end;
    if (end.kind === 'gone') return { target: { kind: 'none' }, statusCode: 410 };
    if (end.kind === 'entity') return { target: { kind: 'entity', entityType: end.entityType, entityId: end.entityId }, statusCode };
    if (end.kind === 'external') return { target: { kind: 'url', url: end.location }, statusCode };
    if (end.channel.id === context.id) return { target: { kind: 'path', path: end.path }, statusCode };
    const host = end.channel.hosts[0];
    return host === undefined ? null : { target: { kind: 'url', url: `https://${host}${end.path}` }, statusCode };
  }
}

type WalkEnd =
  | { readonly kind: 'location'; readonly path: string; readonly channel: GraphChannel; readonly absolute: boolean }
  | { readonly kind: 'external'; readonly location: string }
  | { readonly kind: 'gone' }
  | { readonly kind: 'entity'; readonly entityType: string; readonly entityId: string };

interface Walk {
  readonly hops: GraphRule[];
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

function descriptor(channelId: string) {
  return (rule: GraphRule): RedirectRuleDescriptor => ({
    id: rule.id,
    scope: rule.salesChannelId === channelId ? 'channel' : 'all',
    matchType: rule.matchType,
    sourcePath: rule.sourcePath,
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
