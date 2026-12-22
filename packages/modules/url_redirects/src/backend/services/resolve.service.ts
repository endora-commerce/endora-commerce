import {
  channelUrlLanguageAliases,
  channelUrlLanguages,
  matchRedirect,
  storefrontPagePath,
  validateTarget,
  type CompiledRedirectMap,
  type RedirectDecision,
  type UrlRedirectResolveAnswer,
  type UrlRedirectResolveRequest,
} from '@endora-commerce/contracts';
import type { CompilerSources } from './compiler.js';
import { underLanguage } from './hop-language.js';
import type { ResolveLimiter } from './resolve-limiter.js';
import type { RuleValidatorChannel } from './rule-validator.js';

/**
 * `specs/213-url-redirects/` T040a — the lazy tier answered for one signed-in visitor
 * (`contracts/storefront-map.md` §7.3; ruling OQ-6 as amended).
 *
 * Every negative is the one {@link RESOLVE_NONE}: no session, the limit spent, no lazy rule, a
 * target the visitor may not see, a missing target, an unsafe location, or a store that failed.
 */

/**
 * The earliest an answer is sent after the request was received, so a hidden target cannot be
 * told from no rule by timing: `max(50 ms, p99 of the owners' visibleAddress)`, measured by
 * `backend/test/perf/url_redirects/visible-address.bench.ts` (T040b) and re-measured when a source
 * changes. Measured 2026-12-18 on a dev box at load average ~10, 2000 entities per type, 500 calls,
 * two runs: product p99 12.6 / 11.8 ms, cms_page 36.0 / 22.6 ms, blog_post 10.5 / 10.2 ms,
 * blog_category 5.9 / 7.8 ms. The worst reading is under the 50 ms lower bound, so the floor is it.
 */
export const URL_REDIRECT_RESOLVE_FLOOR_MS = 50;

export const RESOLVE_NONE: UrlRedirectResolveAnswer = Object.freeze({ kind: 'none' });

/** The visitor a resolve runs for; `null` when the request carries no customer session. */
export interface ResolveVisitor {
  readonly salesChannelId: string;
  readonly customerAccountId: string;
  readonly organizationId: string | null;
  /** What identifies the session for the limiter (hashed before it reaches Redis). */
  readonly sessionKey: string;
  /** The visitor address a trusted proxy forwarded, else `null`. */
  readonly forwardedAddress: string | null;
}

/** The rule hit counters (data-model.md §6, `url_redirects:hits`). */
export interface ResolveHitCounter {
  record(ruleId: string): Promise<void>;
}

export interface ResolveServiceDeps {
  readonly compile: { lazySet(channelId: string): Promise<CompiledRedirectMap> };
  readonly sources: Pick<CompilerSources, 'lookup'>;
  readonly channels: () => Promise<readonly RuleValidatorChannel[]>;
  readonly limiter: Pick<ResolveLimiter, 'take'>;
  readonly hits: ResolveHitCounter;
  readonly log: { error(obj: object, msg: string): void };
}

export const URL_REDIRECT_HITS_KEY = 'url_redirects:hits';

/** The Redis commands the hit counter uses, as ioredis declares them. */
export interface ResolveHitStore {
  multi(): { hincrby(key: string, field: string, by: number): unknown; hset(key: string, field: string, value: string): unknown; exec(): Promise<unknown> };
}

export function createResolveHitCounter(redis: ResolveHitStore, now: () => number = Date.now): ResolveHitCounter {
  return {
    async record(ruleId) {
      const tx = redis.multi();
      tx.hincrby(URL_REDIRECT_HITS_KEY, ruleId, 1);
      tx.hset(URL_REDIRECT_HITS_KEY, `${ruleId}:last`, String(now()));
      await tx.exec();
    },
  };
}

export class RedirectResolveService {
  constructor(private readonly deps: ResolveServiceDeps) {}

  async resolve(visitor: ResolveVisitor | null, request: UrlRedirectResolveRequest): Promise<UrlRedirectResolveAnswer> {
    // §7.3 step 1: nothing is read for an anonymous caller.
    if (visitor === null) return RESOLVE_NONE;
    try {
      if (!(await this.deps.limiter.take(visitor.sessionKey, visitor.forwardedAddress))) return RESOLVE_NONE;
      const lazy = await this.deps.compile.lazySet(visitor.salesChannelId);
      const decision = matchRedirect(lazy, { rawPath: request.path, search: request.search, language: request.language });
      if (decision === null) return RESOLVE_NONE;
      const answer = decision.kind === 'entity' ? await this.#entityAnswer(visitor, decision, lazy) : this.#staticAnswer(decision);
      if (answer.kind !== 'none') await this.#countHit(decision.ruleId);
      return answer;
    } catch (err) {
      this.deps.log.error({ err, salesChannelId: visitor.salesChannelId }, 'url_redirects: a lazy resolve failed; answered none');
      return RESOLVE_NONE;
    }
  }

  /** A closed channel's path, URL and 410 rules: the caller already passed the channel's access check. */
  #staticAnswer(decision: Exclude<RedirectDecision, { kind: 'entity' }>): UrlRedirectResolveAnswer {
    return decision.kind === 'gone' ? { kind: 'gone' } : { kind: 'redirect', status: decision.status, location: decision.location };
  }

  async #entityAnswer(
    visitor: ResolveVisitor,
    decision: Extract<RedirectDecision, { kind: 'entity' }>,
    lazy: CompiledRedirectMap,
  ): Promise<UrlRedirectResolveAnswer> {
    const entry = this.deps.sources.lookup(decision.entityType);
    if (entry === null) return RESOLVE_NONE;
    const channel = (await this.deps.channels()).find((c) => c.id === visitor.salesChannelId);
    if (channel === undefined) return RESOLVE_NONE;
    const languageCode = decision.languageCode ?? channel.defaultLanguage;
    const logical = await entry.source.visibleAddress(
      { salesChannelId: visitor.salesChannelId, customerAccountId: visitor.customerAccountId, organizationId: visitor.organizationId },
      decision.entityId,
      languageCode,
    );
    if (logical === null) return RESOLVE_NONE;
    const page = pagePath(logical, decision.languageCode, languageCode, channel);
    if (page === null) return RESOLVE_NONE;
    const location = compose(page, decision.remainder, decision.search);
    if (!validateTarget(location, lazy.allowedHosts)) return RESOLVE_NONE;
    return { kind: 'redirect', status: decision.status, location };
  }

  async #countHit(ruleId: string): Promise<void> {
    try {
      await this.deps.hits.record(ruleId);
    } catch (err) {
      // Telemetry: a lost count does not change the answer.
      this.deps.log.error({ err, ruleId }, 'url_redirects: a rule hit was not counted');
    }
  }
}

/**
 * The browser path of the owner's logical path: a language rule's target under its language's
 * prefix (the compiler's `locationOf`), a language-less rule's in the channel's default language
 * (the compiler's `entityPath`).
 */
function pagePath(logical: string, ruleLanguage: string | null, languageCode: string, channel: RuleValidatorChannel): string | null {
  if (ruleLanguage !== null) {
    return underLanguage(logical, ruleLanguage, { urlLanguages: channelUrlLanguages(channel), aliases: channelUrlLanguageAliases(channel) });
  }
  try {
    return storefrontPagePath({ path: logical, languageCode, channel });
  } catch {
    return null;
  }
}

/** The page path with a kept remainder and the carried query; the page's own parameters first. */
function compose(page: string, remainder: string, search: string): string {
  const hash = page.indexOf('#');
  const fragment = hash < 0 ? '' : page.slice(hash);
  const withoutFragment = hash < 0 ? page : page.slice(0, hash);
  const q = withoutFragment.indexOf('?');
  let path = q < 0 ? withoutFragment : withoutFragment.slice(0, q);
  const ownQuery = q < 0 ? '' : withoutFragment.slice(q + 1);
  if (remainder !== '') path = `${path.endsWith('/') ? path.slice(0, -1) : path}/${remainder}`;
  const carried = search.startsWith('?') ? search.slice(1) : search;
  const query = [ownQuery, carried].filter((part) => part !== '').join('&');
  return `${path}${query === '' ? '' : `?${query}`}${fragment}`;
}
