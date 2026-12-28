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
import { hopLanguages } from './hop-language.js';
import { formerKeyItem } from './former-key-lookup.js';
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
 * - An address no rule answers may be a product or blog former key. Its owner's redirect is a hop
 *   like a rule's, followed as the storefront follows it (issue #3219); one the owner does not
 *   redirect at present ends the row there, and is named. The owners are asked once per round for
 *   every address that waits for them.
 * - The final address is compared with the expected target by {@link sameAddress}; with no
 *   expected target the row says what happened instead: redirected, gone, or no rule (issue #3131).
 * - A line that is no address (`isTestableAddress`) is `not_an_address`, whatever the maps say.
 *
 * The maps are arguments, so a draft of both tiers is evaluated as the compiled ones are.
 */

/** How products and blog answer a former key they redirect. */
const FORMER_KEY_STATUS = 308;

/** The channel facts the language parse needs. */
export interface SimulateChannel {
  readonly id: string;
  readonly languages: readonly string[];
  readonly defaultLanguage: string;
  readonly prefixDefaultLanguage: boolean;
}

/** A former key its owner keeps, as the storefront answers it to an anonymous visitor now. */
export interface FormerKey {
  readonly entityType: string;
  /** `false`: the owner does not redirect it — `seo` is off, or the entity has no page in this language. */
  readonly redirects: boolean;
  /** Only some signed-in visitors are redirected. */
  readonly restricted: boolean;
  /** With `redirects`: the browser path it leads to. */
  readonly location?: string;
  /** With `redirects`: the id its read-only row has in the rule list. */
  readonly hopId?: string;
}

/** Per `addressClassKey(language, logical path)`, the former key at each of these pairs. */
export type FormerKeyLookup = (
  items: ReadonlyArray<{ readonly languageCode: string; readonly logicalPath: string }>,
) => Promise<ReadonlyMap<string, FormerKey>>;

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

/** One row's way through the redirects; it stops where a former key's owner has to be asked, and goes on from its answer. */
interface Walk {
  tier: UrlRedirectSimulatedRow['tier'];
  readonly chain: Hop[];
  readonly seen: Set<string>;
  current: { path: string; search: string };
  finalUrl: string;
  finalStatus: number | null;
  end: 'ended' | 'loop' | 'too_many_hops' | 'restricted';
  /** The address no rule answers, as its owner would keep it; `null` when there is nothing to ask. */
  ask: { readonly languageCode: string; readonly logicalPath: string } | null;
  formerKey: UrlRedirectSimulatedRow['formerKey'];
}

function statusOf(decision: RedirectDecision): number {
  return decision.kind === 'gone' ? 410 : decision.status;
}

function walkFrom(url: string): Walk {
  const current = splitAddress(url);
  return { tier: 'none', chain: [], seen: new Set(), current, finalUrl: `${current.path}${current.search}`, finalStatus: null, end: 'ended', ask: null, formerKey: null };
}

/** Follows one hop's answer; `false` when the row ends there. */
function goTo(w: Walk, location: string, caseSensitive: boolean): boolean {
  if (originOf(location) !== null) {
    w.finalUrl = location;
    return false;
  }
  w.current = splitAddress(location);
  w.finalUrl = `${w.current.path}${w.current.search}`;
  if (!w.seen.has(seenKey(w.current, caseSensitive))) return true;
  w.end = 'loop';
  return false;
}

function seenKey(address: { readonly path: string; readonly search: string }, caseSensitive: boolean): string {
  const normalized = normalizeRequestPath(address.path, { caseSensitive });
  return `${normalized === null ? address.path : joinSegments(normalized.folded)}${address.search}`;
}

/** Follows the rules from where the walk stands, up to its end or to an address only a former key's owner may answer. */
function followRules(input: SimulateInput, w: Walk): void {
  const channelLanguages = languagesOf(input.channel);
  const caseSensitive = input.publicMap.caseSensitive;
  w.ask = null;
  for (;;) {
    const { current } = w;
    const currentUrl = `${current.path}${current.search}`;
    w.seen.add(seenKey(current, caseSensitive));
    const language = hopLanguages(current.path, channelLanguages, current.search)[0] ?? null;
    const request = { rawPath: current.path, search: current.search, language };
    const hit = matchRedirect(input.publicMap, request);
    if (hit === null) {
      const lazy = matchRedirect(input.lazySet, request);
      if (lazy !== null) {
        if (w.chain.length === 0) w.tier = 'lazy';
        w.chain.push({ url: currentUrl, status: statusOf(lazy), ruleId: lazy.ruleId });
        w.end = 'restricted';
        return;
      }
      w.ask = language === null ? null : formerKeyItem(language, caseSensitive);
      return;
    }
    if (w.chain.length === URL_REDIRECT_TEST_MAX_HOPS) {
      w.end = 'too_many_hops';
      return;
    }
    if (w.chain.length === 0) w.tier = 'public';
    w.chain.push({ url: currentUrl, status: statusOf(hit), ruleId: hit.ruleId });
    if (hit.kind === 'gone') {
      w.finalStatus = 410;
      return;
    }
    // The public map answers a location; an entity rule of the public tier is compiled to its path.
    if (!goTo(w, hit.kind === 'redirect' ? hit.location : currentUrl, caseSensitive)) return;
  }
}

/** Takes the owner's redirect of a former key as a hop; `true` when the walk goes on from its target. */
function followFormerKey(w: Walk, former: FormerKey, caseSensitive: boolean): boolean {
  w.formerKey ??= { entityType: former.entityType, redirects: former.redirects || former.restricted };
  if (former.restricted) {
    w.end = 'restricted';
    return false;
  }
  if (!former.redirects || former.location === undefined || former.hopId === undefined) return false;
  if (w.chain.length === URL_REDIRECT_TEST_MAX_HOPS) {
    w.end = 'too_many_hops';
    return false;
  }
  w.chain.push({ url: `${w.current.path}${w.current.search}`, status: FORMER_KEY_STATUS, ruleId: former.hopId });
  return goTo(w, former.location, caseSensitive);
}

/** What a row says: *passed* or *not as expected* only when it names an expected address (issue #3131). */
function outcomeOf(row: UrlRedirectTestRow, w: Walk, caseSensitive: boolean): UrlRedirectSimulatedRow['outcome'] {
  if (!isTestableAddress(row.url)) return 'not_an_address';
  if (w.end !== 'ended') return w.end;
  if (row.expected !== undefined) return w.finalStatus !== 410 && sameAddress(w.finalUrl, row.expected, { caseSensitive }) ? 'pass' : 'fail';
  if (w.chain.length === 0) return 'no_rule';
  return w.finalStatus === 410 ? 'gone' : 'redirected';
}

/** Evaluates every row; answers the rows in order and their counts. */
export async function simulateRows(input: SimulateInput): Promise<UrlRedirectSimulateResponse['data']> {
  const caseSensitive = input.publicMap.caseSensitive;
  const walks = input.rows.map((row) => walkFrom(isTestableAddress(row.url) ? row.url : ''));
  let going = walks.filter((_, index) => isTestableAddress((input.rows[index] as UrlRedirectTestRow).url));
  while (going.length > 0) {
    for (const w of going) followRules(input, w);
    // One question to the owners for every address that waits for them.
    const waiting = going.flatMap((w) => (w.ask === null ? [] : [{ w, ask: w.ask }]));
    if (waiting.length === 0) break;
    const former = await input.formerKeys([...new Map(waiting.map(({ ask }) => [addressClassKey(ask.languageCode, ask.logicalPath), ask])).values()]);
    going = waiting
      .filter(({ w, ask }) => {
        const key = former.get(addressClassKey(ask.languageCode, ask.logicalPath));
        return key !== undefined && followFormerKey(w, key, caseSensitive);
      })
      .map(({ w }) => w);
  }

  const rows: UrlRedirectSimulatedRow[] = input.rows.map((row, index) => {
    const w = walks[index] as Walk;
    return {
      rowNumber: index + 1,
      inputUrl: row.url,
      expectedUrl: row.expected ?? null,
      tier: w.tier,
      firstStatus: w.chain[0]?.status ?? null,
      hops: w.chain.length,
      finalUrl: isTestableAddress(row.url) ? w.finalUrl : '',
      finalStatus: w.finalStatus,
      outcome: outcomeOf(row, w, caseSensitive),
      chain: w.chain,
      formerKey: w.formerKey,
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
