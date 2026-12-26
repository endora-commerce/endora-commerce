import {
  addressClassKey,
  canonicalQueryKey,
  isTestableAddress,
  joinSegments,
  matchRedirect,
  normalizeRequestPath,
  URL_REDIRECT_TEST_MAX_HOPS,
  type CompiledRedirectMap,
  type QueryPair,
  type RedirectDecision,
  type UrlRedirectSimulatedRow,
  type UrlRedirectSimulateResponse,
  type UrlRedirectTestRow,
} from '@endora-commerce/contracts';
import { hopLanguages, type HopLanguage } from './hop-language.js';
import { languagesOf } from './rule.service.js';

/**
 * `specs/213-url-redirects/` T101, T105 (User Story 7 scenario 4; research R-9, R-20) — the
 * simulated tester: each address evaluated with the published matcher against a channel's public
 * map, then its lazy set, rule hop by rule hop, with no network request and no write.
 *
 * - A hop the public map answers with a path is followed; one it answers with an `https://`
 *   address ends the chain there (another site), and a `410` rule ends it as gone.
 * - A hop only the lazy set answers ends the row `restricted`: anonymous visitors get a 404 there,
 *   and signed-in visitors who may see the target a redirect (research R-20).
 * - An address requested twice is a loop; after {@link URL_REDIRECT_TEST_MAX_HOPS} hops a hop
 *   still answered by a rule is `too_many_hops`.
 * - An address no rule answers is asked about once, with every other such address, as a product
 *   or blog former key its owner redirects.
 * - The final address is compared with the expected target by {@link sameAddress}; with no
 *   expected target the row says what happened instead: redirected, gone, or no rule (issue #3131).
 * - A line that is no address (`isTestableAddress`) is `not_an_address`, whatever the maps say.
 *
 * The maps are arguments, so a draft of both tiers is evaluated as the compiled ones are.
 */

/** A line that is no address goes nowhere: no rule is asked and there is no final address. */
const NOWHERE: Walk = { tier: 'none', chain: [], finalUrl: '', finalStatus: null, end: 'ended', unanswered: null };

/** The channel facts the language parse needs. */
export interface SimulateChannel {
  readonly id: string;
  readonly languages: readonly string[];
  readonly defaultLanguage: string;
  readonly prefixDefaultLanguage: boolean;
}

/** Per `addressClassKey(language, logical path)`, the entity type of a former key its owner keeps. */
export type FormerKeyLookup = (
  items: ReadonlyArray<{ readonly languageCode: string; readonly logicalPath: string }>,
) => Promise<ReadonlyMap<string, string>>;

export interface SimulateInput {
  readonly channel: SimulateChannel;
  readonly publicMap: CompiledRedirectMap;
  readonly lazySet: CompiledRedirectMap;
  readonly rows: readonly UrlRedirectTestRow[];
  readonly formerKeys: FormerKeyLookup;
}

/** The path and query of an address, whatever host it names; a bare path gets its leading `/`. */
export function splitAddress(url: string): { path: string; search: string } {
  let rest = url.trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(rest);
  if (scheme !== null) rest = rest.slice(scheme[0].length) || '/';
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const q = rest.indexOf('?');
  const path = q < 0 ? rest : rest.slice(0, q);
  return { path: path.startsWith('/') ? path : `/${path}`, search: q < 0 ? '' : rest.slice(q) };
}

/** The origin of an absolute `http(s)` address, lower-cased; `null` for a path. */
function originOf(url: string): string | null {
  const match = /^(https?):\/\/([^/?#]*)/i.exec(url.trim());
  if (match === null) return null;
  return `${(match[1] as string).toLowerCase()}://${(match[2] as string).toLowerCase()}`;
}

/** The query's parameters in key, then value order: `canonicalQueryKey` reads them as a set only sorted. */
function queryPairs(search: string): QueryPair[] {
  const text = search.startsWith('?') ? search.slice(1) : search;
  if (text === '') return [];
  return text
    .split('&')
    .filter((part) => part !== '')
    .map((part) => {
      const eq = part.indexOf('=');
      return (eq < 0 ? [part, ''] : [part.slice(0, eq), part.slice(eq + 1)]) as QueryPair;
    })
    .sort(([ka, va], [kb, vb]) => (ka !== kb ? (ka < kb ? -1 : 1) : va < vb ? -1 : va > vb ? 1 : 0));
}

/**
 * Whether two addresses are the same after normalisation: the path as the matcher normalises it
 * (encoding, repeated and trailing slashes, case unless the channel is case-sensitive), the query
 * as a set of parameters, and the origin only when both name one.
 */
export function sameAddress(actual: string, expected: string, options: { readonly caseSensitive: boolean }): boolean {
  const a = splitAddress(actual);
  const b = splitAddress(expected);
  const originA = originOf(actual);
  const originB = originOf(expected);
  if (originA !== null && originB !== null && originA !== originB) return false;
  const pathA = normalizeRequestPath(a.path, options);
  const pathB = normalizeRequestPath(b.path, options);
  if (pathA === null || pathB === null) return a.path === b.path && a.search === b.search;
  const key = (segments: readonly string[]) => joinSegments(segments);
  const samePath = options.caseSensitive ? key(pathA.preserved) === key(pathB.preserved) : key(pathA.folded) === key(pathB.folded);
  return samePath && canonicalQueryKey(queryPairs(a.search)) === canonicalQueryKey(queryPairs(b.search));
}

type Hop = UrlRedirectSimulatedRow['chain'][number];

interface Walk {
  readonly tier: UrlRedirectSimulatedRow['tier'];
  readonly chain: Hop[];
  readonly finalUrl: string;
  readonly finalStatus: number | null;
  readonly end: 'ended' | 'loop' | 'too_many_hops' | 'restricted';
  /** The language parse of the address when no rule answered it at all. */
  readonly unanswered: HopLanguage | null;
}

function statusOf(decision: RedirectDecision): number {
  return decision.kind === 'gone' ? 410 : decision.status;
}

function walk(input: SimulateInput, url: string): Walk {
  const channelLanguages = languagesOf(input.channel);
  const caseSensitive = input.publicMap.caseSensitive;
  const chain: Hop[] = [];
  const seen = new Set<string>();
  let tier: Walk['tier'] = 'none';
  let current = splitAddress(url);
  let currentUrl = `${current.path}${current.search}`;
  for (;;) {
    const normalized = normalizeRequestPath(current.path, { caseSensitive });
    seen.add(`${normalized === null ? current.path : joinSegments(normalized.folded)}${current.search}`);
    const language = hopLanguages(current.path, channelLanguages, current.search)[0] ?? null;
    const request = { rawPath: current.path, search: current.search, language };
    const hit = matchRedirect(input.publicMap, request);
    if (hit === null) {
      const lazy = matchRedirect(input.lazySet, request);
      if (lazy !== null) {
        if (chain.length === 0) tier = 'lazy';
        chain.push({ url: currentUrl, status: statusOf(lazy), ruleId: lazy.ruleId });
        return { tier, chain, finalUrl: currentUrl, finalStatus: null, end: 'restricted', unanswered: null };
      }
      return { tier, chain, finalUrl: currentUrl, finalStatus: null, end: 'ended', unanswered: chain.length === 0 ? language : null };
    }
    if (chain.length === URL_REDIRECT_TEST_MAX_HOPS) {
      return { tier, chain, finalUrl: currentUrl, finalStatus: null, end: 'too_many_hops', unanswered: null };
    }
    if (chain.length === 0) tier = 'public';
    chain.push({ url: currentUrl, status: statusOf(hit), ruleId: hit.ruleId });
    if (hit.kind === 'gone') return { tier, chain, finalUrl: currentUrl, finalStatus: 410, end: 'ended', unanswered: null };
    // The public map answers a location; an entity rule of the public tier is compiled to its path.
    const location = hit.kind === 'redirect' ? hit.location : currentUrl;
    if (originOf(location) !== null) return { tier, chain, finalUrl: location, finalStatus: null, end: 'ended', unanswered: null };
    current = splitAddress(location);
    currentUrl = `${current.path}${current.search}`;
    const next = normalizeRequestPath(current.path, { caseSensitive });
    if (seen.has(`${next === null ? current.path : joinSegments(next.folded)}${current.search}`)) {
      return { tier, chain, finalUrl: currentUrl, finalStatus: null, end: 'loop', unanswered: null };
    }
  }
}

/** What a row says: *passed* or *not as expected* only when it names an expected address (issue #3131). */
function outcomeOf(row: UrlRedirectTestRow, w: Walk, caseSensitive: boolean): UrlRedirectSimulatedRow['outcome'] {
  if (!isTestableAddress(row.url)) return 'not_an_address';
  if (w.end !== 'ended') return w.end;
  if (row.expected !== undefined) return sameAddress(w.finalUrl, row.expected, { caseSensitive }) ? 'pass' : 'fail';
  if (w.chain.length === 0) return 'no_rule';
  return w.finalStatus === 410 ? 'gone' : 'redirected';
}

/** Evaluates every row; answers the rows in order and their counts. */
export async function simulateRows(input: SimulateInput): Promise<UrlRedirectSimulateResponse['data']> {
  const caseSensitive = input.publicMap.caseSensitive;
  const walks = input.rows.map((row) => (isTestableAddress(row.url) ? walk(input, row.url) : NOWHERE));

  // One question to the owners for every address no rule answers.
  const keys = walks.map((w) => {
    if (w.unanswered === null) return null;
    const normalized = normalizeRequestPath(w.unanswered.logicalPath, { caseSensitive });
    if (normalized === null) return null;
    return { languageCode: w.unanswered.code, logicalPath: joinSegments(normalized.folded) };
  });
  const asked = keys.filter((k): k is { languageCode: string; logicalPath: string } => k !== null);
  const former = asked.length === 0 ? new Map<string, string>() : await input.formerKeys(asked);

  const rows: UrlRedirectSimulatedRow[] = input.rows.map((row, index) => {
    const w = walks[index] as Walk;
    const key = keys[index];
    const formerType = key === null || key === undefined ? undefined : former.get(addressClassKey(key.languageCode, key.logicalPath));
    const outcome = outcomeOf(row, w, caseSensitive);
    return {
      rowNumber: index + 1,
      inputUrl: row.url,
      expectedUrl: row.expected ?? null,
      tier: w.tier,
      firstStatus: w.chain[0]?.status ?? null,
      hops: w.chain.length,
      finalUrl: w.finalUrl,
      finalStatus: w.finalStatus,
      outcome,
      chain: w.chain,
      formerKey: formerType === undefined ? null : { entityType: formerType },
    };
  });
  const count = (outcome: UrlRedirectSimulatedRow['outcome']) => rows.filter((r) => r.outcome === outcome).length;
  return {
    channelId: input.channel.id,
    rows,
    counts: {
      total: rows.length,
      passed: count('pass'),
      failed: count('fail'),
      redirected: count('redirected'),
      gone: count('gone'),
      noRule: count('no_rule'),
      notAddresses: count('not_an_address'),
      restricted: count('restricted'),
      loops: count('loop'),
    },
  };
}
