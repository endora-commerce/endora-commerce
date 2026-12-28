import { buildRedirectMap, matchRedirect, type RedirectRuleDescriptor } from '@endora-commerce/contracts';
import { answeredAddresses, GRAPH_WALK_MAX_STEPS, locate, MAX_HOPS, type GraphChannel, type GraphRule } from './graph-check.js';
import { hopLanguages, underLanguage, type HopLanguage } from './hop-language.js';

/**
 * Research R-12 step 3, amended for issue #3280 (T147) — the loops among the rules a compile is
 * about to put in force. The check at save cannot see all of them: a record's address moves without
 * any rule being saved. The walk is the save check's (`graph-check.ts`), over the compiled
 * targets: captures, a kept rest, every language branch and the channel's own hosts included.
 */

/** A rule as the walk reads it. */
export interface WalkedRule {
  readonly rule: Pick<GraphRule, 'id' | 'matchType' | 'sourcePath' | 'queryHandling' | 'sourceQuery' | 'languageCode'>;
  readonly tier: 'public' | 'lazy';
  /**
   * The compiled rule, a record's address in place of the record wherever the compile knows one: a
   * loop among the rules for signed-in buyers is found too. Never published.
   */
  readonly descriptor: RedirectRuleDescriptor;
}

/** A request a rule of a loop answers. */
export interface LoopRequest {
  readonly ruleId: string;
  readonly path: string;
  readonly languages: readonly (HopLanguage | null)[];
}

export interface RedirectLoop {
  /** Each rule once, in the order visitors meet them. */
  readonly ruleIds: readonly string[];
  readonly requests: readonly LoopRequest[];
}

/** The addresses kept per loop, to ask which are live pages. */
const MAX_LOOP_REQUESTS = 100;

interface Hop extends LoopRequest {
  readonly search: string;
}

/**
 * Every loop, each once, in the order of its rules' ids, whatever the order of `rules`.
 *
 * A request met again is a loop. A rule met again with another address is not yet one — `/p/**` →
 * `/$1` answers twice and ends — so an address that keeps changing is a loop past `MAX_HOPS`, where a
 * browser gives up as well.
 */
export function findLoops(
  rules: readonly WalkedRule[],
  header: Parameters<typeof buildRedirectMap>[0],
  channel: GraphChannel,
): RedirectLoop[] {
  const publicMap = buildRedirectMap(header, rules.filter((r) => r.tier === 'public').map((r) => r.descriptor));
  const lazySet = buildRedirectMap(header, rules.filter((r) => r.tier === 'lazy').map((r) => r.descriptor));
  const channelByHost = new Map(channel.hosts.map((host) => [host, channel]));
  const loops = new Map<string, { ruleIds: readonly string[]; requests: Hop[] }>();
  let stepsLeft = 0;

  const add = (hops: readonly Hop[]) => {
    const ruleIds = [...new Set(hops.map((hop) => hop.ruleId))];
    const key = [...ruleIds].sort().join(',');
    const known = loops.get(key);
    if (known === undefined) {
      loops.set(key, { ruleIds, requests: [...hops] });
      return;
    }
    // Another way into the same loop may answer at other addresses, one of them a live page's.
    for (const hop of hops) {
      if (known.requests.length >= MAX_LOOP_REQUESTS) return;
      if (!known.requests.some((r) => r.ruleId === hop.ruleId && r.path === hop.path)) known.requests.push(hop);
    }
  };

  const walk = (location: string, hops: readonly Hop[]): void => {
    if (--stepsLeft < 0) return;
    const step = locate(location, channel, channelByHost);
    if (step === null) return;
    const branches = new Map<string, { ruleId: string; location: string; languages: (HopLanguage | null)[] }>();
    for (const language of hopLanguages(step.path, channel, step.search)) {
      const request = { rawPath: step.path, search: step.search, language };
      const decision = matchRedirect(publicMap, request) ?? matchRedirect(lazySet, request);
      if (decision === null || decision.kind !== 'redirect') continue;
      const key = `${decision.ruleId} ${decision.location}`;
      const branch = branches.get(key);
      if (branch === undefined) branches.set(key, { ruleId: decision.ruleId, location: decision.location, languages: [language] });
      else branch.languages.push(language);
    }
    for (const branch of branches.values()) {
      const met = hops.findIndex((hop) => hop.ruleId === branch.ruleId && hop.path === step.path && hop.search === step.search);
      if (met >= 0) {
        add(hops.slice(met));
        continue;
      }
      if (hops.length >= MAX_HOPS) {
        const last = hops.map((hop) => hop.ruleId).lastIndexOf(branch.ruleId);
        if (last >= 0) add(hops.slice(last));
        continue;
      }
      walk(branch.location, [...hops, { ruleId: branch.ruleId, path: step.path, search: step.search, languages: branch.languages }]);
    }
  };

  // In id order: the rules are read from the store in no order, and the answer must not depend on it.
  for (const { rule, descriptor } of [...rules].sort((a, b) => (a.rule.id < b.rule.id ? -1 : 1))) {
    if (descriptor.target.kind !== 'path' && descriptor.target.kind !== 'url') continue;
    for (const address of answeredAddresses(rule)) {
      const start = rule.languageCode === null ? address : underLanguage(address, rule.languageCode, channel);
      if (start === null) continue;
      stepsLeft = GRAPH_WALK_MAX_STEPS;
      walk(start, []);
    }
  }
  return [...loops].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, loop]) => loop);
}

/** What {@link ruleToLeaveOut} reads of a rule of a loop. */
export interface LoopMember {
  readonly id: string;
  readonly tier: 'public' | 'lazy';
  readonly matchType: 'exact' | 'prefix' | 'pattern';
  readonly origin: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const BREADTH = { exact: 0, pattern: 1, prefix: 2 } as const;

/**
 * The one rule of a loop to leave out; the others stay in force. The first of these that separates
 * the rules decides, so every compile answers the same:
 *
 * 1. a rule answering at the address of a live page (`atLivePage`), restricted or not, so the page
 *    is shown to whoever may see it: of two, the public one, since a lazy rule hides no page;
 * 2. a rule of the lazy tier before a public one;
 * 3. an automatic rule before one an operator wrote;
 * 4. the narrowest: a single address, then a pattern, then a prefix;
 * 5. the one changed last, then created last, then the id.
 */
export function ruleToLeaveOut(members: readonly LoopMember[], atLivePage: ReadonlySet<string>): string {
  const rank = (m: LoopMember): readonly number[] => [
    atLivePage.has(m.id) ? 0 : 1,
    (m.tier === 'public') === atLivePage.has(m.id) ? 0 : 1,
    m.origin === 'automatic' ? 0 : 1,
    BREADTH[m.matchType],
    -m.updatedAt.getTime(),
    -m.createdAt.getTime(),
  ];
  const [first] = members
    .map((member) => ({ id: member.id, rank: rank(member) }))
    .sort((a, b) => {
      for (const [i, value] of a.rank.entries()) if (value !== b.rank[i]) return value - b.rank[i]!;
      return a.id < b.id ? 1 : -1;
    });
  return first!.id;
}
