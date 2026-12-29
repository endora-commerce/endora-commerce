import { createHash, randomUUID } from 'node:crypto';
import type { EntityManager, FilterQuery } from '@mikro-orm/postgresql';
import {
  addressClassKey,
  buildRedirectMap,
  channelUrlLanguageAliases,
  channelUrlLanguages,
  joinSegments,
  matchRedirect,
  normalizeRequestPath,
  storefrontPagePath,
  type AdminViewerContext,
  type CompiledEntityAddresses,
  type FormerAddress,
  type UrlRedirectBulkBody,
  type UrlRedirectBulkValidateBody,
  type UrlRedirectBulkValidateResponse,
  type UrlRedirectCheckUrlBody,
  type UrlRedirectCheckUrlResponse,
  type UrlRedirectCreateBody,
  type UrlRedirectIssue,
  type UrlRedirectListQuery,
  type UrlRedirectRule as UrlRedirectRuleResponse,
  type UrlRedirectRuleInput,
  type UrlRedirectUpdateBody,
  type UrlRedirectValidateBody,
  type UrlRedirectValidateResponse,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import {
  makeBulkUpdateRulesCommand,
  makeCreateRuleCommand,
  makeDeleteRuleCommand,
  makeUpdateRuleCommand,
  type RuleRewrite,
  type RuleWriteGuard,
} from '../commands/rule.commands.js';
import { findNotFoundEntry } from '../commands/not-found.commands.js';
import type { UrlAddressSourceRegistry } from './address-source-registry.js';
import { redirectsFormerKeys } from './former-key-lookup.js';
import { lockNaturalKeys, lockRules } from './natural-key.js';
import { hopLanguages, type HopChannelLanguages, type HopLanguage } from './hop-language.js';
import { checkRuleGraph, type GraphChannel, type GraphReport, type GraphRule, type GraphRuleStore } from './graph-check.js';
import { chainLeftDetails, loopRefusal, refusalError, throwFirstRefusal } from './issues.js';
import type { NormalizedRule, RuleValidator, RuleValidatorChannel } from './rule-validator.js';
import { loopWithOf, ruleStanding, type CompileSnapshot, type RuleStanding } from './rule-standing.js';

export interface RuleServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly validator: RuleValidator;
  readonly registry: Pick<UrlAddressSourceRegistry, 'lookup' | 'list'>;
  readonly channels: () => Promise<readonly RuleValidatorChannel[]>;
  /** The last compile of each channel asked for (T154); an unknown channel is left out. */
  readonly snapshots: (channelIds: readonly string[]) => Promise<ReadonlyMap<string, CompileSnapshot>>;
  /** The system-default channel, on which an all-channels rule is read when no channel is asked for. */
  readonly defaultChannelId: () => Promise<string | null>;
}

/** Where a response row's tier and health are read: from the compile, or not at all (a save's own answer). */
interface RespondScope {
  /** `false` for a save: the rule just changed, so no compile has seen it. */
  readonly standing: boolean;
  /** Standings already read in this request — the health filter's — so the compile is read once. */
  readonly standings?: ReadonlyMap<string, RuleStanding>;
  /** The channel the list is filtered by, on which an all-channels rule is read. */
  readonly channelId?: string | undefined;
  /** Give an entity target its address (`resolvedTarget`, T156): list rows and the single read. */
  readonly addresses?: boolean;
  /**
   * Give an entity target its name (`targetLabel`, T159) in the language this answers: list rows
   * and the single read. Asked only when the rows hold an entity target.
   */
  readonly labelLanguage?: () => Promise<string | null>;
}

/** The rule fields a create, update or validate body carries. */
function ruleInput(body: UrlRedirectCreateBody | UrlRedirectUpdateBody | UrlRedirectValidateBody): UrlRedirectRuleInput {
  return {
    salesChannelId: body.salesChannelId,
    languageCode: body.languageCode,
    matchType: body.matchType,
    source: body.source,
    queryHandling: body.queryHandling,
    applies: body.applies,
    statusCode: body.statusCode,
    target: body.target,
    enabled: body.enabled,
    note: body.note ?? null,
  };
}

export function graphRule(row: UrlRedirectRule): GraphRule {
  return {
    id: row.id,
    salesChannelId: row.salesChannelId ?? null,
    languageCode: row.languageCode ?? null,
    matchType: row.matchType,
    sourcePath: row.sourcePath,
    sourcePathFolded: row.sourcePathFolded,
    sourceDisplay: row.sourceDisplay,
    sourceQuery: row.sourceQuery ?? null,
    queryHandling: row.queryHandling,
    keepRemainder: row.keepRemainder,
    statusCode: row.statusCode,
    targetKind: row.targetKind,
    targetPath: row.targetPath ?? null,
    targetUrl: row.targetUrl ?? null,
    targetEntityType: row.targetEntityType ?? null,
    targetEntityId: row.targetEntityId ?? null,
    enabled: row.enabled,
    version: row.version,
    createdAt: row.createdAt,
  };
}

/** A normalised rule as the graph check reads it, under the id it is saved with. */
export function draftOf(rule: NormalizedRule, id: string, createdAt: Date, version?: number): GraphRule {
  return {
    id,
    salesChannelId: rule.salesChannelId,
    languageCode: rule.languageCode,
    matchType: rule.matchType,
    sourcePath: rule.sourcePath,
    sourcePathFolded: rule.sourcePathFolded,
    sourceDisplay: rule.sourceDisplay,
    sourceQuery: rule.sourceQuery,
    queryHandling: rule.queryHandling,
    keepRemainder: rule.keepRemainder,
    statusCode: rule.statusCode,
    targetKind: rule.targetKind,
    targetPath: rule.targetPath,
    targetUrl: rule.targetUrl,
    targetEntityType: rule.targetEntityType,
    targetEntityId: rule.targetEntityId,
    enabled: rule.enabled,
    ...(version === undefined ? {} : { version }),
    createdAt,
  };
}

/** A channel's URL languages and split aliases (`url-shape.md` §2), for the language parse of ruling Q1. */
export function languagesOf(channel: { languages: readonly string[]; defaultLanguage: string; prefixDefaultLanguage: boolean }): HopChannelLanguages {
  const facts = { languages: channel.languages, defaultLanguage: channel.defaultLanguage, prefixDefaultLanguage: channel.prefixDefaultLanguage };
  return { urlLanguages: channelUrlLanguages(facts), aliases: channelUrlLanguageAliases(facts) };
}

/**
 * Loops, and chains unless they are flattened; a former-key chain, or one with no flattened target,
 * never is. A rule for every channel chains once per channel, which is one refusal (issue #3210).
 */
function graphRefusals(report: GraphReport, flatten: boolean, ownId: string | null): UrlRedirectIssue[] {
  const name = (id: string) => (id === ownId ? null : id);
  const out: UrlRedirectIssue[] = [];
  const cycleKey = (loop: readonly string[]) => [...loop].sort().join(',');
  const preexisting = new Set(report.preexisting.map(cycleKey));
  for (const loop of report.loops) {
    // Every rule of the cycle by id and by source as written, with its language, so the operator
    // knows what to change or delete with it (review N1; review of #2726, nit). A loop already in
    // force is refused all the same, and says so (review of #2726 delta, D3).
    const sources = loop.map((id) => report.sources[id] ?? { source: id, languageCode: null });
    out.push(loopRefusal(loop.map(name), sources, preexisting.has(cycleKey(loop))));
  }
  for (const chain of report.chains) {
    if (chain.formerKey) out.push({ code: 'URL_REDIRECT_CHAIN', details: { code: 'former_key', formerKey: true, chain: [name(chain.ruleId)] } });
    // A keep-the-rest prefix into a non-prefix rule: no flattening removes it (review N2).
    else if (chain.unflattenable !== undefined) {
      out.push({
        code: 'URL_REDIRECT_CHAIN',
        details: {
          // `code` picks the envelope's `errors.URL_REDIRECT_CHAIN.keep_remainder` sentence.
          code: chain.unflattenable,
          chain: [chain.ruleId, ...chain.via].map(name),
          unflattenable: chain.unflattenable,
        },
      });
    }
    // A chain whose language branches disagree has no one target to flatten to (ruling Q1).
    else if (!flatten || chain.flattened === null) out.push({ code: 'URL_REDIRECT_CHAIN', details: { chain: [chain.ruleId, ...chain.via].map(name) } });
  }
  return [...new Map(out.map((refusal) => [JSON.stringify(refusal), refusal])).values()];
}

/** What a removal takes away from the graph: the stored rules leaving it, and the ids of those deleted. */
export interface GraphRemoval {
  readonly previous: readonly GraphRule[];
  readonly removed?: readonly string[];
}

const LIKE_ESCAPE = /[\\%_]/g;

/**
 * The candidate rows one `health`-filtered list request reads (review of #2755, nit 1). The health
 * is the last compile's, not a column, so the rows the other filters leave are read in the requested
 * order and kept when their health matches. 5 000 rows of four narrow columns is 25 pages of the
 * largest page size, so a common health fills its page in one request, and a channel at its limit
 * of 100 000 rules is scanned in at most 20. A request answers the matches of its window — fewer
 * than `limit`, or none — with a `nextCursor` while candidates are left (`admin-api.md` §1).
 */
export const HEALTH_SCAN_WINDOW = 5_000;

/** The list cursor: opaque to the caller, an offset into the ordered result here. */
function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: unknown };
    return typeof parsed.o === 'number' && Number.isInteger(parsed.o) && parsed.o >= 0 ? parsed.o : 0;
  } catch {
    return 0;
  }
}

/** Which module's sources keep the former keys of each read-only origin (research R-3). */
const FORMER_KEY_OWNERS = { product: 'catalog', blog: 'blog' } as const;
/** How the owners answer a former key: permanently (`permanentRedirect`), only when it is not a live key. */
const FORMER_KEY_STATUS = 308;
/** Items asked of a source per call; fixed, so a cursor into a page finds the same page again. */
const FORMER_PAGE = 200;

/** The most ids one `labels` call is asked for (T159): one call per entity type on a page of up to this many. */
const LABEL_CHUNK = 100;
/**
 * The pages of former keys one list request asks the owners' sources for (review of #2755, nit 2):
 * 2 000 keys. `q` and `targetEntityId` are applied here, so a selective one would otherwise read
 * every page of an owner in one request. A request that reaches the cap answers what it found —
 * fewer than `limit`, or none — with a `nextCursor` at the next page (`admin-api.md` §1).
 */
export const FORMER_PAGES_PER_REQUEST = 10;

/** A position in the read-only list: the source, its own cursor, and how many items of that page were used. */
interface FormerCursor {
  readonly s: number;
  readonly c: string | null;
  readonly k: number;
}

function encodeFormerCursor(cursor: FormerCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeFormerCursor(cursor: string | undefined): FormerCursor {
  const start = { s: 0, c: null, k: 0 };
  if (cursor === undefined) return start;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { s?: unknown; c?: unknown; k?: unknown };
    const index = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0;
    if (!index(parsed.s) || !index(parsed.k) || !(parsed.c === null || typeof parsed.c === 'string')) return start;
    return { s: parsed.s as number, c: parsed.c, k: parsed.k as number };
  } catch {
    return start;
  }
}

/**
 * A stable id for a former key, shaped as a UUID (version 8) so the row parses as a rule's; never a
 * rule's id. The owners compare keys and languages without regard to letter case, so every spelling of
 * one address has one id: a hop the tester followed names the row the list shows.
 */
export function formerKeyId(item: FormerAddress): string {
  const path = normalizeRequestPath(item.logicalPath, { caseSensitive: false });
  const logicalPath = path === null ? item.logicalPath : joinSegments(path.folded);
  const hex = createHash('sha256')
    .update(['url_redirects:former', item.entityType, item.salesChannelId ?? '', (item.languageCode ?? '').toLowerCase(), logicalPath].join('\n'))
    .digest('hex');
  const variant = ((Number.parseInt(hex[16] as string, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A former key as a read-only row of the rule list (`contracts/admin-api.md` §1, T155). */
function formerKeyRow(item: FormerAddress, origin: 'product' | 'blog', redirects: boolean): UrlRedirectRuleResponse {
  return {
    id: formerKeyId(item),
    salesChannelId: item.salesChannelId,
    languageCode: item.languageCode,
    matchType: 'exact',
    source: item.logicalPath,
    sourceDisplay: item.logicalPath,
    queryHandling: 'ignore',
    applies: 'if_not_found',
    statusCode: FORMER_KEY_STATUS,
    target: { kind: 'entity', entityType: item.entityType, entityId: item.entityId },
    // Not redirected at present: its owner answers it only while `seo` is on (issue #3207).
    enabled: redirects,
    note: null,
    origin,
    tier: 'none',
    importId: null,
    hitCount: 0,
    lastHitAt: null,
    version: 1,
    createdAt: item.createdAt,
    updatedAt: item.createdAt,
    health: redirects ? 'kept_by_owner' : 'kept_by_owner_inactive',
  };
}

const SORT_COLUMN: Record<UrlRedirectListQuery['sort'], keyof UrlRedirectRule> = {
  source: 'sourcePath',
  hits: 'hitCount',
  lastHitAt: 'lastHitAt',
  createdAt: 'createdAt',
};

/**
 * The rule operations behind the admin API (`specs/213-url-redirects/contracts/admin-api.md` §1):
 * reads, the live check, and the saves — each save validated, graph-checked (research R-12) and
 * then written by exactly one Command (research R-15).
 *
 * `tier` and `health` are read from the last compile of the rule's channel (T154,
 * `rule-standing.ts`); a save answers `not_compiled`, since no compile has seen it yet.
 */
export class RuleService {
  constructor(private readonly deps: RuleServiceDeps) {}

  async list(query: UrlRedirectListQuery, viewer: AdminViewerContext): Promise<{ data: UrlRedirectRuleResponse[]; nextCursor: string | null }> {
    if (query.origin === 'product' || query.origin === 'blog') return this.listFormer(query, query.origin, viewer);
    const where: Record<string, unknown> = {};
    const and: Array<FilterQuery<UrlRedirectRule>> = [];
    if (query.channelId === 'all') where['salesChannelId'] = null;
    // Principle XII: a channel's rules are its own and the all-channels rules, never another channel's.
    else if (query.channelId !== undefined) and.push({ $or: [{ salesChannelId: query.channelId }, { salesChannelId: null }] });
    if (query.languageCode !== undefined) where['languageCode'] = query.languageCode;
    if (query.matchType !== undefined) where['matchType'] = query.matchType;
    if (query.origin !== undefined) where['origin'] = query.origin;
    if (query.statusCode !== undefined) where['statusCode'] = query.statusCode;
    if (query.enabled !== undefined) where['enabled'] = query.enabled;
    if (query.health === 'disabled') where['enabled'] = false;
    if (query.targetEntityType !== undefined) where['targetEntityType'] = query.targetEntityType;
    if (query.targetEntityId !== undefined) where['targetEntityId'] = query.targetEntityId;
    if (query.q !== undefined) {
      const like = `%${query.q.replace(LIKE_ESCAPE, (c) => `\\${c}`)}%`;
      and.push({ $or: [{ sourceDisplay: { $ilike: like } }, { targetPath: { $ilike: like } }, { targetUrl: { $ilike: like } }] });
    }
    if (and.length > 0) where['$and'] = and;
    const offset = decodeCursor(query.cursor);
    const em = this.deps.emFactory();
    const listChannelId = query.channelId === 'all' ? undefined : query.channelId;
    const scope: RespondScope = {
      standing: true,
      addresses: true,
      channelId: listChannelId,
      labelLanguage: () => this.labelLanguage(query.languageCode ?? null, listChannelId ?? null),
    };
    // A stored rule is never kept by an owner.
    if (query.health === 'kept_by_owner' || query.health === 'kept_by_owner_inactive') return { data: [], nextCursor: null };
    if (query.health !== undefined && query.health !== 'disabled') {
      // The health is the last compile's, not a column: read from one window of the rows the other
      // filters leave, in the requested order, with the compile read once for the filter and the
      // answer alike (T154; review of #2755, nit 1). The cursor is a position among those rows.
      if (where['enabled'] === false) return { data: [], nextCursor: null };
      where['enabled'] = true;
      const candidates = await em.find(UrlRedirectRule, where as FilterQuery<UrlRedirectRule>, {
        // Literal at the call site: a paged read ends its order on `id` (issue #1760).
        orderBy: { [SORT_COLUMN[query.sort]]: query.order === 'asc' ? 'asc nulls last' : 'desc nulls last', id: 'asc' },
        fields: ['id', 'salesChannelId', 'enabled', 'updatedAt', 'sourcePath', 'languageCode'],
        limit: HEALTH_SCAN_WINDOW + 1,
        offset,
        disableIdentityMap: true,
      });
      const scanned = candidates.slice(0, HEALTH_SCAN_WINDOW);
      const standings = await this.standings(scanned, scope);
      const pageIds: string[] = [];
      let next: number | null = null;
      for (const [index, row] of scanned.entries()) {
        if (standings.get(row.id)?.health !== query.health) continue;
        if (pageIds.length === query.limit) {
          next = offset + index;
          break;
        }
        pageIds.push(row.id);
      }
      if (next === null && candidates.length > HEALTH_SCAN_WINDOW) next = offset + HEALTH_SCAN_WINDOW;
      const rows = pageIds.length === 0 ? [] : await this.deps.emFactory().find(UrlRedirectRule, { id: { $in: pageIds } });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const page = pageIds.map((id) => byId.get(id)).filter((row): row is UrlRedirectRule => row !== undefined);
      return { data: await this.respond(page, viewer, { ...scope, standings }), nextCursor: next === null ? null : encodeCursor(next) };
    }
    const rows = await em.find(UrlRedirectRule, where as FilterQuery<UrlRedirectRule>, {
      orderBy: { [SORT_COLUMN[query.sort]]: query.order === 'asc' ? 'asc nulls last' : 'desc nulls last', id: 'asc' },
      limit: query.limit + 1,
      offset,
    });
    const page = rows.slice(0, query.limit);
    const data = await this.respond(page, viewer, scope);
    return { data, nextCursor: rows.length > query.limit ? encodeCursor(offset + query.limit) : null };
  }

  /**
   * The former keys an owner keeps, read-only (T155, research R-3): read page by page from the
   * `formerAddresses` of the sources the owner contributes, filtered here, in the owners' order. The
   * cursor names the source, that source's own cursor and how many items of its page were used.
   * One request asks for at most {@link FORMER_PAGES_PER_REQUEST} pages.
   */
  private async listFormer(
    query: UrlRedirectListQuery,
    origin: 'product' | 'blog',
    viewer: AdminViewerContext,
  ): Promise<{ data: UrlRedirectRuleResponse[]; nextCursor: string | null }> {
    const none = { data: [], nextCursor: null };
    // Every former key belongs to a channel, is exact and answers 308: no other value lists one.
    if (query.channelId === 'all') return none;
    if (query.matchType !== undefined && query.matchType !== 'exact') return none;
    if (query.statusCode !== undefined && query.statusCode !== FORMER_KEY_STATUS) return none;
    if (query.health !== undefined && query.health !== 'kept_by_owner' && query.health !== 'kept_by_owner_inactive') return none;
    const channelId = query.channelId ?? null;
    const q = query.q?.toLowerCase();
    const matches = (item: FormerAddress): boolean =>
      (channelId === null || item.salesChannelId === null || item.salesChannelId === channelId) &&
      (query.languageCode === undefined || item.languageCode?.toLowerCase() === query.languageCode.toLowerCase()) &&
      (query.targetEntityType === undefined || item.entityType === query.targetEntityType) &&
      (query.targetEntityId === undefined || item.entityId === query.targetEntityId) &&
      (q === undefined || item.logicalPath.toLowerCase().includes(q));
    const sources = this.deps.registry.list().filter((entry) => {
      if (entry.contributorModuleId !== FORMER_KEY_OWNERS[origin]) return false;
      // On or off is the owner's answer for all its keys at once.
      const redirects = redirectsFormerKeys(entry.source);
      return (query.enabled ?? redirects) === redirects && (query.health === undefined || (query.health === 'kept_by_owner') === redirects);
    });
    let { s: at, c: cursor, k: skip } = decodeFormerCursor(query.cursor);
    const found: Array<{ item: FormerAddress; redirects: boolean }> = [];
    let next: FormerCursor | null = null;
    let asked = 0;
    while (at < sources.length && next === null) {
      const { source } = sources[at] as (typeof sources)[number];
      const redirects = redirectsFormerKeys(source);
      const page = await source.formerAddresses(channelId, cursor, FORMER_PAGE);
      asked += 1;
      for (let i = skip; i < page.items.length; i++) {
        if (found.length === query.limit) {
          next = { s: at, c: cursor, k: i };
          break;
        }
        const item = page.items[i] as FormerAddress;
        if (matches(item)) found.push({ item, redirects });
      }
      if (next !== null) break;
      if (page.next === null) {
        at += 1;
        cursor = null;
      } else {
        cursor = page.next;
      }
      skip = 0;
      // A full page, or the pages one request may ask for: the caller goes on from the next page.
      if ((found.length === query.limit || asked >= FORMER_PAGES_PER_REQUEST) && at < sources.length) next = { s: at, c: cursor, k: 0 };
    }
    const keyed = found.map(({ item, redirects }) => ({ item, row: formerKeyRow(item, origin, redirects) }));
    const items = keyed.map(({ item, row }) => ({
      key: row.id,
      entityType: item.entityType,
      entityId: item.entityId,
      salesChannelId: item.salesChannelId,
      languageCode: item.languageCode,
    }));
    const addresses = await this.entityAddresses(items, channelId ?? undefined);
    const labels = await this.entityLabels(items, viewer, () => this.labelLanguage(query.languageCode ?? null, channelId));
    return {
      data: keyed.map(({ row }) => {
        const resolved = addresses.get(row.id);
        const label = labels.get(row.id);
        return { ...row, ...(label === undefined ? {} : { targetLabel: label }), ...(resolved === undefined ? {} : { resolvedTarget: resolved }) };
      }),
      nextCursor: next === null ? null : encodeFormerCursor(next),
    };
  }

  async get(id: string, viewer: AdminViewerContext): Promise<UrlRedirectRuleResponse> {
    const row = await this.deps.emFactory().findOne(UrlRedirectRule, { id });
    if (row === null) throw refusalError({ code: 'URL_REDIRECT_RULE_NOT_FOUND', details: { ruleId: id } });
    const [rule] = await this.respond([row], viewer, {
      standing: true,
      addresses: true,
      labelLanguage: () => this.labelLanguage(row.languageCode ?? null, row.salesChannelId ?? null),
    });
    return { ...(rule as UrlRedirectRuleResponse), resolvedTarget: rule?.resolvedTarget ?? resolvedTarget(row) };
  }

  /**
   * The language entity names are asked in (T159): the one given, else the default language of the
   * channel, else of the system-default channel; `null` when there is no channel at all.
   */
  private async labelLanguage(languageCode: string | null, channelId: string | null): Promise<string | null> {
    if (languageCode !== null) return languageCode;
    const channels = await this.deps.channels();
    const id = channelId ?? (await this.deps.defaultChannelId());
    return channels.find((channel) => channel.id === id)?.defaultLanguage ?? null;
  }

  /**
   * Each row's tier and health on the channel it is read on: its own, else the list's channel,
   * else the system-default channel (T154, `contracts/admin-api.md` §1).
   */
  private async standings(
    rows: readonly Pick<UrlRedirectRule, 'id' | 'salesChannelId' | 'enabled' | 'updatedAt' | 'sourcePath' | 'languageCode'>[],
    scope: RespondScope,
  ): Promise<Map<string, RuleStanding>> {
    const out = new Map<string, RuleStanding>();
    if (rows.length === 0) return out;
    const shared = rows.some((row) => row.salesChannelId == null && row.enabled) ? (scope.channelId ?? (await this.deps.defaultChannelId())) : null;
    const channelOf = (row: Pick<UrlRedirectRule, 'salesChannelId'>) => row.salesChannelId ?? shared;
    const wanted = new Set<string>();
    for (const row of rows) {
      const channelId = channelOf(row);
      if (row.enabled && channelId !== null) wanted.add(channelId);
    }
    const snapshots = await this.deps.snapshots([...wanted]);
    for (const row of rows) {
      const channelId = channelOf(row);
      out.set(row.id, ruleStanding(row, channelId === null ? null : (snapshots.get(channelId) ?? null)));
    }
    return out;
  }

  /** The entity types a rule's entity target may name: the present sources' (T157), ordered by name. */
  targetEntityTypes(): { entityType: string }[] {
    return this.deps.registry.list().map((entry) => ({ entityType: entry.source.entityType }));
  }

  /** The form's live check: every refusal and warning a save would meet; writes nothing. */
  async validate(body: UrlRedirectValidateBody): Promise<UrlRedirectValidateResponse> {
    const input = ruleInput(body);
    const stored = body.id === undefined ? null : await this.deps.emFactory().findOne(UrlRedirectRule, { id: body.id });
    const validation = await this.deps.validator.validate(input, {
      id: body.id ?? null,
      confirmShadowing: body.confirmShadowing === true,
      existing: stored === null ? null : { salesChannelId: stored.salesChannelId ?? null, matchType: stored.matchType },
    });
    const refusals = [...validation.refusals];
    const warnings = [...validation.warnings];
    if (validation.normalized !== null && refusals.length === 0) {
      const ownId = body.id ?? randomUUID();
      const removal: GraphRemoval | undefined = stored === null ? undefined : { previous: [graphRule(stored)] };
      const report = await this.checkGraph([draftOf(validation.normalized, ownId, stored?.createdAt ?? new Date())], this.deps.emFactory(), removal);
      refusals.push(...graphRefusals(report, body.flattenChains === true, ownId));
      // A target that is another rule's source: the chain or the loop says what to do about it.
      const chained = report.chains.some((chain) => chain.ruleId === ownId) || report.loops.some((loop) => loop.includes(ownId));
      // A target that repeats its language's prefix is told so, which says why no page is there.
      const explained = warnings.some((warning) => warning.code === 'TARGET_REPEATS_LANGUAGE_PREFIX');
      if (!chained && !explained && (await this.deps.validator.targetIsNoPage(input))) warnings.push({ code: 'TARGET_NOT_A_PAGE' });
      warnings.push(...this.graphWarnings(report, ownId));
    }
    return {
      refusals,
      warnings,
      normalizedSource: validation.normalized?.sourcePath ?? null,
      resolvedTarget:
        validation.normalized === null
          ? []
          : [{ languageCode: validation.normalized.languageCode, location: validation.normalized.targetPath ?? validation.normalized.targetUrl }],
    };
  }

  async create(body: UrlRedirectCreateBody, viewer: AdminViewerContext): Promise<UrlRedirectRuleResponse> {
    const id = randomUUID();
    const prepared = await this.prepare(body, null, id);
    if (body.notFoundEntryId !== undefined) await this.assertNotFoundEntry(body.notFoundEntryId, prepared.rule.salesChannelId);
    const result = await this.deps.commandBus.run(
      makeCreateRuleCommand({
        id,
        rule: prepared.rule,
        origin: body.notFoundEntryId === undefined ? 'manual' : 'not_found_log',
        ...(body.notFoundEntryId === undefined ? {} : { notFoundEntryId: body.notFoundEntryId }),
        rewrites: prepared.rewrites,
        guard: prepared.guard,
      }),
    );
    const [rule] = await this.respond([result.rule as UrlRedirectRule], viewer, { standing: false });
    return rule as UrlRedirectRuleResponse;
  }

  async update(id: string, body: UrlRedirectUpdateBody, viewer: AdminViewerContext): Promise<UrlRedirectRuleResponse> {
    const existing = await this.deps.emFactory().findOne(UrlRedirectRule, { id });
    if (existing === null) throw refusalError({ code: 'URL_REDIRECT_RULE_NOT_FOUND', details: { ruleId: id } });
    if (existing.version !== body.expectedVersion) {
      throw refusalError({ code: 'URL_REDIRECT_VERSION_CONFLICT', details: { ruleId: id, version: existing.version } });
    }
    const prepared = await this.prepare(body, id, id, { salesChannelId: existing.salesChannelId ?? null, matchType: existing.matchType });
    const result = await this.deps.commandBus.run(
      makeUpdateRuleCommand({ id, rule: prepared.rule, expectedVersion: body.expectedVersion, rewrites: prepared.rewrites, guard: prepared.guard }),
    );
    const [rule] = await this.respond([result.rule as UrlRedirectRule], viewer, { standing: false });
    return rule as UrlRedirectRuleResponse;
  }

  /**
   * A delete that exposes a loop is refused like a disable (research R-12 amendment N1): checked
   * before the Command, and again under the rules' lock inside it.
   */
  async delete(id: string): Promise<void> {
    await this.assertRemovalSafe(this.deps.emFactory(), [id], 'delete');
    const guard: RuleWriteGuard = async (tx) => {
      await lockRules(tx);
      await this.assertRemovalSafe(tx, [id], 'delete', true);
    };
    await this.deps.commandBus.run(makeDeleteRuleCommand({ id, guard }));
  }

  /**
   * The exposure walk for rules leaving the graph: a disable or a delete of `ids` refuses with the
   * loop it would put in force. Rules removed together leave together, so deleting a cycle's own
   * rules alongside clears it. A removal writes no natural key, so it takes the rules' lock only.
   */
  private async assertRemovalSafe(em: EntityManager, ids: readonly string[], action: 'disable' | 'delete', locked = false): Promise<void> {
    const report = await this.removalReport(em, ids, action, locked);
    if (report !== null) throwFirstRefusal(graphRefusals(report, false, null));
  }

  /** The graph without `ids`, as a disable or a delete leaves it; `null` when none of them is in it. */
  private async removalReport(em: EntityManager, ids: readonly string[], action: 'disable' | 'delete', locked: boolean): Promise<GraphReport | null> {
    const rows = await em.find(UrlRedirectRule, { id: { $in: [...ids] }, enabled: true });
    if (rows.length === 0) return null;
    const previous = rows.map(graphRule);
    return action === 'delete'
      ? this.checkGraph([], em, { previous, removed: previous.map((rule) => rule.id) }, locked)
      : this.checkGraph(previous.map((rule) => ({ ...rule, enabled: false })), em, { previous }, locked);
  }

  /**
   * What a disable or a delete of these rules would leave behind (T140), for the confirmation to say
   * before the operator answers it. Only warnings: a loop is refused by the write itself, and a rule
   * that is already off, or gone, takes nothing away. Writes nothing.
   */
  async validateBulk(body: UrlRedirectBulkValidateBody): Promise<UrlRedirectBulkValidateResponse> {
    const report = await this.removalReport(this.deps.emFactory(), body.ids, body.action, false);
    return { warnings: report === null ? [] : this.graphWarnings(report, null) };
  }

  /**
   * Enabling puts rules back into the graph, so they meet the graph check a save meets (review
   * item 1) — before the Command, and again under the lock inside it — and the refusals a save
   * would answer for them today (`RuleValidator.revalidateStored`; T138, review N8), each naming the
   * rule. The per-channel limits count every stored rule, enabled or not, so enabling adds nothing
   * to them. A delete answers the id of the bulk deletion its undo is run by (owner ruling OD-1).
   */
  async bulk(body: UrlRedirectBulkBody): Promise<{ affected: number; operationId: string | null }> {
    const check = async (em: EntityManager, locked = false): Promise<void> => {
      const rows = await em.find(UrlRedirectRule, { id: { $in: [...body.ids] }, enabled: false });
      if (rows.length === 0) return;
      if (!locked) {
        const channels = await this.deps.channels();
        for (const row of rows) {
          const [refusal] = await this.deps.validator.revalidateStored({ ...row, enabled: true }, channels);
          if (refusal !== undefined) throw refusalError({ code: refusal.code, details: { ...refusal.details, ruleId: row.id } });
        }
      }
      // Inside the write transaction: the folded natural keys first, then the rules' lock (R-22 §3 step 1).
      if (locked) {
        await lockNaturalKeys(em, rows.map(foldedKeyOf));
        await lockRules(em);
      }
      // Case variants, among the stored rules and among the rules enabled together (owner ruling OD-2).
      const keys = rows.map((row) => ({
        id: row.id,
        salesChannelId: row.salesChannelId ?? null,
        languageCode: row.languageCode ?? null,
        matchType: row.matchType,
        sourcePath: row.sourcePath,
        sourcePathFolded: row.sourcePathFolded,
        sourceQueryKey: row.sourceQueryKey,
      }));
      for (const key of keys) {
        const variant = await this.deps.validator.caseVariantIssue(key, key.id, undefined, keys, locked ? em : undefined);
        if (variant !== null) throw refusalError(variant);
      }
      const report = await this.checkGraph(rows.map((row) => ({ ...graphRule(row), enabled: true })), em, undefined, locked);
      throwFirstRefusal(graphRefusals(report, false, null));
    };
    const action = body.action;
    if (action === 'enable') await check(this.deps.emFactory());
    else await this.assertRemovalSafe(this.deps.emFactory(), body.ids, action);
    const guard: RuleWriteGuard =
      action === 'enable'
        ? async (em) => {
            await check(em, true);
          }
        : async (em) => {
            await lockRules(em);
            await this.assertRemovalSafe(em, body.ids, action, true);
          };
    const result = await this.deps.commandBus.run(makeBulkUpdateRulesCommand({ ids: body.ids, action, guard }));
    return { affected: result.affected, operationId: result.operationId };
  }

  /** Which rule answers an address on a channel, what it does, and whether the address is live. */
  async checkUrl(body: UrlRedirectCheckUrlBody, viewer: AdminViewerContext): Promise<UrlRedirectCheckUrlResponse> {
    const channels = await this.deps.channels();
    const channel = channels.find((c) => c.id === body.channelId);
    if (channel === undefined) throw refusalError({ code: 'UNKNOWN_SALES_CHANNEL', details: { salesChannelId: body.channelId } });
    const { path, search } = splitUrl(body.url);
    const em = this.deps.emFactory();
    const rows = await em.find(UrlRedirectRule, { enabled: true, $or: [{ salesChannelId: channel.id }, { salesChannelId: null }] });
    const { hosts } = await this.deps.validator.allowedHosts(channels);
    const caseSensitive = (await this.deps.validator.caseSensitivity([channel.id])).get(channel.id) === true;
    const map = buildRedirectMap(
      { channelId: channel.id, revision: 0, caseSensitive, notFoundLog: false, allowedHosts: hosts, languages: [...channel.languages] },
      rows.map((row) => ({
        id: row.id,
        scope: row.salesChannelId == null ? ('all' as const) : ('channel' as const),
        matchType: row.matchType,
        sourcePath: caseSensitive ? row.sourcePath : row.sourcePathFolded,
        sourceQuery: row.sourceQuery ?? [],
        languageCode: row.languageCode ?? null,
        status: row.statusCode,
        queryHandling: row.queryHandling,
        keepRemainder: row.keepRemainder,
        createdAt: row.createdAt.toISOString(),
        target:
          row.targetKind === 'path'
            ? { kind: 'path' as const, path: row.targetPath ?? '/' }
            : row.targetKind === 'url'
              ? { kind: 'url' as const, url: row.targetUrl ?? '' }
              : row.targetKind === 'entity'
                ? { kind: 'entity' as const, entityType: row.targetEntityType ?? '', entityId: row.targetEntityId ?? '' }
                : { kind: 'none' as const },
      })),
    );
    // Parsed as the graph check parses a hop (ruling Q1); where the storefront would choose by cookie
    // or Accept-Language, its own fallback is the answer.
    const language = hopLanguages(path, languagesOf(channel), search)[0] ?? null;
    const decision = matchRedirect(map, { rawPath: path, search, language });
    const matched = decision === null ? null : (rows.find((row) => row.id === decision.ruleId) ?? null);
    const live = await this.isLive(channel, language, caseSensitive);
    return {
      rule: matched === null ? null : ((await this.respond([matched], viewer, { standing: true, channelId: channel.id }))[0] ?? null),
      decision:
        decision === null
          ? null
          : decision.kind === 'gone'
            ? { kind: 'gone' }
            : decision.kind === 'entity'
              ? { kind: 'entity', status: decision.status, entityType: decision.entityType, entityId: decision.entityId }
              : { kind: 'redirect', status: decision.status, location: decision.location },
      formerKey: null,
      live,
    };
  }

  /**
   * Validates, graph-checks and flattens a save; throws its first refusal. The guard re-runs the
   * check under the rules' lock, on the Command's transaction, with the flattened rule and its
   * rewrites applied: anything a concurrent save committed meanwhile is then refused, not merged.
   */
  private async prepare(
    body: UrlRedirectCreateBody | UrlRedirectUpdateBody,
    id: string | null,
    ownId: string,
    existing: { salesChannelId: string | null; matchType: 'exact' | 'prefix' | 'pattern' } | null = null,
  ): Promise<{ rule: NormalizedRule; rewrites: RuleRewrite[]; guard: RuleWriteGuard }> {
    const validation = await this.deps.validator.validate(ruleInput(body), { id, confirmShadowing: body.confirmShadowing === true, existing });
    throwFirstRefusal(validation.refusals);
    let rule = validation.normalized as NormalizedRule;
    const em = this.deps.emFactory();
    const stored = id === null ? null : await em.findOne(UrlRedirectRule, { id });
    const createdAt = stored?.createdAt ?? new Date();
    // An update also walks what its previous state answered: moving or disabling a rule may expose a loop (review N1).
    const removal: GraphRemoval | undefined = stored === null ? undefined : { previous: [graphRule(stored)] };
    const report = await this.checkGraph([draftOf(rule, ownId, createdAt, stored?.version)], em, removal);
    const flatten = body.flattenChains === true;
    throwFirstRefusal(graphRefusals(report, flatten, ownId));
    const rewrites: RuleRewrite[] = [];
    for (const chain of report.chains) {
      if (chain.flattened === null) continue;
      if (chain.ruleId === ownId) {
        const target = chain.flattened.target;
        rule = {
          ...rule,
          statusCode: chain.flattened.statusCode,
          targetKind: target.kind,
          targetPath: target.kind === 'path' ? target.path : null,
          targetUrl: target.kind === 'url' ? target.url : null,
          targetEntityType: target.kind === 'entity' ? target.entityType : null,
          targetEntityId: target.kind === 'entity' ? target.entityId : null,
          keepRemainder: target.kind === 'path' && target.keepRemainder === true,
        };
      } else if (!rewrites.some((r) => r.ruleId === chain.ruleId)) {
        rewrites.push({ ruleId: chain.ruleId, expectedVersion: chain.version ?? 0, target: chain.flattened.target, statusCode: chain.flattened.statusCode });
      }
    }
    const final = rule;
    const guard: RuleWriteGuard = async (tx) => {
      // Every natural key this write touches — its own, the one an update leaves, the flattened
      // rules' — locked folded, before the duplicate re-check (research R-22 §3 step 1).
      const rewritten = rewrites.length === 0 ? [] : await tx.find(UrlRedirectRule, { id: { $in: rewrites.map((r) => r.ruleId) } });
      await lockNaturalKeys(tx, [foldedKeyOf(final), ...(stored === null ? [] : [foldedKeyOf(stored)]), ...rewritten.map(foldedKeyOf)]);
      await lockRules(tx);
      if (final.enabled) {
        const variant = await this.deps.validator.caseVariantIssue(foldedKeyOf(final), id, undefined, [], tx);
        if (variant !== null) throw refusalError(variant);
      }
      // The per-channel limits, counted on this transaction: a save, or an import, committed while
      // this one waited for the lock may have taken the last place (213 T082a).
      const limit = await this.deps.validator.limitIssue(final, id, existing, undefined, tx);
      if (limit !== null) throw refusalError(limit);
      const drafts: GraphRule[] = [draftOf(final, ownId, createdAt, stored?.version)];
      for (const rewrite of rewrites) {
        const row = rewritten.find((r) => r.id === rewrite.ruleId) ?? null;
        if (row === null) continue;
        const target = rewrite.target;
        drafts.push({
          ...graphRule(row),
          statusCode: rewrite.statusCode,
          targetKind: target.kind,
          targetPath: target.kind === 'path' ? target.path : null,
          targetUrl: target.kind === 'url' ? target.url : null,
          targetEntityType: target.kind === 'entity' ? target.entityType : null,
          targetEntityId: target.kind === 'entity' ? target.entityId : null,
          keepRemainder: target.kind === 'path' && target.keepRemainder === true,
        });
      }
      // The previous state as committed now, under the lock: what this update takes away.
      const current = stored === null ? null : await tx.findOne(UrlRedirectRule, { id: stored.id });
      const removalNow: GraphRemoval | undefined = current === null ? undefined : { previous: [graphRule(current)] };
      throwFirstRefusal(graphRefusals(await this.checkGraph(drafts, tx, removalNow, true), false, ownId));
    };
    return { rule, rewrites, guard };
  }

  /**
   * The graph check of research R-12 for `drafts` — a save's, a bulk action's and an import's — reading the stored rules through `em` per
   * channel walked. `locked`: `em` is a write transaction holding `url_redirects:rules`, so each
   * channel's case sensitivity is read on it too, past the settings cache. Every channel is in it, active or not: a loop on an inactive channel would go
   * live the moment the channel is switched on (review nit).
   */
  async checkGraph(
    drafts: readonly GraphRule[],
    em: EntityManager,
    removal?: GraphRemoval,
    locked = false,
    /** Whose sources classify a target no rule answers: an import hands its read-ahead copy (research R-16). */
    registry: Pick<UrlAddressSourceRegistry, 'list'> = this.deps.registry,
  ): Promise<GraphReport> {
    const channels = await this.deps.channels();
    const { hosts, channelByHost } = await this.deps.validator.allowedHosts(channels);
    // Under the rules' lock, on the write transaction past the settings cache (review of #2726, finding 3).
    const sensitivity = await this.deps.validator.caseSensitivity(channels.map((c) => c.id), locked ? em : undefined);
    const graphChannels: GraphChannel[] = channels.map((c) => ({
      id: c.id,
      defaultLanguage: c.defaultLanguage,
      hosts: [...channelByHost.entries()].filter(([, channelId]) => channelId === c.id).map(([host]) => host),
      caseSensitive: sensitivity.get(c.id) === true,
      ...languagesOf(c),
    }));
    const store: GraphRuleStore = {
      inForce: async (channelId) =>
        (await em.find(UrlRedirectRule, { enabled: true, $or: [{ salesChannelId: channelId }, { salesChannelId: null }] })).map(graphRule),
      absoluteTargets: async () => (await em.find(UrlRedirectRule, { enabled: true, targetKind: 'url' })).map(graphRule),
    };
    const sources = registry.list();
    return checkRuleGraph({
      changed: drafts,
      ...(removal === undefined ? {} : { previous: removal.previous, ...(removal.removed === undefined ? {} : { removed: removal.removed }) }),
      store,
      channels: graphChannels,
      allowedHosts: hosts,
      classify: async (channelId, items) => {
        const out = new Map<string, 'live' | 'former'>();
        for (const entry of sources) {
          const classes = await entry.source.classifyPaths(channelId, items);
          for (const [key, cls] of classes) if (out.get(key) !== 'live') out.set(key, cls);
        }
        return out;
      },
    });
  }

  private graphWarnings(report: GraphReport, ownId: string | null): UrlRedirectIssue[] {
    const name = (id: string) => (id === ownId ? null : id);
    return report.warnings.map(
      (w): UrlRedirectIssue => ({
        code: w.code,
        // A keep-the-rest chain a removal leaves names its two rules, as the refusal of a save does (review of #2726).
        details:
          w.via === undefined || w.left === undefined ? { ruleId: name(w.ruleId) } : chainLeftDetails([w.ruleId, ...w.via].map(name), w.left),
      }),
    );
  }

  /**
   * A rule made from the not-found log names an entry that exists, on a channel the rule covers
   * (review nit): checked before the validation runs, and again in the Command that resolves it.
   */
  private async assertNotFoundEntry(entryId: string, salesChannelId: string | null): Promise<void> {
    await findNotFoundEntry(this.deps.emFactory(), entryId, salesChannelId);
  }

  /** Whether the address, in the language it parses to, is a live page; a file or neutral path never is. */
  private async isLive(channel: RuleValidatorChannel, language: HopLanguage | null, caseSensitive: boolean): Promise<boolean> {
    if (language === null) return false;
    const normalized = normalizeRequestPath(language.logicalPath, { caseSensitive });
    if (normalized === null) return false;
    const logicalPath = joinSegments(normalized.folded);
    const key = addressClassKey(language.code, logicalPath);
    for (const entry of this.deps.registry.list()) {
      const classes = await entry.source.classifyPaths(channel.id, [{ languageCode: language.code, logicalPath }]);
      if (classes.get(key) === 'live') return true;
    }
    return false;
  }

  /**
   * Response rows: tier and health from the last compile (T154) unless the row was just saved, and
   * on a list row with an entity target its address (`resolvedTarget`, T156) and its name
   * (`targetLabel`, T159).
   *
   * `targetLabel` is the entity's **name**, never its address, and only for a caller who may see
   * the entity: the owner's `labels` answers names for the ids the viewer may see under its own
   * admin read rule.
   */
  private async respond(rows: readonly UrlRedirectRule[], viewer: AdminViewerContext, scope: RespondScope): Promise<UrlRedirectRuleResponse[]> {
    const standings = scope.standings ?? (scope.standing ? await this.standings(rows, scope) : new Map<string, RuleStanding>());
    const entities = rows.filter((row) => row.targetKind === 'entity').map((row) => entityTargetOf(row));
    const addresses = scope.addresses === true ? await this.entityAddresses(entities, scope.channelId) : new Map<string, ResolvedTarget[]>();
    const labels = scope.labelLanguage === undefined ? new Map<string, string>() : await this.entityLabels(entities, viewer, scope.labelLanguage);
    const loopIds = [...new Set(rows.flatMap((row) => standings.get(row.id)?.loopWith ?? []))];
    const loopRules =
      loopIds.length === 0
        ? []
        : await this.deps.emFactory().find(UrlRedirectRule, { id: { $in: loopIds } }, { fields: ['id', 'sourceDisplay', 'languageCode'], disableIdentityMap: true });
    const loopRulesById = new Map(loopRules.map((rule) => [rule.id, rule]));
    return rows.map((row) => {
      const response = toResponse(row, standings.get(row.id));
      const loopWith = loopWithOf(standings.get(row.id)?.loopWith, loopRulesById);
      const resolved = addresses.get(row.id);
      const label = labels.get(row.id);
      return { ...response, ...(loopWith === undefined ? {} : { loopWith }), ...(label === undefined ? {} : { targetLabel: label }), ...(resolved === undefined ? {} : { resolvedTarget: resolved }) };
    });
  }

  /**
   * Each entity target's name for the viewer (T159), keyed by the item's key: one `labels` call per
   * entity type present, per {@link LABEL_CHUNK} ids. A type whose owner is off (no source listed)
   * or whose source has no `labels` is not asked; an id the owner does not name is left out.
   */
  private async entityLabels(
    items: readonly Pick<EntityTargetItem, 'key' | 'entityType' | 'entityId'>[],
    viewer: AdminViewerContext,
    language: () => Promise<string | null>,
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const byType = new Map<string, Set<string>>();
    for (const item of items) {
      const source = this.deps.registry.lookup(item.entityType)?.source;
      if (source?.labels === undefined) continue;
      byType.set(item.entityType, (byType.get(item.entityType) ?? new Set()).add(item.entityId));
    }
    if (byType.size === 0) return out;
    const languageCode = await language();
    if (languageCode === null) return out;
    const names = new Map<string, ReadonlyMap<string, string>>();
    for (const [entityType, ids] of byType) {
      const source = this.deps.registry.lookup(entityType)?.source;
      if (source?.labels === undefined) continue;
      const all = [...ids];
      const found = new Map<string, string>();
      for (let at = 0; at < all.length; at += LABEL_CHUNK) {
        for (const [id, name] of await source.labels(all.slice(at, at + LABEL_CHUNK), viewer, languageCode)) found.set(id, name);
      }
      names.set(entityType, found);
    }
    for (const item of items) {
      const name = names.get(item.entityType)?.get(item.entityId);
      if (name !== undefined) out.set(item.key, name);
    }
    return out;
  }

  /**
   * The storefront address of each entity target per language (T156), keyed by the item's key,
   * asked of the entity's own address source on the channel the row is read on — whether the
   * caller may see the entity or not (`contracts/admin-api.md` §1: a hidden target is shown by its
   * address). `null` where the entity has no address there.
   */
  private async entityAddresses(items: readonly EntityTargetItem[], listChannelId: string | undefined): Promise<Map<string, ResolvedTarget[]>> {
    const out = new Map<string, ResolvedTarget[]>();
    if (items.length === 0) return out;
    const channels = await this.deps.channels();
    const shared = items.some((item) => item.salesChannelId === null) ? (listChannelId ?? (await this.deps.defaultChannelId())) : null;
    const channelOf = (item: EntityTargetItem) => channels.find((c) => c.id === (item.salesChannelId ?? shared)) ?? null;
    const asked = new Map<string, Set<string>>();
    for (const item of items) {
      const channel = channelOf(item);
      if (channel === null) continue;
      const key = `${item.entityType}\n${channel.id}`;
      asked.set(key, (asked.get(key) ?? new Set()).add(item.entityId));
    }
    const found = new Map<string, ReadonlyMap<string, CompiledEntityAddresses>>();
    for (const [key, ids] of asked) {
      const [entityType, channelId] = key.split('\n') as [string, string];
      const entry = this.deps.registry.lookup(entityType);
      found.set(key, entry === null ? new Map() : await entry.source.compileAddresses(channelId, [...ids]));
    }
    for (const item of items) {
      const channel = channelOf(item);
      const paths = channel === null ? undefined : found.get(`${item.entityType}\n${channel.id}`)?.get(item.entityId)?.paths;
      out.set(item.key, channel === null || paths === undefined ? [{ languageCode: item.languageCode, location: null }] : addressesIn(paths, item.languageCode, channel));
    }
    return out;
  }
}

/** A row's entity target, as {@link RuleService.entityAddresses} reads it. */
interface EntityTargetItem {
  readonly key: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
}

type ResolvedTarget = { languageCode: string | null; location: string | null };

function entityTargetOf(row: UrlRedirectRule): EntityTargetItem {
  return {
    key: row.id,
    entityType: row.targetEntityType ?? '',
    entityId: row.targetEntityId ?? '',
    salesChannelId: row.salesChannelId ?? null,
    languageCode: row.languageCode ?? null,
  };
}

/**
 * An entity's browser paths on a channel: the rule's own language only for a language rule, every
 * language the entity has an address in for a raw-path rule, each under its language's prefix.
 */
function addressesIn(paths: ReadonlyMap<string, string>, languageCode: string | null, channel: RuleValidatorChannel): ResolvedTarget[] {
  const browserPath = (path: string, code: string): string | null => {
    try {
      return storefrontPagePath({ path, languageCode: code, channel });
    } catch {
      return null;
    }
  };
  if (languageCode !== null) {
    const match = [...paths].find(([code]) => code.toLowerCase() === languageCode.toLowerCase());
    return [{ languageCode, location: match === undefined ? null : browserPath(match[1], match[0]) }];
  }
  if (paths.size === 0) return [{ languageCode: null, location: null }];
  return [...paths].map(([code, path]) => ({ languageCode: code, location: browserPath(path, code) }));
}

function splitUrl(url: string): { path: string; search: string } {
  let rest = url.trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(rest);
  if (scheme !== null) rest = rest.slice(scheme[0].length) || '/';
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const q = rest.indexOf('?');
  const path = q < 0 ? rest : rest.slice(0, q);
  return { path: path.startsWith('/') ? path : `/${path}`, search: q < 0 ? '' : rest.slice(q) };
}

function resolvedTarget(row: UrlRedirectRule): Array<{ languageCode: string | null; location: string | null }> {
  return [{ languageCode: row.languageCode ?? null, location: row.targetPath ?? row.targetUrl ?? null }];
}

/** A stored rule as the admin API answers it (`urlRedirectRuleSchema`). */
export function toResponse(row: UrlRedirectRule, standing?: RuleStanding): UrlRedirectRuleResponse {
  const target: UrlRedirectRuleResponse['target'] =
    row.targetKind === 'path'
      ? { kind: 'path', path: row.targetPath ?? '/', ...(row.keepRemainder ? { keepRemainder: true } : {}) }
      : row.targetKind === 'url'
        ? { kind: 'url', url: row.targetUrl ?? '' }
        : row.targetKind === 'entity'
          ? { kind: 'entity', entityType: row.targetEntityType ?? '', entityId: row.targetEntityId ?? '' }
          : { kind: 'none' };
  return {
    id: row.id,
    salesChannelId: row.salesChannelId ?? null,
    languageCode: row.languageCode ?? null,
    matchType: row.matchType,
    source: row.sourcePath + ((row.sourceQueryKey ?? '') === '' ? '' : `?${row.sourceQueryKey}`),
    sourceDisplay: row.sourceDisplay,
    queryHandling: row.queryHandling,
    applies: row.applies,
    statusCode: row.statusCode,
    target,
    enabled: row.enabled,
    note: row.note ?? null,
    origin: row.origin,
    // A save's own answer: no compile has seen the rule yet (T154).
    tier: standing?.tier ?? 'none',
    importId: row.importId ?? null,
    hitCount: Number(row.hitCount),
    lastHitAt: row.lastHitAt == null ? null : row.lastHitAt.toISOString(),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    health: standing?.health ?? (row.enabled ? 'not_compiled' : 'disabled'),
  };
}

/** A rule's folded natural key, and the key the case-variant check reads. */
export function foldedKeyOf(rule: {
  salesChannelId?: string | null;
  languageCode?: string | null;
  matchType: string;
  sourcePath: string;
  sourcePathFolded: string;
  sourceQueryKey: string;
}): { salesChannelId: string | null; languageCode: string | null; matchType: 'exact' | 'prefix' | 'pattern'; sourcePath: string; sourcePathFolded: string; sourceQueryKey: string } {
  return {
    salesChannelId: rule.salesChannelId ?? null,
    languageCode: rule.languageCode ?? null,
    matchType: rule.matchType as 'exact' | 'prefix' | 'pattern',
    sourcePath: rule.sourcePath,
    sourcePathFolded: rule.sourcePathFolded,
    sourceQueryKey: rule.sourceQueryKey,
  };
}
