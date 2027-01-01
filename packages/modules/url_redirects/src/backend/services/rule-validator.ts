import { domainToASCII } from 'node:url';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ENTITY_ADDRESSED_SEGMENTS,
  URL_REDIRECT_PATTERNS_PER_CHANNEL,
  URL_REDIRECT_RULES_PER_CHANNEL,
  URL_REDIRECT_TARGET_MAX,
  addressClassKey,
  channelUrlLanguageAliases,
  channelUrlLanguages,
  highestCaptureReference,
  httpsTargetHost,
  normalizeSource,
  pathHasDotSegment,
  percentDecode,
  PROTECTED_STOREFRONT_SEGMENTS,
  STOREFRONT_PAGE_SEGMENTS,
  storefrontPagePath,
  type AddressClass,
  type QueryPair,
  type UrlRedirectIssue,
  type UrlRedirectRuleInput,
} from '@endora-commerce/contracts';
import type { SettingsReadResult } from '@endora-commerce/platform/kernel';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import type { UrlAddressSourceRegistry } from './address-source-registry.js';
import { ruleTier, type EntityTargetStanding } from './compiler.js';
import { hopLanguages, withoutRepeatedPrefix } from './hop-language.js';
import { pagesAtSource, pagesAtTarget, pageToCheck } from './source-page.js';
import { parseHostList, URL_REDIRECT_SETTING_CODES } from './host-list-validator.js';
import { naturalKeyHash } from './natural-key.js';

/** What the validator knows of a sales channel (the kernel's cached channel, narrowed). */
export interface RuleValidatorChannel {
  readonly id: string;
  readonly active: boolean;
  readonly anonymousAccess: boolean;
  readonly defaultLanguage: string;
  readonly prefixDefaultLanguage: boolean;
  readonly languages: readonly string[];
}

/** The rule store reads the validator needs. */
export interface RuleValidatorStore {
  /** The id of the rule holding this natural key, or `null`. */
  findIdByNaturalKeyHash(hash: string): Promise<string | null>;
  /** Per channel: rules in force there (its own and every all-channels rule), and how many are prefix or pattern. */
  countInForce(
    channelIds: readonly string[],
    /** The write transaction, for the re-check under `url_redirects:rules`; else a fresh read. */
    em?: EntityManager,
  ): Promise<ReadonlyMap<string, { readonly rules: number; readonly patterns: number }>>;
  /**
   * Enabled rules of the same scope (channel, or all channels), language, match type and query
   * key whose case-folded source equals `sourcePathFolded` and whose stored source differs from
   * `sourcePath` — the rules a case-insensitive channel could not tell apart from this one.
   */
  findCaseVariants(
    key: CaseVariantKey,
    excludeId: string | null,
    em?: EntityManager,
  ): Promise<ReadonlyArray<{ readonly id: string; readonly sourcePath: string }>>;
}

export interface CaseVariantKey {
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: 'exact' | 'prefix' | 'pattern';
  readonly sourcePath: string;
  readonly sourcePathFolded: string;
  readonly sourceQueryKey: string;
}

export interface RuleValidatorDeps {
  readonly channels: () => Promise<readonly RuleValidatorChannel[]>;
  /** `settingsReadPort` — the host's contribution, resolved per call. */
  readonly settings: {
    /** `options.em`: read on that transaction, past the settings cache (`SettingsReadOptions`). */
    getMany(codes: string[], salesChannelId: string | null, options?: { readonly em?: unknown }): Promise<Map<string, SettingsReadResult<unknown>>>;
  };
  readonly registry: Pick<UrlAddressSourceRegistry, 'lookup' | 'list'>;
  readonly store: RuleValidatorStore;
}

/** A rule in the shape it is stored (`url_redirect_rules`), ready for a Command to write. */
export interface NormalizedRule {
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: 'exact' | 'prefix' | 'pattern';
  /** Normalised with its case kept — the natural key (owner ruling OD-2). */
  readonly sourcePath: string;
  /** The same source case-folded: what a case-insensitive channel matches. */
  readonly sourcePathFolded: string;
  readonly sourceQuery: QueryPair[] | null;
  readonly sourceQueryKey: string;
  readonly sourceDisplay: string;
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
  readonly note: string | null;
  readonly naturalKeyHash: string;
}

export interface RuleValidation {
  readonly refusals: UrlRedirectIssue[];
  readonly warnings: UrlRedirectIssue[];
  /** Present when both the source and the target are well-formed, whatever else was refused. */
  readonly normalized: NormalizedRule | null;
}

export interface RuleValidationOptions {
  /** The rule being edited: its own natural key is not "taken", and it adds nothing to a limit. */
  readonly id?: string | null;
  /** The operator confirmed an "always" rule over a live address (FR-016). */
  readonly confirmShadowing?: boolean;
  /** The stored scope and match type of the rule being edited: where it already counts against a limit. */
  readonly existing?: { readonly salesChannelId: string | null; readonly matchType: 'exact' | 'prefix' | 'pattern' } | null;
}

/** The stored columns {@link RuleValidator.revalidateStored} reads: a rule row, or its audit state. */
export interface StoredRuleShape {
  readonly salesChannelId?: string | null;
  readonly languageCode?: string | null;
  readonly matchType: 'exact' | 'prefix' | 'pattern';
  readonly sourceDisplay: string;
  readonly queryHandling: 'ignore' | 'pass' | 'match';
  readonly applies: 'always' | 'if_not_found';
  readonly statusCode: 301 | 302 | 307 | 308 | 410;
  readonly targetKind: 'path' | 'url' | 'entity' | 'none';
  readonly targetPath?: string | null;
  readonly targetUrl?: string | null;
  readonly targetEntityType?: string | null;
  readonly targetEntityId?: string | null;
  readonly keepRemainder: boolean;
  readonly enabled: boolean;
  readonly note?: string | null;
}

/** A stored rule as the input a save would have sent for it. */
function storedInput(row: StoredRuleShape): UrlRedirectRuleInput {
  const target: UrlRedirectRuleInput['target'] =
    row.targetKind === 'path'
      ? { kind: 'path', path: row.targetPath ?? '', keepRemainder: row.keepRemainder }
      : row.targetKind === 'url'
        ? { kind: 'url', url: row.targetUrl ?? '' }
        : row.targetKind === 'entity'
          ? { kind: 'entity', entityType: (row.targetEntityType ?? '') as never, entityId: row.targetEntityId ?? '' }
          : { kind: 'none' };
  return {
    salesChannelId: row.salesChannelId ?? null,
    languageCode: row.languageCode ?? null,
    matchType: row.matchType,
    source: row.sourceDisplay,
    queryHandling: row.queryHandling,
    applies: row.applies,
    statusCode: row.statusCode,
    target,
    enabled: row.enabled,
    note: row.note ?? null,
  };
}

const RESERVED_SEGMENTS = 'cms.reserved_slug_segments';
const BLOG_PREFIX = 'blog.url_prefix';
const BLOG_PREFIX_BY_LANGUAGE = 'blog.url_prefix_by_language';
const STOREFRONT_URL = 'sales_channels.storefront_url';
const CASE_SENSITIVE = 'url_redirects.case_sensitive';

function issue(code: string, details?: Record<string, unknown>): UrlRedirectIssue {
  return details === undefined ? { code } : { code, details };
}

/** What the compile would find of the rule's entity target on a channel, from the validator's own reads of it. */
function entityStanding(
  input: UrlRedirectRuleInput,
  channelId: string,
  target: { readonly restrictedOn: readonly string[]; readonly unavailableOn: readonly string[] },
): EntityTargetStanding {
  if (input.target.kind !== 'entity') return 'none';
  if (target.unavailableOn.includes(channelId)) return 'unavailable';
  return target.restrictedOn.includes(channelId) ? 'restricted' : 'visible';
}

function readValue(results: Map<string, SettingsReadResult<unknown>>, code: string): unknown {
  const result = results.get(code);
  return result !== undefined && result.ok ? result.value : undefined;
}

/** The host of an `https://` storefront URL setting, IDNA ASCII, or `null`. */
export function storefrontHost(url: unknown): string | null {
  if (typeof url !== 'string' || url.trim() === '') return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.hostname === '' ? null : domainToASCII(parsed.hostname.toLowerCase()) || null;
  } catch {
    return null;
  }
}

/**
 * Every rule a save, a validate call or an import row passes through before a Command writes it
 * (`specs/213-url-redirects/data-model.md` §1 *Validation*; `contracts/admin-api.md` §5): the
 * source (FR-013, research R-4, R-5, the regex-looking refusal of ruling OQ-2), the target
 * (FR-019, FR-020, research R-6), the language, the per-channel limits, the natural key, and the
 * live-address checks with their warnings. The graph check (loops and chains, research R-12) is
 * its own service.
 *
 * Reads the deployment's reserved storefront segments (`cms.reserved_slug_segments`), the blog's
 * URL prefixes and every channel's storefront URL through `settingsReadPort` — with `cms` or
 * `blog` absent their values read as stored or not at all, and only the fixed `PROTECTED_PATHS`
 * and `PROTECTED_STOREFRONT_SEGMENTS` apply. Entity targets and live addresses go through the address-source registry, which answers
 * only for present owners.
 */
export class RuleValidator {
  constructor(private readonly deps: RuleValidatorDeps) {}

  /**
   * The same validator over other reads — an import's, which answers the per-row reads from what
   * it loaded once for the whole file (research R-16). The checks are this class's either way.
   */
  withDeps(overrides: Partial<RuleValidatorDeps>): RuleValidator {
    return new RuleValidator({ ...this.deps, ...overrides });
  }

  /**
   * A rule's natural key from its source alone — what an import matches a row to a stored rule by,
   * a delete row included, which has no target to validate. `null` when the source is refused.
   */
  naturalKeyOf(
    input: Pick<UrlRedirectRuleInput, 'salesChannelId' | 'languageCode' | 'matchType' | 'source' | 'queryHandling'>,
  ): { hash: string; sourcePath: string; sourcePathFolded: string; sourceQueryKey: string } | null {
    const source = normalizeSource(input.source, { matchType: input.matchType, queryHandling: input.queryHandling, caseSensitive: true });
    if (!source.ok) return null;
    const folded = normalizeSource(input.source, { matchType: input.matchType, queryHandling: input.queryHandling, caseSensitive: false });
    if (!folded.ok) return null;
    const hash = naturalKeyHash({
      salesChannelId: input.salesChannelId,
      languageCode: input.languageCode,
      matchType: input.matchType,
      sourcePath: source.source.path,
      sourceQueryKey: source.source.queryKey,
    });
    return { hash, sourcePath: source.source.path, sourcePathFolded: folded.source.path, sourceQueryKey: source.source.queryKey };
  }

  async validate(input: UrlRedirectRuleInput, options: RuleValidationOptions = {}): Promise<RuleValidation> {
    const refusals: UrlRedirectIssue[] = [];
    const warnings: UrlRedirectIssue[] = [];
    const channels = await this.deps.channels();
    const scoped = input.salesChannelId === null ? channels.filter((c) => c.active) : channels.filter((c) => c.id === input.salesChannelId);
    if (input.salesChannelId !== null && scoped.length === 0) {
      return { refusals: [issue('UNKNOWN_SALES_CHANNEL', { salesChannelId: input.salesChannelId })], warnings, normalized: null };
    }

    const standalone = await this.standaloneChecks(input, scoped, channels, refusals);
    const { sourcePath, sourcePathFolded, sourceQuery, sourceQueryKey, target } = standalone;

    // --- The natural key --------------------------------------------------------------------
    let hash: string | null = null;
    if (sourcePath !== null) {
      hash = naturalKeyHash({
        salesChannelId: input.salesChannelId,
        languageCode: input.languageCode,
        matchType: input.matchType,
        sourcePath,
        sourceQueryKey,
      });
      const holder = await this.deps.store.findIdByNaturalKeyHash(hash);
      if (holder !== null && holder !== (options.id ?? null)) {
        refusals.push(issue('URL_REDIRECT_SOURCE_TAKEN', { ruleId: holder }));
      }
    }

    // --- Case variants, on each case-insensitive channel the rule covers (owner ruling OD-2) ---
    if (sourcePath !== null && sourcePathFolded !== null && input.enabled) {
      const variant = await this.caseVariantIssue(
        {
          salesChannelId: input.salesChannelId,
          languageCode: input.languageCode,
          matchType: input.matchType,
          sourcePath,
          sourcePathFolded,
          sourceQueryKey,
        },
        options.id ?? null,
        channels,
      );
      if (variant !== null) refusals.push(variant);
    }

    // --- The limits: what this save adds on each channel it applies to ------------------------
    // A rule already stored counts where it already applies; an update adds to a channel only what
    // its new scope or match type brings there (review item 5).
    const limit = await this.limitIssue(input, options.id ?? null, options.existing ?? null, scoped);
    if (limit !== null) refusals.push(limit);

    // --- Live addresses and their warnings --------------------------------------------------
    if (sourcePath !== null && input.matchType === 'exact' && refusals.length === 0) {
      const sensitivity = await this.caseSensitivity(scoped.map((c) => c.id));
      await this.checkLiveAddress(input, sourcePath, sensitivity, scoped, target, refusals, warnings, options.confirmShadowing === true);
    } else if (target.unavailableOn.length > 0 && refusals.length === 0) {
      warnings.push(issue('TARGET_UNAVAILABLE'));
    }

    // --- A lazy rule behind the language redirect (213 T153, ruling 2 on #2750) ---------------
    if (sourcePath !== null && input.languageCode === null && refusals.length === 0) {
      const behind = this.behindLanguageRedirect(input, sourcePath, scoped, target);
      if (behind !== null) warnings.push(behind);
    }

    // --- A language rule whose target repeats a language prefix (issue #3263) -----------------
    if (refusals.length === 0) {
      const repeated = repeatedTargetPrefix(input, scoped);
      if (repeated !== null) warnings.push(repeated);
    }

    const normalized: NormalizedRule | null =
      sourcePath !== null && sourcePathFolded !== null && hash !== null && target.ok
        ? {
            salesChannelId: input.salesChannelId,
            languageCode: input.languageCode,
            matchType: input.matchType,
            sourcePath,
            sourcePathFolded,
            sourceQuery,
            sourceQueryKey,
            sourceDisplay: input.source.trim(),
            queryHandling: input.queryHandling,
            applies: input.applies,
            statusCode: input.statusCode,
            targetKind: input.target.kind,
            targetPath: input.target.kind === 'path' ? input.target.path.trim() : null,
            targetUrl: target.url,
            targetEntityType: input.target.kind === 'entity' ? input.target.entityType : null,
            targetEntityId: input.target.kind === 'entity' ? input.target.entityId : null,
            keepRemainder: input.target.kind === 'path' && input.target.keepRemainder === true,
            enabled: input.enabled,
            note: input.note ?? null,
            naturalKeyHash: hash,
          }
        : null;
    return { refusals, warnings, normalized };
  }

  /**
   * A stored rule judged as a save would judge it today, but for what depends on other rules — the
   * natural key, case variants, the limits and the graph — and the live-address confirmation, which
   * was given when it was saved (research R-22 §3 step 4; T138, review N8): the source (a reserved
   * storefront segment, FR-013), the language, the target (FR-019, FR-020, an entity target that
   * no longer exists) and the channel. What a bulk enable and the undo of a bulk delete run on the
   * rules they put back in force.
   */
  async revalidateStored(row: StoredRuleShape, channels?: readonly RuleValidatorChannel[]): Promise<UrlRedirectIssue[]> {
    const all = channels ?? (await this.deps.channels());
    const salesChannelId = row.salesChannelId ?? null;
    const scoped = salesChannelId === null ? all.filter((c) => c.active) : all.filter((c) => c.id === salesChannelId);
    if (salesChannelId !== null && scoped.length === 0) return [issue('UNKNOWN_SALES_CHANNEL', { salesChannelId })];
    const refusals: UrlRedirectIssue[] = [];
    await this.standaloneChecks(storedInput(row), scoped, all, refusals);
    return refusals;
  }

  /**
   * Which of `candidates`, taken in the order given, fit within each channel's limits (research
   * R-22 §3 step 6): every rule already stored counts on its channel and an all-channels rule on
   * every active channel; a candidate is accepted while each channel it applies to stays within
   * {@link URL_REDIRECT_RULES_PER_CHANNEL} rules and {@link URL_REDIRECT_PATTERNS_PER_CHANNEL}
   * prefix and pattern rules. A candidate already stored under its id (`stored`) is counted where
   * it stands and adds nothing. Answers the refusal of each candidate left out, by id. Read on `em`,
   * the write transaction holding `url_redirects:rules`.
   */
  async limitAdmission(
    candidates: ReadonlyArray<{
      readonly id: string;
      readonly salesChannelId: string | null;
      readonly matchType: 'exact' | 'prefix' | 'pattern';
      readonly stored?: boolean;
    }>,
    em: EntityManager,
    channels?: readonly RuleValidatorChannel[],
  ): Promise<Map<string, UrlRedirectIssue>> {
    const refused = new Map<string, UrlRedirectIssue>();
    if (candidates.length === 0) return refused;
    const all = channels ?? (await this.deps.channels());
    const covered = (salesChannelId: string | null) => (salesChannelId === null ? all.filter((c) => c.active) : all.filter((c) => c.id === salesChannelId));
    const ids = new Set<string>();
    for (const candidate of candidates) for (const channel of covered(candidate.salesChannelId)) ids.add(channel.id);
    const counts = new Map<string, { rules: number; patterns: number }>();
    for (const [id, count] of await this.deps.store.countInForce([...ids], em)) counts.set(id, { ...count });
    for (const candidate of candidates) {
      if (candidate.stored === true) continue;
      const on = covered(candidate.salesChannelId);
      const pattern = candidate.matchType !== 'exact';
      let refusal: UrlRedirectIssue | null = null;
      for (const channel of on) {
        const count = counts.get(channel.id) ?? { rules: 0, patterns: 0 };
        if (count.rules >= URL_REDIRECT_RULES_PER_CHANNEL) {
          refusal = issue('URL_REDIRECT_LIMIT_REACHED', { limit: 'rules', max: URL_REDIRECT_RULES_PER_CHANNEL });
          break;
        }
        if (pattern && count.patterns >= URL_REDIRECT_PATTERNS_PER_CHANNEL) {
          refusal = issue('URL_REDIRECT_LIMIT_REACHED', { limit: 'patterns', max: URL_REDIRECT_PATTERNS_PER_CHANNEL });
          break;
        }
      }
      if (refusal !== null) {
        refused.set(candidate.id, refusal);
        continue;
      }
      for (const channel of on) {
        const count = counts.get(channel.id) ?? { rules: 0, patterns: 0 };
        counts.set(channel.id, { rules: count.rules + 1, patterns: count.patterns + (pattern ? 1 : 0) });
      }
    }
    return refused;
  }

  /** The source, the language and the target: the checks that read no other rule. */
  private async standaloneChecks(
    input: UrlRedirectRuleInput,
    scoped: readonly RuleValidatorChannel[],
    channels: readonly RuleValidatorChannel[],
    refusals: UrlRedirectIssue[],
  ): Promise<{
    sourcePath: string | null;
    sourcePathFolded: string | null;
    sourceQuery: QueryPair[] | null;
    sourceQueryKey: string;
    target: { ok: boolean; url: string | null; restrictedOn: string[]; unavailableOn: string[] };
  }> {
    // --- The source -------------------------------------------------------------------------
    // Stored with its case (owner ruling OD-2); the folded form is what an insensitive channel matches.
    const source = normalizeSource(input.source, {
      matchType: input.matchType,
      queryHandling: input.queryHandling,
      caseSensitive: true,
    });
    const folded = source.ok
      ? normalizeSource(input.source, { matchType: input.matchType, queryHandling: input.queryHandling, caseSensitive: false })
      : source;
    let sourcePath: string | null = null;
    let sourcePathFolded: string | null = null;
    let sourceQuery: QueryPair[] | null = null;
    let sourceQueryKey = '';
    let captureCount = 0;
    if (!folded.ok) {
      const { code, ...details } = folded.problem;
      refusals.push(issue(code, details));
    } else if (source.ok) {
      sourcePath = source.source.path;
      sourcePathFolded = folded.source.path;
      sourceQuery = input.queryHandling === 'match' ? source.source.query.map(([k, v]) => [k, v] as const) : null;
      sourceQueryKey = source.source.queryKey;
      captureCount = source.source.captureCount;
      const protectedSegment = await this.protectedSegment(source.source.path, input.languageCode, scoped);
      if (protectedSegment !== null) refusals.push(issue('URL_REDIRECT_SOURCE_PROTECTED', { segment: protectedSegment }));
    }

    // --- The language -----------------------------------------------------------------------
    if (input.languageCode !== null && !scoped.some((c) => c.languages.includes(input.languageCode as string))) {
      refusals.push(issue('URL_REDIRECT_LANGUAGE_NOT_SERVED', { languageCode: input.languageCode }));
    }

    // --- The target -------------------------------------------------------------------------
    const target = await this.validateTarget(input, captureCount, channels, refusals);
    return { sourcePath, sourcePathFolded, sourceQuery, sourceQueryKey, target };
  }

  /**
   * Every host an absolute target may name: each channel's storefront host (moving traffic between
   * the platform's own channels) and `url_redirects.allowed_external_hosts` (research R-6). Also
   * answers which channel each storefront host belongs to, for the graph check.
   */
  async allowedHosts(channels?: readonly RuleValidatorChannel[]): Promise<{ hosts: string[]; channelByHost: Map<string, string> }> {
    const list = channels ?? (await this.deps.channels());
    const channelByHost = new Map<string, string>();
    for (const channel of list) {
      const values = await this.deps.settings.getMany([STOREFRONT_URL], channel.id);
      const host = storefrontHost(readValue(values, STOREFRONT_URL));
      if (host !== null && !channelByHost.has(host)) channelByHost.set(host, channel.id);
    }
    const global = await this.deps.settings.getMany([URL_REDIRECT_SETTING_CODES.ALLOWED_EXTERNAL_HOSTS], null);
    const raw = readValue(global, URL_REDIRECT_SETTING_CODES.ALLOWED_EXTERNAL_HOSTS);
    const external = typeof raw === 'string' ? parseHostList(raw) : { ok: true as const, hosts: [] };
    const hosts = [...channelByHost.keys(), ...(external.ok ? external.hosts : [])];
    return { hosts: [...new Set(hosts)], channelByHost };
  }

  /**
   * The per-channel limits a save meets: what it adds on each channel it applies to. A rule
   * already stored counts where it already applies; an update adds to a channel only what its new
   * scope or match type brings there (review item 5). `null` when no limit is reached — and for an
   * update whose stored scope is not given. Given the write transaction (`em`), the counts are read
   * on it: the save's guard re-runs this under `url_redirects:rules` (213 T082a).
   */
  async limitIssue(
    input: { readonly salesChannelId: string | null; readonly matchType: 'exact' | 'prefix' | 'pattern' },
    id: string | null,
    stored: { readonly salesChannelId: string | null; readonly matchType: 'exact' | 'prefix' | 'pattern' } | null,
    scoped?: readonly RuleValidatorChannel[],
    em?: EntityManager,
  ): Promise<UrlRedirectIssue | null> {
    const existing = id === null ? null : stored;
    if (id !== null && existing === null) return null;
    const channels =
      scoped ??
      (await this.deps.channels()).filter((c) => (input.salesChannelId === null ? c.active : c.id === input.salesChannelId));
    const counts = await this.deps.store.countInForce(channels.map((c) => c.id), em);
    const countsPattern = input.matchType !== 'exact';
    for (const channel of channels) {
      const count = counts.get(channel.id) ?? { rules: 0, patterns: 0 };
      const countedHere = existing !== null && (existing.salesChannelId === null || existing.salesChannelId === channel.id);
      if (!countedHere && count.rules >= URL_REDIRECT_RULES_PER_CHANNEL) {
        return issue('URL_REDIRECT_LIMIT_REACHED', { limit: 'rules', max: URL_REDIRECT_RULES_PER_CHANNEL });
      }
      const patternHere = countedHere && existing.matchType !== 'exact';
      if (countsPattern && !patternHere && count.patterns >= URL_REDIRECT_PATTERNS_PER_CHANNEL) {
        return issue('URL_REDIRECT_LIMIT_REACHED', { limit: 'patterns', max: URL_REDIRECT_PATTERNS_PER_CHANNEL });
      }
    }
    return null;
  }

  /**
   * The refusal of a rule that an enabled rule of the same scope matches on a case-insensitive
   * channel the rule covers (owner ruling OD-2): stored variants, and `alongside` — rules enabled
   * in the same write. `null` when every covered channel tells them apart.
   */
  async caseVariantIssue(
    key: CaseVariantKey,
    excludeId: string | null,
    channels?: readonly RuleValidatorChannel[],
    alongside: ReadonlyArray<CaseVariantKey & { readonly id: string }> = [],
    /** The write transaction, for the re-check under the natural-key locks; else a fresh read. */
    em?: EntityManager,
  ): Promise<UrlRedirectIssue | null> {
    const stored = await this.deps.store.findCaseVariants(key, excludeId, em);
    const together = alongside.filter(
      (other) =>
        other.id !== excludeId &&
        other.salesChannelId === key.salesChannelId &&
        other.languageCode === key.languageCode &&
        other.matchType === key.matchType &&
        other.sourceQueryKey === key.sourceQueryKey &&
        other.sourcePathFolded === key.sourcePathFolded &&
        other.sourcePath !== key.sourcePath,
    );
    const first = stored[0] ?? together[0];
    if (first === undefined) return null;
    const all = channels ?? (await this.deps.channels());
    const covered = key.salesChannelId === null ? all : all.filter((c) => c.id === key.salesChannelId);
    // On the write transaction, past the cache (review of #2726, finding 3): the lock this re-check
    // waited for may have been a settings write whose cache drop has not happened yet.
    const sensitivity = await this.caseSensitivity(covered.map((c) => c.id), em);
    const insensitive = covered.filter((c) => sensitivity.get(c.id) !== true).map((c) => c.id);
    if (insensitive.length === 0) return null;
    return issue('URL_REDIRECT_SOURCE_CASE_VARIANT', { ruleId: first.id, sourcePath: first.sourcePath, salesChannelIds: insensitive });
  }

  /**
   * Each channel's `url_redirects.case_sensitive` (default off), read through the settings port.
   * Given the write transaction (`em`), read on it past the settings cache: a rule write holding
   * `url_redirects:rules` then sees the value a settings write committed under that lock, though
   * `settings` drops its cache only after the commit (review of #2726, finding 3).
   */
  async caseSensitivity(channelIds: readonly string[], em?: EntityManager): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    for (const channelId of channelIds) {
      const values =
        em === undefined
          ? await this.deps.settings.getMany([CASE_SENSITIVE], channelId)
          : await this.deps.settings.getMany([CASE_SENSITIVE], channelId, { em });
      out.set(channelId, readValue(values, CASE_SENSITIVE) === true);
    }
    return out;
  }

  /**
   * The protected storefront area a source starts in, or `null`. A rule without a language matches the
   * address as the browser sends it, so `/pl/checkout` is the checkout of every channel in `scoped`
   * where `pl` is a language prefix; a language rule's source has no prefix to look behind.
   */
  private async protectedSegment(
    sourcePath: string,
    languageCode: string | null,
    scoped: readonly RuleValidatorChannel[],
  ): Promise<string | null> {
    const paths = new Set([sourcePath]);
    if (languageCode === null) {
      for (const channel of scoped) {
        const languages = { urlLanguages: channelUrlLanguages(channel), aliases: channelUrlLanguageAliases(channel) };
        for (const hop of hopLanguages(sourcePath, languages)) if (hop !== null) paths.add(hop.logicalPath);
      }
    }
    const reserved = await this.reservedSegments();
    for (const path of paths) {
      const first = percentDecode(path.split('/')[1] ?? '')?.toLowerCase() ?? '';
      if (reserved.has(first)) return first;
    }
    return null;
  }

  /**
   * The storefront areas a path may not be logged under, nor a rule start in (research R-10):
   * {@link PROTECTED_STOREFRONT_SEGMENTS}, always, and the deployment's own
   * `cms.reserved_slug_segments` minus the entity-addressed segments and the blog prefixes.
   */
  async reservedStorefrontSegments(): Promise<string[]> {
    return [...(await this.reservedSegments())];
  }

  /** The areas of {@link reservedStorefrontSegments}. */
  private async reservedSegments(): Promise<Set<string>> {
    const values = await this.deps.settings.getMany([RESERVED_SEGMENTS], null);
    const reserved = readValue(values, RESERVED_SEGMENTS);
    const out = new Set<string>(
      Array.isArray(reserved) ? reserved.filter((s): s is string => typeof s === 'string').map((s) => s.trim().toLowerCase()) : [],
    );
    for (const segment of ENTITY_ADDRESSED_SEGMENTS) out.delete(segment);
    for (const prefix of await this.blogPrefixes()) out.delete(prefix);
    out.delete('');
    for (const segment of PROTECTED_STOREFRONT_SEGMENTS) out.add(segment);
    return out;
  }

  /** The first segment of the blog's addresses, in every language. */
  private async blogPrefixes(): Promise<Set<string>> {
    const values = await this.deps.settings.getMany([BLOG_PREFIX, BLOG_PREFIX_BY_LANGUAGE], null);
    const out = new Set<string>();
    const prefix = readValue(values, BLOG_PREFIX);
    if (typeof prefix === 'string') out.add(prefix.trim().toLowerCase());
    const byLanguage = readValue(values, BLOG_PREFIX_BY_LANGUAGE);
    if (byLanguage !== null && typeof byLanguage === 'object') {
      for (const value of Object.values(byLanguage as Record<string, unknown>)) {
        if (typeof value === 'string') out.add(value.trim().toLowerCase());
      }
    }
    return out;
  }

  private async validateTarget(
    input: UrlRedirectRuleInput,
    captureCount: number,
    channels: readonly RuleValidatorChannel[],
    refusals: UrlRedirectIssue[],
  ): Promise<{ ok: boolean; url: string | null; restrictedOn: string[]; unavailableOn: string[] }> {
    const out = { ok: true, url: null as string | null, restrictedOn: [] as string[], unavailableOn: [] as string[] };
    const target = input.target;
    if (target.kind === 'none') return out;
    if (target.kind === 'path') {
      const path = target.path.trim();
      if (path.startsWith('//') || path.startsWith('/\\') || path.includes('\\')) {
        refusals.push(issue('URL_REDIRECT_TARGET_OFFSITE', { reason: 'protocol_relative' }));
        out.ok = false;
        return out;
      }
      // A `.` or `..` segment resolves against the visitor's URL, and can turn the path into one
      // that names another site (`/..//host` is `//host`): the matcher never sends one either.
      if (pathHasDotSegment(path)) {
        refusals.push(issue('URL_REDIRECT_TARGET_INVALID', { reason: 'dot_segment' }));
        out.ok = false;
        return out;
      }
      if (!path.startsWith('/') || httpsTargetHost(path, []) !== null) {
        refusals.push(issue('URL_REDIRECT_TARGET_INVALID', { reason: 'not_a_path' }));
        out.ok = false;
        return out;
      }
      const highest = highestCaptureReference(path);
      if (highest > captureCount) {
        refusals.push(issue('URL_REDIRECT_TARGET_INVALID', { reason: 'capture', capture: highest, captures: captureCount }));
        out.ok = false;
        return out;
      }
      if (highest > 0 && path[1] === '$') {
        refusals.push(issue('URL_REDIRECT_TARGET_INVALID', { reason: 'leading_capture' }));
        out.ok = false;
      }
      return out;
    }
    if (target.kind === 'url') {
      const normalized = normalizeAbsoluteTarget(target.url.trim());
      if (normalized === null) {
        refusals.push(issue('URL_REDIRECT_TARGET_INVALID', { reason: 'not_a_url' }));
        out.ok = false;
        return out;
      }
      // IDNA folding can lengthen the host past the stored column (review item 2).
      if (normalized.url.length > URL_REDIRECT_TARGET_MAX) {
        refusals.push(issue('URL_REDIRECT_TARGET_INVALID', { reason: 'too_long' }));
        out.ok = false;
        return out;
      }
      if (highestCaptureReference(normalized.url) > captureCount) {
        refusals.push(issue('URL_REDIRECT_TARGET_INVALID', { reason: 'capture' }));
        out.ok = false;
        return out;
      }
      if (pathHasDotSegment(normalized.url)) {
        refusals.push(issue('URL_REDIRECT_TARGET_INVALID', { reason: 'dot_segment' }));
        out.ok = false;
        return out;
      }
      const { hosts } = await this.allowedHosts(channels);
      if (httpsTargetHost(normalized.url, hosts) === false) {
        refusals.push(issue('URL_REDIRECT_TARGET_OFFSITE', { host: normalized.host }));
        out.ok = false;
        return out;
      }
      out.url = normalized.url;
      return out;
    }
    // An entity: its type must have a present source, and the source must not report it missing.
    const entry = this.deps.registry.lookup(target.entityType);
    if (entry === null) {
      refusals.push(issue('URL_REDIRECT_TARGET_ENTITY_NOT_FOUND', { entityType: target.entityType }));
      out.ok = false;
      return out;
    }
    const missing = await entry.source.missing([target.entityId]);
    if (missing.has(target.entityId)) {
      refusals.push(issue('URL_REDIRECT_TARGET_ENTITY_NOT_FOUND', { entityType: target.entityType, entityId: target.entityId }));
      out.ok = false;
      return out;
    }
    const scoped = input.salesChannelId === null ? channels.filter((c) => c.active) : channels.filter((c) => c.id === input.salesChannelId);
    for (const channel of scoped) {
      const addresses = await entry.source.compileAddresses(channel.id, [target.entityId]);
      const found = addresses.get(target.entityId);
      if (found === undefined) out.unavailableOn.push(channel.id);
      else if (found.visibility === 'restricted') out.restrictedOn.push(channel.id);
    }
    return out;
  }

  /**
   * An exact rule on a live page (FR-016, research R-20 §6), as the compile decides it
   * ({@link pagesAtSource}): an "always" rule in the public
   * tier hides the page — refused unless confirmed; an "if not found" rule is inactive while the
   * page lives; a rule the compile puts in the lazy set (a restricted entity target, or any rule
   * on a closed channel) cannot hide it. An "if not found" rule at an address the storefront
   * redirects to a live page is inactive as well, and its warning says so. A former key an owner keeps is overridden by the rule.
   */
  private async checkLiveAddress(
    input: UrlRedirectRuleInput,
    sourcePath: string,
    sensitivity: ReadonlyMap<string, boolean>,
    scoped: readonly RuleValidatorChannel[],
    target: { restrictedOn: string[]; unavailableOn: string[] },
    refusals: UrlRedirectIssue[],
    warnings: UrlRedirectIssue[],
    confirmed: boolean,
  ): Promise<void> {
    const sources = this.deps.registry.list();
    let live: RuleValidatorChannel | null = null;
    let liveLazy = false;
    let waitsOn: RuleValidatorChannel | null = null;
    let former = false;
    for (const channel of scoped) {
      const pages = pagesAtSource({ sourcePath, languageCode: input.languageCode }, channel, sensitivity.get(channel.id) === true);
      const page = pageToCheck(input, pages);
      if (page === null) continue;
      const key = addressClassKey(page.languageCode, page.logicalPath);
      let cls: AddressClass | undefined;
      for (const entry of sources) {
        const classes = await entry.source.classifyPaths(channel.id, [page]);
        const found = classes.get(key);
        if (found === 'live') {
          cls = 'live';
          break;
        }
        if (found === 'former') cls = 'former';
      }
      // An address that only redirects to a page hides nothing and overrides no former key: the rule waits, whatever its tier.
      if (pages.served === null) {
        if (cls === 'live') waitsOn ??= channel;
        continue;
      }
      if (cls === 'live' && live === null) {
        live = channel;
        liveLazy = ruleTier(channel, entityStanding(input, channel.id, target)) === 'lazy';
      }
      if (cls === 'former') former = true;
    }
    if (live !== null) {
      if (liveLazy) warnings.push(issue('LAZY_RULE_OVER_LIVE_PAGE', { salesChannelId: live.id }));
      else if (input.applies === 'if_not_found') warnings.push(issue('SHADOWED_BY_LIVE_PAGE', { salesChannelId: live.id }));
      else if (!confirmed) refusals.push(issue('URL_REDIRECT_SHADOWS_LIVE_PAGE', { salesChannelId: live.id }));
    } else if (waitsOn !== null) {
      warnings.push(issue('BEHIND_REDIRECT_TO_LIVE_PAGE', { salesChannelId: waitsOn.id }));
    } else if (target.unavailableOn.length > 0) {
      warnings.push(issue('TARGET_UNAVAILABLE'));
    }
    if (former) warnings.push(issue('OVERRIDES_ENTITY_REDIRECT'));
  }

  /**
   * Whether the owners find no page at a path target on any channel the rule covers. A former key is
   * the graph check's to refuse, and an area the storefront serves itself (the cart, the catalogue)
   * is nobody's here, so neither counts as "no page". Asked by the form's check alone (issue #3131):
   * an import often runs before its pages exist, and one warning a row would bury its refusals.
   */
  async targetIsNoPage(input: UrlRedirectRuleInput): Promise<boolean> {
    if (input.target.kind !== 'path') return false;
    const channels = await this.deps.channels();
    const scoped = input.salesChannelId === null ? channels.filter((c) => c.active) : channels.filter((c) => c.id === input.salesChannelId);
    const sensitivity = await this.caseSensitivity(scoped.map((c) => c.id));
    const sources = this.deps.registry.list();
    const areas = await this.reservedSegments();
    for (const segment of STOREFRONT_PAGE_SEGMENTS) areas.add(segment);
    const blog = await this.blogPrefixes();
    let judged = false;
    for (const channel of scoped) {
      const pages = pagesAtTarget(input, channel, sensitivity.get(channel.id) === true);
      if (pages === null) continue;
      for (const { logicalPath } of pages) {
        const segments = logicalPath.slice(1).split('/').map((segment) => percentDecode(segment)?.toLowerCase() ?? segment);
        const first = segments[0] ?? '';
        if (areas.has(first) || (blog.has(first) && segments.length === 1)) return false;
      }
      judged = true;
      const keys = pages.map((page) => addressClassKey(page.languageCode, page.logicalPath));
      for (const entry of sources) {
        const classes = await entry.source.classifyPaths(channel.id, pages);
        if (keys.some((key) => classes.has(key))) return false;
      }
    }
    return judged;
  }

  /**
   * A rule with no language and an unprefixed source that can only answer in the lazy tier, on a
   * channel whose default language is prefixed (213 T153, ruling 2 on #2750): the storefront sends
   * such an address on to its language before the lazy tier is asked, so the rule never applies.
   * The tier is the compile's own decision ({@link ruleTier}); "unprefixed" is the storefront's
   * locale parse ({@link hopLanguages}), so a file or a language-neutral path is not one. Names the
   * first such channel, the source under its default language's prefix, and that language — the
   * language rule that would apply. A warning, never a refusal.
   */
  private behindLanguageRedirect(
    input: UrlRedirectRuleInput,
    sourcePath: string,
    scoped: readonly RuleValidatorChannel[],
    target: { readonly restrictedOn: readonly string[]; readonly unavailableOn: readonly string[] },
  ): UrlRedirectIssue | null {
    if (sourcePath.startsWith('//')) return null;
    const bare = sourcePath.length > 1 && sourcePath.endsWith('/') ? sourcePath.slice(0, -1) : sourcePath;
    for (const channel of scoped) {
      if (!channel.active) continue;
      if (ruleTier(channel, entityStanding(input, channel.id, target)) !== 'lazy') continue;
      const urlLanguages = channelUrlLanguages(channel);
      const defaultLanguage = urlLanguages.find((l) => l.isDefault);
      if (defaultLanguage === undefined || !defaultLanguage.prefixed) continue;
      const parsed = hopLanguages(sourcePath, { urlLanguages, aliases: channelUrlLanguageAliases(channel) })[0];
      // `null`: matched on its raw path alone; a shorter logical path: the source carries a prefix.
      if (parsed === null || parsed === undefined || parsed.logicalPath !== bare) continue;
      return issue('LAZY_RULE_BEHIND_LANGUAGE_REDIRECT', {
        salesChannelId: channel.id,
        prefixedSource: storefrontPagePath({ path: sourcePath, languageCode: defaultLanguage.languageCode, channel }),
        languageCode: defaultLanguage.languageCode,
      });
    }
    return null;
  }
}

/** The warning for the first channel that would put the rule's language before a target already carrying a prefix. */
function repeatedTargetPrefix(input: UrlRedirectRuleInput, scoped: readonly RuleValidatorChannel[]): UrlRedirectIssue | null {
  if (input.languageCode === null || input.target.kind !== 'path') return null;
  for (const channel of scoped) {
    const targetPath = withoutRepeatedPrefix(input.target.path.trim(), input.languageCode, {
      urlLanguages: channelUrlLanguages(channel),
      aliases: channelUrlLanguageAliases(channel),
    });
    if (targetPath !== null) {
      return issue('TARGET_REPEATS_LANGUAGE_PREFIX', { salesChannelId: channel.id, targetPath, languageCode: input.languageCode });
    }
  }
  return null;
}

/**
 * The validator's reads of the stored rules, over the entity manager each call opens (or the one
 * a re-check under the write's locks hands it).
 */
export function createRuleValidatorStore(emFactory: () => EntityManager): RuleValidatorStore {
  return {
    findIdByNaturalKeyHash: async (hash) => (await emFactory().findOne(UrlRedirectRule, { naturalKeyHash: hash }))?.id ?? null,
    countInForce: async (channelIds, tx) => {
      const em = tx ?? emFactory();
      const out = new Map<string, { rules: number; patterns: number }>();
      for (const channelId of channelIds) {
        const scope = { $or: [{ salesChannelId: channelId }, { salesChannelId: null }] };
        const rules = await em.count(UrlRedirectRule, scope);
        const patterns = await em.count(UrlRedirectRule, { ...scope, matchType: { $ne: 'exact' as const } });
        out.set(channelId, { rules, patterns });
      }
      return out;
    },
    findCaseVariants: async (key, excludeId, em) => {
      const rows = await (em ?? emFactory()).find(UrlRedirectRule, {
        enabled: true,
        salesChannelId: key.salesChannelId,
        languageCode: key.languageCode,
        matchType: key.matchType,
        sourceQueryKey: key.sourceQueryKey,
        sourcePathFolded: key.sourcePathFolded,
        sourcePath: { $ne: key.sourcePath },
        ...(excludeId === null ? {} : { id: { $ne: excludeId } }),
      });
      return rows.map((row) => ({ id: row.id, sourcePath: row.sourcePath }));
    },
  };
}

/**
 * An absolute target with its host folded to IDNA ASCII (research R-6), so a homograph spelling
 * can never equal an allowed host; `null` when it is not a URL at all. The scheme, user-info and
 * port are left for {@link httpsTargetHost} to judge.
 */
export function normalizeAbsoluteTarget(url: string): { url: string; host: string } | null {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url);
  if (scheme === null) return null;
  const rest = url.slice(scheme[0].length);
  let end = rest.length;
  for (const stop of ['/', '?', '#']) {
    const at = rest.indexOf(stop);
    if (at >= 0 && at < end) end = at;
  }
  const authority = rest.slice(0, end);
  if (authority === '' || /\s/.test(authority)) return null;
  const at = authority.lastIndexOf('@');
  const userInfo = at >= 0 ? authority.slice(0, at + 1) : '';
  const hostPort = authority.slice(at + 1);
  const colon = hostPort.startsWith('[') ? hostPort.indexOf(']:') + 1 : hostPort.lastIndexOf(':');
  const host = colon > 0 ? hostPort.slice(0, colon) : hostPort;
  const port = colon > 0 ? hostPort.slice(colon) : '';
  const ascii = host.startsWith('[') ? host.toLowerCase() : domainToASCII(host.toLowerCase());
  if (ascii === '') return { url, host };
  return { url: `${scheme[0].toLowerCase()}${userInfo}${ascii}${port}${rest.slice(end)}`, host: ascii };
}
