import { randomUUID } from 'node:crypto';
import type { EntityManager, FilterQuery } from '@mikro-orm/postgresql';
import {
  LANGUAGE_FALLBACK,
  URL_REDIRECT_IMPORT_REPORT_ROWS_MAX,
  URL_REDIRECT_PATTERNS_PER_CHANNEL,
  URL_REDIRECT_RULES_PER_CHANNEL,
  addressClassKey,
  highestCaptureReference,
  isUuidShape,
  joinSegments,
  normalizeRequestPath,
  normalizeSource,
  urlRedirectRuleInputSchema,
  type AddressClass,
  type AdminViewerContext,
  type CompiledEntityAddresses,
  type FormerAddress,
  type UrlAddressSource,
  type UrlRedirectCsvRow,
  type UrlRedirectExportFilter,
  type UrlRedirectImportReport,
  type UrlRedirectImportReportRow,
  type UrlRedirectImportRevertResult,
  type UrlRedirectImportRulesOptions,
  type UrlRedirectImportSummary,
  type UrlRedirectIssue,
  type UrlRedirectRuleInput,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { resolveCommandActor, type CommandBus } from '@endora-commerce/platform/commands';
import { UrlRedirectImport } from '../entities/url-redirect-import.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { makeImportRulesCommand, makeRevertImportCommand, type ImportRecheck } from '../commands/import.commands.js';
import type { RuleRewrite, RuleWriteGuard } from '../commands/rule.commands.js';
import type { AddressSourceEntry, UrlAddressSourceRegistry } from './address-source-registry.js';
import { redirectsFormerKeys } from './former-key-lookup.js';
import type { FlattenedTarget, GraphReport, GraphRule } from './graph-check.js';
import { hopLanguages } from './hop-language.js';
import { pagesAtSource, pageToCheck } from './source-page.js';
import { chainLeftDetails, loopRefusal, refusalError, refusalSentence, warningSentence, type RuleMessageTranslate } from './issues.js';
import { lockRules } from './natural-key.js';
import { draftOf, formerKeyId, graphRule, languagesOf, type GraphRemoval } from './rule.service.js';
import type { NormalizedRule, RuleValidator, RuleValidatorChannel, RuleValidatorDeps, RuleValidatorStore } from './rule-validator.js';

/** What the import knows of a sales channel: the validator's view and its code, which the file names. */
export interface RuleImportChannel extends RuleValidatorChannel {
  readonly code: string;
}

/** `RuleService.checkGraph`: the one graph check of research R-12. */
export type RuleGraphCheck = (
  drafts: readonly GraphRule[],
  em: EntityManager,
  removal?: GraphRemoval,
  locked?: boolean,
  registry?: Pick<UrlAddressSourceRegistry, 'list'>,
) => Promise<GraphReport>;

export interface RuleImportDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly validator: RuleValidator;
  readonly registry: Pick<UrlAddressSourceRegistry, 'lookup' | 'list'>;
  readonly channels: () => Promise<readonly RuleImportChannel[]>;
  readonly graph: RuleGraphCheck;
  /** This module's bundle, for the report's sentences (T081a); without it they are English. */
  readonly translate?: RuleMessageTranslate;
}

/** The rows one query reads, or one owner call is asked about. */
const CHUNK = 1_000;
/** Graph passes before the import gives up converging: each pass refuses or flattens what the last one found. */
const GRAPH_PASSES = 6;
/** The imports `GET /imports` lists, newest first. */
const IMPORTS_LISTED = 100;
/** Which module's sources keep the former keys of each read-only origin (research R-3). */
const FORMER_KEY_OWNERS = { product: 'catalog', blog: 'blog' } as const;

function chunks<T>(items: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The administrator the call runs for: the ambient actor (composition item 2a), never a parameter. */
function ambientViewer(): AdminViewerContext {
  return { adminUserId: resolveCommandActor().actorAdminUserId };
}

/** One row of the file on its way through the import. */
interface RowState {
  readonly line: number;
  readonly row: UrlRedirectCsvRow;
  /** The row's `target_type`, or the one its target shows ({@link targetTypeOf}); `undefined` for a row that needs none. */
  targetType: string | undefined;
  outcome: UrlRedirectImportReportRow['outcome'] | null;
  issue: UrlRedirectIssue | null;
  warnings: string[];
  /** The details of a warning whose sentence names them, by its code (T153). */
  warningDetails: Map<string, Record<string, unknown>>;
  details: Record<string, unknown> | null;
  salesChannelId: string | null;
  languageCode: string | null;
  key: { hash: string; sourcePath: string; sourcePathFolded: string; sourceQueryKey: string } | null;
  existing: UrlRedirectRule | null;
  input: UrlRedirectRuleInput | null;
  normalized: NormalizedRule | null;
  /** The rule's id: the stored rule's for an update or a delete, a new one for a create. */
  id: string;
}

/**
 * The type of an upsert row's target. The file's own `target_type` wins; without one, a target
 * beginning with `/` is a path and one beginning with `http://` or `https://` a full URL (issue
 * #3129: a list from another shop has no such column). `null` for a target that shows no type.
 * The answer is only the type: the target then meets the checks a row that names it meets.
 */
function targetTypeOf(row: UrlRedirectCsvRow): string | undefined | null {
  if (row.target_type !== undefined || row.target === undefined || row.status === '410' || row.action === 'delete') return row.target_type;
  if (row.target.startsWith('/')) return 'path';
  return /^https?:\/\//i.test(row.target) ? 'url' : null;
}

const refuse = (state: RowState, issue: UrlRedirectIssue): void => {
  state.outcome = 'refused';
  state.issue = issue;
};

/** The rule columns an import may change; a row that changes none of them is `unchanged`. */
const COMPARED = [
  'sourceDisplay',
  'queryHandling',
  'applies',
  'statusCode',
  'targetKind',
  'targetPath',
  'targetUrl',
  'targetEntityType',
  'targetEntityId',
  'keepRemainder',
  'enabled',
  'note',
] as const;

function unchanged(stored: UrlRedirectRule, rule: NormalizedRule): boolean {
  return COMPARED.every((key) => ((stored as unknown as Record<string, unknown>)[key] ?? null) === ((rule as unknown as Record<string, unknown>)[key] ?? null));
}

function flattenedLocation(target: FlattenedTarget): string {
  return target.kind === 'path' ? target.path : target.kind === 'url' ? target.url : target.kind === 'entity' ? `${target.entityType}:${target.entityId}` : '';
}

function withTarget(rule: NormalizedRule, flattened: { target: FlattenedTarget; statusCode: 301 | 302 | 307 | 308 | 410 }): NormalizedRule {
  const target = flattened.target;
  return {
    ...rule,
    statusCode: flattened.statusCode,
    targetKind: target.kind,
    targetPath: target.kind === 'path' ? target.path : null,
    targetUrl: target.kind === 'url' ? target.url : null,
    targetEntityType: target.kind === 'entity' ? target.entityType : null,
    targetEntityId: target.kind === 'entity' ? target.entityId : null,
    keepRemainder: target.kind === 'path' && target.keepRemainder === true,
  };
}

/**
 * The address sources, read ahead for a whole file (research R-16): what the validator asks of
 * each row — the classes of the sources, which entity targets exist and where they are served —
 * is asked once per channel and chunk before the rows are validated, and answered from that copy.
 * A question nobody asked ahead goes to the source itself, so the answers are the sources' either
 * way; only the number of calls differs.
 */
class ReadAheadRegistry {
  readonly #entries: AddressSourceEntry[];
  readonly #classes = new Map<string, Map<string, AddressClass | null>>();
  readonly #missing = new Map<string, Map<string, boolean>>();
  readonly #addresses = new Map<string, Map<string, CompiledEntityAddresses | null>>();

  constructor(entries: readonly AddressSourceEntry[]) {
    this.#entries = entries.map((entry) => ({ contributorModuleId: entry.contributorModuleId, source: this.#wrap(entry.source) }));
  }

  list(): AddressSourceEntry[] {
    return this.#entries;
  }

  lookup(entityType: string): AddressSourceEntry | null {
    return this.#entries.find((entry) => entry.source.entityType === entityType) ?? null;
  }

  /** Classifies these items on a channel with every source, in chunks. */
  async classifyAhead(channelId: string, items: ReadonlyArray<{ languageCode: string; logicalPath: string }>): Promise<void> {
    for (const entry of this.#entries) {
      const cache = this.#cache(this.#classes, `${entry.source.entityType}\n${channelId}`);
      const wanted = items.filter((item) => !cache.has(addressClassKey(item.languageCode, item.logicalPath)));
      for (const part of chunks(wanted)) {
        const classes = await entry.source.classifyPaths(channelId, part);
        for (const item of part) {
          const key = addressClassKey(item.languageCode, item.logicalPath);
          cache.set(key, classes.get(key) ?? null);
        }
      }
    }
  }

  /** Which of these entities exist, and their addresses on these channels. */
  async entitiesAhead(entityType: string, ids: readonly string[], channelIds: readonly string[]): Promise<void> {
    const entry = this.lookup(entityType);
    if (entry === null || ids.length === 0) return;
    const missing = this.#cache(this.#missing, entityType);
    for (const part of chunks(ids.filter((id) => !missing.has(id)))) {
      const gone = await entry.source.missing(part);
      for (const id of part) missing.set(id, gone.has(id));
    }
    for (const channelId of channelIds) {
      const cache = this.#cache(this.#addresses, `${entityType}\n${channelId}`);
      for (const part of chunks(ids.filter((id) => !cache.has(id)))) {
        const found = await entry.source.compileAddresses(channelId, part);
        for (const id of part) cache.set(id, found.get(id) ?? null);
      }
    }
  }

  #cache<V>(caches: Map<string, Map<string, V>>, key: string): Map<string, V> {
    let cache = caches.get(key);
    if (cache === undefined) {
      cache = new Map();
      caches.set(key, cache);
    }
    return cache;
  }

  #wrap(source: UrlAddressSource): UrlAddressSource {
    const type = source.entityType;
    const wrapped: UrlAddressSource = {
      entityType: type,
      changeEvents: source.changeEvents,
      tracksMoves: source.tracksMoves,
      compileAddresses: async (channelId, ids) => {
        const cache = this.#cache(this.#addresses, `${type}\n${channelId}`);
        const asked = ids.filter((id) => !cache.has(id));
        if (asked.length > 0) {
          const found = await source.compileAddresses(channelId, asked);
          for (const id of asked) cache.set(id, found.get(id) ?? null);
        }
        const out = new Map<string, CompiledEntityAddresses>();
        for (const id of ids) {
          const found = cache.get(id);
          if (found != null) out.set(id, found);
        }
        return out;
      },
      visibleAddress: (request, id, languageCode) => source.visibleAddress(request, id, languageCode),
      classifyPaths: async (channelId, items) => {
        const cache = this.#cache(this.#classes, `${type}\n${channelId}`);
        const asked = items.filter((item) => !cache.has(addressClassKey(item.languageCode, item.logicalPath)));
        if (asked.length > 0) {
          const classes = await source.classifyPaths(channelId, asked);
          for (const item of asked) {
            const key = addressClassKey(item.languageCode, item.logicalPath);
            cache.set(key, classes.get(key) ?? null);
          }
        }
        const out = new Map<string, AddressClass>();
        for (const item of items) {
          const key = addressClassKey(item.languageCode, item.logicalPath);
          const cls = cache.get(key);
          if (cls != null) out.set(key, cls);
        }
        return out;
      },
      resolveKeys: (keys, viewer) => source.resolveKeys(keys, viewer),
      visibleToAdmin: (ids, viewer) => source.visibleToAdmin(ids, viewer),
      missing: async (ids) => {
        const cache = this.#cache(this.#missing, type);
        const asked = ids.filter((id) => !cache.has(id));
        if (asked.length > 0) {
          const gone = await source.missing(asked);
          for (const id of asked) cache.set(id, gone.has(id));
        }
        return new Set(ids.filter((id) => cache.get(id) === true));
      },
      formerAddresses: (channelId, cursor, limit) => source.formerAddresses(channelId, cursor, limit),
    };
    return wrapped;
  }
}

/** A position in the export: the rules at an offset, or a former-key source and its own cursor. */
type ExportCursor = { readonly p: 'r'; readonly o: number } | { readonly p: 'f'; readonly s: number; readonly c: string | null };

function encodeExportCursor(cursor: ExportCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeExportCursor(cursor: string | null): ExportCursor {
  if (cursor === null) return { p: 'r', o: 0 };
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
    const index = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
    if (parsed['p'] === 'r' && index(parsed['o'])) return { p: 'r', o: parsed['o'] };
    if (parsed['p'] === 'f' && index(parsed['s']) && (parsed['c'] === null || typeof parsed['c'] === 'string')) {
      return { p: 'f', s: parsed['s'], c: parsed['c'] as string | null };
    }
  } catch {
    // An unreadable cursor starts over, as the rule list's does.
  }
  return { p: 'r', o: 0 };
}

/**
 * The URL redirects file (`specs/213-url-redirects/contracts/csv-format.md`; research R-16): the
 * import behind `urlRedirectRuleCommandPort.importRules`, the export behind
 * `urlRedirectRuleReadPort.exportRows`, and the list and undo of applied imports
 * (`contracts/admin-api.md` §2).
 *
 * **An import validates every row as a save is validated** — the same {@link RuleValidator},
 * `pathHasDotSegment` included, and the same graph check (research R-12) over the whole file and
 * the stored rules — so a file cannot store what a save would refuse (coordinator ruling,
 * 2026-12-18). What differs is how the reads are made: the stored rules, the settings and the
 * address sources are read once for the whole file, not once per row, and the validator answers
 * from that copy (`RuleValidator.withDeps`).
 *
 * A refused row is reported with its code, its details and its sentence — in the request's
 * language (`options.language`), from this module's bundle (T081a) — and the other rows go ahead; a loop refuses every row in it, a chain its head unless `flattenChains`. Rows are
 * matched to stored rules by natural key; `action=delete` removes the rule, and is refused when
 * taking it away would put a loop in force (review N1). Read-only rows — the former keys the
 * products and the blog keep — are skipped. Business keys resolve through the sources'
 * `resolveKeys` within the calling administrator's visibility: an entity they may not see is
 * refused exactly as one that does not exist (review 11).
 *
 * An apply is **one** `url_redirect.import` Command (research R-15).
 */
export class RuleImportService {
  constructor(private readonly deps: RuleImportDeps) {}

  async importRules(rows: readonly UrlRedirectCsvRow[], options: UrlRedirectImportRulesOptions): Promise<UrlRedirectImportReport> {
    const viewer = ambientViewer();
    const channels = await this.deps.channels();
    const byCode = new Map(channels.map((channel) => [channel.code, channel]));
    const em = this.deps.emFactory();
    const states: RowState[] = rows.map((row, index) => ({
      line: index + 1,
      row,
      targetType: undefined,
      outcome: null,
      issue: null,
      warnings: [],
      warningDetails: new Map(),
      details: null,
      salesChannelId: null,
      languageCode: null,
      key: null,
      existing: null,
      input: null,
      normalized: null,
      id: randomUUID(),
    }));

    // --- Each row on its own: read-only rows, the channel, the natural key, duplicates ---------
    const firstByKey = new Map<string, number>();
    for (const state of states) {
      const { row } = state;
      if (row.origin === 'product' || row.origin === 'blog') {
        state.outcome = 'skipped_read_only';
        continue;
      }
      if (row.channel !== '') {
        const channel = byCode.get(row.channel);
        if (channel === undefined) {
          refuse(state, { code: 'UNKNOWN_SALES_CHANNEL', details: { channel: row.channel } });
          continue;
        }
        state.salesChannelId = channel.id;
      }
      state.languageCode = row.language === '' ? null : row.language;
      state.key = this.deps.validator.naturalKeyOf({
        salesChannelId: state.salesChannelId,
        languageCode: state.languageCode,
        matchType: row.match,
        source: row.source,
        queryHandling: row.query,
      });
      if (state.key === null) {
        // A source the validator refuses: an upsert row meets that refusal below, a delete row here.
        if (row.action === 'delete') {
          const problem = normalizeSource(row.source, { matchType: row.match, queryHandling: row.query, caseSensitive: true });
          if (!problem.ok) {
            const { code, ...details } = problem.problem;
            refuse(state, { code, details });
          }
        }
        continue;
      }
      const first = firstByKey.get(state.key.hash);
      if (first !== undefined) {
        refuse(state, { code: 'DUPLICATE_IN_FILE', details: { line: first } });
        continue;
      }
      firstByKey.set(state.key.hash, state.line);
    }

    // --- The stored rules the file names, read once ---------------------------------------------
    const existingByHash = new Map<string, UrlRedirectRule>();
    for (const part of chunks([...firstByKey.keys()])) {
      for (const rule of await em.find(UrlRedirectRule, { naturalKeyHash: { $in: part } })) existingByHash.set(rule.naturalKeyHash, rule);
    }
    for (const state of states) {
      if (state.outcome !== null || state.key === null) continue;
      state.existing = existingByHash.get(state.key.hash) ?? null;
      if (state.existing !== null) state.id = state.existing.id;
      if (state.row.action === 'delete') {
        if (state.existing === null) refuse(state, { code: 'URL_REDIRECT_RULE_NOT_FOUND', details: { source: state.row.source } });
      }
    }

    // --- Targets: business keys resolved within the caller's visibility (review 11) -------------
    const registry = new ReadAheadRegistry(this.deps.registry.list());
    const wanted = new Map<string, Set<string>>();
    for (const state of states) {
      if (state.outcome !== null || state.row.action === 'delete') continue;
      const type = targetTypeOf(state.row);
      if (type === null) {
        const types = ['path', 'url', ...registry.list().map((entry) => entry.source.entityType)].join(', ');
        refuse(state, { code: 'TARGET_TYPE_REQUIRED', details: { column: 'target_type', target: state.row.target ?? '', types } });
        continue;
      }
      state.targetType = type;
      if (type === undefined || type === 'path' || type === 'url' || state.row.target === undefined) continue;
      if (registry.lookup(type) === null) {
        refuse(state, { code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND', details: { entityType: type, target: state.row.target } });
        continue;
      }
      let values = wanted.get(type);
      if (values === undefined) {
        values = new Set();
        wanted.set(type, values);
      }
      values.add(state.row.target);
    }
    const resolved = new Map<string, Map<string, string>>();
    for (const [type, values] of wanted) {
      const source = (registry.lookup(type) as AddressSourceEntry).source;
      const out = new Map<string, string>();
      // An id names the entity itself, if the caller may see it; anything else is a business key
      // the source resolves for the caller — a category value without `/` as a Global key first
      // (214 §7.7) is the source's own rule.
      const ids = [...values].filter((value) => isUuidShape(value));
      for (const part of chunks(ids)) for (const id of await source.visibleToAdmin(part, viewer)) out.set(id, id);
      const keys = [...values].filter((value) => !out.has(value));
      for (const part of chunks(keys)) for (const [key, id] of await source.resolveKeys(part, viewer)) out.set(key, id);
      resolved.set(type, out);
    }

    // --- The rule each upsert row asks for, in the shape a save takes -----------------------------
    for (const state of states) {
      if (state.outcome !== null || state.row.action === 'delete') continue;
      const { row, targetType } = state;
      const status = Number(row.status) as 301 | 302 | 307 | 308 | 410;
      let target: UrlRedirectRuleInput['target'];
      if (targetType === undefined || row.target === undefined) target = { kind: 'none' };
      else if (targetType === 'path') target = { kind: 'path', path: row.target, ...(row.keep_remainder === 'true' ? { keepRemainder: true } : {}) };
      else if (targetType === 'url') target = { kind: 'url', url: row.target };
      else {
        const id = resolved.get(targetType)?.get(row.target);
        if (id === undefined) {
          refuse(state, { code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND', details: { entityType: targetType, target: row.target } });
          continue;
        }
        target = { kind: 'entity', entityType: targetType, entityId: id };
      }
      const parsed = urlRedirectRuleInputSchema.safeParse({
        salesChannelId: state.salesChannelId,
        languageCode: state.languageCode,
        matchType: row.match,
        source: row.source,
        queryHandling: row.query,
        applies: row.applies,
        statusCode: status,
        target,
        enabled: row.enabled === 'true',
        note: row.note === '' ? null : row.note,
      });
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const code = (issue as { params?: { code?: unknown } } | undefined)?.params?.code;
        refuse(state, { code: typeof code === 'string' ? code : 'VALIDATION_FAILED', details: { path: (issue?.path ?? []).map(String).join('.') } });
        continue;
      }
      state.input = parsed.data;
    }

    // --- Every upsert row through the validator a save runs, over reads made once ---------------
    const validator = await this.batchValidator(states, channels, registry, em);
    for (const state of states) {
      if (state.outcome !== null || state.input === null) continue;
      const existing = state.existing;
      const validation = await validator.validate(state.input, {
        id: existing?.id ?? null,
        confirmShadowing: false,
        existing: existing === null ? null : { salesChannelId: existing.salesChannelId ?? null, matchType: existing.matchType },
      });
      const refusals = validation.refusals.filter((issue) => issue.code !== 'URL_REDIRECT_SHADOWS_LIVE_PAGE');
      // An "always" row over a live page is accepted with that warning (US2 scenario 5): the file is the confirmation.
      if (refusals.length < validation.refusals.length) state.warnings.push('URL_REDIRECT_SHADOWS_LIVE_PAGE');
      state.warnings.push(...validation.warnings.map((warning) => warning.code));
      for (const warning of validation.warnings) if (warning.details !== undefined) state.warningDetails.set(warning.code, warning.details);
      const first = refusals[0];
      if (first !== undefined || validation.normalized === null) {
        refuse(state, first ?? { code: 'URL_REDIRECT_SOURCE_INVALID' });
        continue;
      }
      state.normalized = validation.normalized;
      if (existing !== null && unchanged(existing, validation.normalized)) state.outcome = 'unchanged';
    }

    // --- What the file adds to each channel, against the per-channel limits ---------------------
    await this.applyLimits(states, channels, em);
    // --- Case variants among the file's own rows (owner ruling OD-2) ----------------------------
    await this.refuseCaseVariantsInFile(states, channels, validator);

    // --- Loops and chains, over the whole file and the stored rules (research R-12) -------------
    const rewrites = await this.graphPasses(states, channels, registry, em, options.flattenChains);

    const report = await this.report(states, rewrites.length, options.language);
    const creates = states.filter((s) => s.outcome === 'created');
    const updates = states.filter((s) => s.outcome === 'updated');
    const deletes = states.filter((s) => s.outcome === 'deleted');
    if (options.dryRun || creates.length + updates.length + deletes.length + rewrites.length === 0) return report;

    const importId = randomUUID();
    const finalDrafts = (): GraphRule[] => [...creates, ...updates].map((s) => draftOf(s.normalized as NormalizedRule, s.id, s.existing?.createdAt ?? new Date(), s.existing?.version));
    const removal = (): GraphRemoval => ({
      previous: [...updates, ...deletes].map((s) => graphRule(s.existing as UrlRedirectRule)),
      removed: deletes.map((s) => s.id),
    });
    const guard: RuleWriteGuard = async (tx) => {
      // `url_redirects:rules` alone, never a lock per natural key (T082 ruling): every writer runs
      // its re-checks under it, so under it what a concurrent save committed meanwhile refuses the
      // import, never merges into it — the graph here, the keys, case variants and limits in the Command.
      await lockRules(tx);
      const recheck = await this.deps.graph(finalDrafts(), tx, removal(), true, registry);
      const loop = recheck.loops[0];
      if (loop !== undefined) {
        throw refusalError(loopRefusal(loop, loop.map((id) => recheck.sources[id] ?? { source: id, languageCode: null }), false));
      }
    };
    const result = await this.deps.commandBus.run(
      makeImportRulesCommand({
        importId,
        fileName: options.fileName,
        creates: creates.map((s) => ({ id: s.id, rule: s.normalized as NormalizedRule })),
        updates: updates.map((s) => ({ id: s.id, expectedVersion: (s.existing as UrlRedirectRule).version, rule: s.normalized as NormalizedRule })),
        deletes: deletes.map((s) => ({ id: s.id, expectedVersion: (s.existing as UrlRedirectRule).version })),
        rewrites,
        unchanged: report.unchanged,
        guard,
        recheck: this.recheck(channels),
      }),
    );
    return { ...report, importId: result.importId };
  }

  /**
   * The validator a save runs, answering its per-row reads from what was read once for the file:
   * the stored rules of the file's natural keys and folded sources, the per-channel counts, the
   * settings, and the sources' classes and entities (research R-16).
   */
  private async batchValidator(
    states: readonly RowState[],
    channels: readonly RuleImportChannel[],
    registry: ReadAheadRegistry,
    em: EntityManager,
  ): Promise<RuleValidator> {
    const upserts = states.filter((s) => s.outcome === null && s.input !== null);
    const holderByHash = new Map<string, string>();
    for (const state of states) if (state.existing !== null && state.key !== null) holderByHash.set(state.key.hash, state.existing.id);
    const folded = [...new Set(upserts.map((s) => s.key?.sourcePathFolded).filter((path): path is string => path !== undefined))];
    const variants: UrlRedirectRule[] = [];
    for (const part of chunks(folded)) variants.push(...(await em.find(UrlRedirectRule, { enabled: true, sourcePathFolded: { $in: part } })));
    const counts = new Map<string, { rules: number; patterns: number }>();
    for (const channel of channels) counts.set(channel.id, await this.countInForce(em, channel.id));
    const store: RuleValidatorStore = {
      findIdByNaturalKeyHash: async (hash) => holderByHash.get(hash) ?? null,
      countInForce: async (channelIds) => new Map(channelIds.map((id) => [id, counts.get(id) ?? { rules: 0, patterns: 0 }])),
      findCaseVariants: async (key, excludeId) =>
        variants
          .filter(
            (rule) =>
              (rule.salesChannelId ?? null) === key.salesChannelId &&
              (rule.languageCode ?? null) === key.languageCode &&
              rule.matchType === key.matchType &&
              rule.sourceQueryKey === key.sourceQueryKey &&
              rule.sourcePathFolded === key.sourcePathFolded &&
              rule.sourcePath !== key.sourcePath &&
              rule.id !== excludeId,
          )
          .map((rule) => ({ id: rule.id, sourcePath: rule.sourcePath })),
    };
    const settings = memoizedSettings(this.deps.validator);
    const validator = this.deps.validator.withDeps({ store, settings, registry, channels: async () => channels });

    // The live-address classes each exact row asks for, on each channel it covers (`checkLiveAddress`).
    const sensitivity = await validator.caseSensitivity(channels.map((c) => c.id));
    const byChannel = new Map<string, Array<{ languageCode: string; logicalPath: string }>>();
    const entityIds = new Map<string, Set<string>>();
    for (const state of upserts) {
      const input = state.input as UrlRedirectRuleInput;
      const covered = input.salesChannelId === null ? channels.filter((c) => c.active) : channels.filter((c) => c.id === input.salesChannelId);
      if (input.target.kind === 'entity') {
        const ids = entityIds.get(input.target.entityType) ?? new Set<string>();
        ids.add(input.target.entityId);
        entityIds.set(input.target.entityType, ids);
      }
      if (input.matchType !== 'exact' || state.key === null) continue;
      for (const channel of covered) {
        const source = { sourcePath: state.key.sourcePath, languageCode: input.languageCode };
        const page = pageToCheck(input, pagesAtSource(source, channel, sensitivity.get(channel.id) === true));
        if (page === null) continue;
        const items = byChannel.get(channel.id) ?? [];
        items.push(page);
        byChannel.set(channel.id, items);
      }
    }
    for (const [channelId, items] of byChannel) await registry.classifyAhead(channelId, items);
    for (const [type, ids] of entityIds) {
      await registry.entitiesAhead(
        type,
        [...ids],
        channels.filter((c) => c.active || upserts.some((s) => s.input?.salesChannelId === c.id)).map((c) => c.id),
      );
    }
    return validator;
  }

  private async countInForce(em: EntityManager, channelId: string): Promise<{ rules: number; patterns: number }> {
    const scope = { $or: [{ salesChannelId: channelId }, { salesChannelId: null }] };
    return {
      rules: await em.count(UrlRedirectRule, scope),
      patterns: await em.count(UrlRedirectRule, { ...scope, matchType: { $ne: 'exact' as const } }),
    };
  }

  /** Each created rule counts against every channel it covers; the rows past a limit are refused, in file order. */
  private async applyLimits(states: readonly RowState[], channels: readonly RuleImportChannel[], em: EntityManager): Promise<void> {
    const creates = states.filter((s) => s.outcome === null && s.normalized !== null && s.existing === null);
    if (creates.length === 0) return;
    const used = new Map<string, { rules: number; patterns: number }>();
    for (const channel of channels) used.set(channel.id, await this.countInForce(em, channel.id));
    for (const state of creates) {
      const rule = state.normalized as NormalizedRule;
      const covered = rule.salesChannelId === null ? channels.filter((c) => c.active) : channels.filter((c) => c.id === rule.salesChannelId);
      const pattern = rule.matchType !== 'exact';
      const full = covered.find((c) => (used.get(c.id)?.rules ?? 0) >= URL_REDIRECT_RULES_PER_CHANNEL);
      if (full !== undefined) {
        refuse(state, { code: 'URL_REDIRECT_LIMIT_REACHED', details: { limit: 'rules', max: URL_REDIRECT_RULES_PER_CHANNEL } });
        continue;
      }
      if (pattern && covered.some((c) => (used.get(c.id)?.patterns ?? 0) >= URL_REDIRECT_PATTERNS_PER_CHANNEL)) {
        refuse(state, { code: 'URL_REDIRECT_LIMIT_REACHED', details: { limit: 'patterns', max: URL_REDIRECT_PATTERNS_PER_CHANNEL } });
        continue;
      }
      for (const channel of covered) {
        const count = used.get(channel.id) as { rules: number; patterns: number };
        count.rules += 1;
        if (pattern) count.patterns += 1;
      }
    }
  }

  /** Two rows of the file whose sources differ only in case, on a channel that ignores case: the later one is refused. */
  private async refuseCaseVariantsInFile(states: readonly RowState[], channels: readonly RuleImportChannel[], validator: RuleValidator): Promise<void> {
    const groups = new Map<string, RowState[]>();
    for (const state of states) {
      const rule = state.normalized;
      if (state.outcome !== null && state.outcome !== 'unchanged') continue;
      if (rule === null || !rule.enabled) continue;
      const key = [rule.salesChannelId ?? '*', rule.languageCode ?? '', rule.matchType, rule.sourcePathFolded, rule.sourceQueryKey].join('\n');
      groups.set(key, [...(groups.get(key) ?? []), state]);
    }
    for (const group of groups.values()) {
      if (new Set(group.map((s) => s.normalized?.sourcePath)).size < 2) continue;
      const earlier: Array<RowState> = [];
      for (const state of group) {
        const rule = state.normalized as NormalizedRule;
        const alongside = earlier.map((s) => ({ ...(s.normalized as NormalizedRule), id: s.id }));
        const issue = await validator.caseVariantIssue(rule, state.id, channels, alongside);
        if (issue !== null && state.outcome === null) refuse(state, issue);
        else earlier.push(state);
      }
    }
  }

  /**
   * The graph check over the rows that are left: a loop refuses every row in it, a chain its head
   * (or, with `flattenChains`, points it at the final target); a delete or a disable that exposes a
   * loop refuses that row. Repeated, because a refused row leaves the graph and a flattened one
   * changes it, until a pass changes nothing.
   */
  private async graphPasses(
    states: RowState[],
    channels: readonly RuleImportChannel[],
    registry: ReadAheadRegistry,
    em: EntityManager,
    flatten: boolean,
  ): Promise<RuleRewrite[]> {
    for (const state of states) {
      if (state.outcome !== null) continue;
      if (state.row.action === 'delete') state.outcome = 'deleted';
      else if (state.normalized !== null) state.outcome = state.existing === null ? 'created' : 'updated';
    }
    const lineById = new Map(states.map((s) => [s.id, s.line]));
    const rewrites = new Map<string, RuleRewrite>();
    const rewrittenRules = new Map<string, UrlRedirectRule>();
    await this.classifyTargetsAhead(states, channels, registry);
    for (let pass = 0; pass < GRAPH_PASSES; pass++) {
      const live = states.filter((s) => s.outcome === 'created' || s.outcome === 'updated');
      const removals = states.filter((s) => s.outcome === 'deleted' || (s.outcome === 'updated' && s.existing !== null));
      if (live.length === 0 && removals.length === 0) return [...rewrites.values()];
      const byId = new Map(live.map((s) => [s.id, s]));
      const drafts = live.map((s) => draftOf(s.normalized as NormalizedRule, s.id, s.existing?.createdAt ?? new Date(), s.existing?.version));
      for (const [id, rewrite] of rewrites) {
        const stored = rewrittenRules.get(id) as UrlRedirectRule;
        drafts.push({ ...graphRule(stored), ...withTarget(stored as unknown as NormalizedRule, rewrite), id, createdAt: stored.createdAt, version: stored.version } as GraphRule);
      }
      const previous = [
        ...removals.map((s) => graphRule(s.existing as UrlRedirectRule)),
        ...[...rewrittenRules.values()].map((rule) => graphRule(rule)),
      ];
      const report = await this.deps.graph(drafts, em, { previous, removed: states.filter((s) => s.outcome === 'deleted').map((s) => s.id) }, false, registry);
      const name = (id: string): string | null => (byId.has(id) || states.some((s) => s.id === id && s.existing === null) ? null : id);
      const lines = (ids: readonly string[]) => ids.map((id) => lineById.get(id) ?? null);
      let changed = false;

      const preexisting = new Set(report.preexisting.map((loop) => [...loop].sort().join(',')));
      const unattributed: string[][] = [];
      for (const loop of report.loops) {
        const rows = loop.map((id) => byId.get(id)).filter((s): s is RowState => s !== undefined);
        if (rows.length === 0) {
          unattributed.push(loop);
          continue;
        }
        const issue = loopRefusal(
          loop.map(name),
          loop.map((id) => report.sources[id] ?? { source: id, languageCode: null }),
          preexisting.has([...loop].sort().join(',')),
        );
        for (const state of rows) refuse(state, { code: issue.code, details: { ...issue.details, lines: lines(loop) } });
        changed = true;
      }
      if (unattributed.length > 0) changed = (await this.attributeExposedLoops(removals, states, em, registry, lineById)) || changed;

      for (const chain of report.chains) {
        const head = byId.get(chain.ruleId);
        const via = chain.via.map((id) => byId.get(id)).find((s): s is RowState => s !== undefined);
        const owner = head ?? via;
        if (owner === undefined || owner.outcome === 'refused') continue;
        const ids = [chain.ruleId, ...chain.via];
        if (chain.formerKey) {
          refuse(owner, { code: 'URL_REDIRECT_CHAIN', details: { code: 'former_key', formerKey: true, chain: ids.map(name), lines: lines(ids) } });
        } else if (chain.unflattenable !== undefined) {
          refuse(owner, {
            code: 'URL_REDIRECT_CHAIN',
            details: { code: chain.unflattenable, chain: ids.map(name), unflattenable: chain.unflattenable, lines: lines(ids) },
          });
        } else if (!flatten || chain.flattened === null) {
          refuse(owner, { code: 'URL_REDIRECT_CHAIN', details: { chain: ids.map(name), lines: lines(ids) } });
        } else if (head !== undefined) {
          head.normalized = withTarget(head.normalized as NormalizedRule, chain.flattened);
          if (!head.warnings.includes('CHAIN_FLATTENED')) head.warnings.push('CHAIN_FLATTENED');
          head.details = { target: flattenedLocation(chain.flattened.target) };
        } else {
          // A stored rule chains into a row of the file: it is pointed at the final target too, in the same Command.
          const stored = (await em.findOne(UrlRedirectRule, { id: chain.ruleId })) as UrlRedirectRule;
          rewrittenRules.set(stored.id, stored);
          rewrites.set(stored.id, { ruleId: stored.id, expectedVersion: stored.version, target: chain.flattened.target, statusCode: chain.flattened.statusCode });
          if (!owner.warnings.includes('CHAIN_FLATTENED')) owner.warnings.push('CHAIN_FLATTENED');
          owner.details = { ruleId: stored.id, target: flattenedLocation(chain.flattened.target) };
        }
        changed = true;
      }
      if (!changed) {
        for (const warning of report.warnings) {
          const state = byId.get(warning.ruleId);
          if (state !== undefined && !state.warnings.includes(warning.code)) state.warnings.push(warning.code);
          // A stored rule a removal leaves is on no row: the rows that took its answer away say it (T140).
          if (warning.via === undefined || warning.left === undefined) continue;
          for (const removal of removals) {
            if (warning.exposedBy?.includes(removal.id) !== true || removal.warnings.includes(warning.code)) continue;
            removal.warnings.push(warning.code);
            removal.warningDetails.set(warning.code, chainLeftDetails([warning.ruleId, ...warning.via].map(name), warning.left));
          }
        }
        return [...rewrites.values()];
      }
    }
    return [...rewrites.values()];
  }

  /**
   * A loop no row of the file is in was exposed by a removal — a delete, or an update switching a
   * rule off (review N1). Which one is found by walking each removal alone.
   */
  private async attributeExposedLoops(
    removals: readonly RowState[],
    states: readonly RowState[],
    em: EntityManager,
    registry: ReadAheadRegistry,
    lineById: ReadonlyMap<string, number>,
  ): Promise<boolean> {
    let changed = false;
    for (const state of removals) {
      const stored = state.existing as UrlRedirectRule;
      const deleting = state.outcome === 'deleted';
      const drafts = deleting ? [] : [draftOf(state.normalized as NormalizedRule, state.id, stored.createdAt, stored.version)];
      const report = await this.deps.graph(drafts, em, { previous: [graphRule(stored)], ...(deleting ? { removed: [state.id] } : {}) }, false, registry);
      const loop = report.loops.find((cycle) => !cycle.includes(state.id));
      if (loop === undefined) continue;
      const preexisting = report.preexisting.some((cycle) => [...cycle].sort().join(',') === [...loop].sort().join(','));
      const issue = loopRefusal(
        loop.map((id) => (states.some((s) => s.id === id && s.existing === null) ? null : id)),
        loop.map((id) => report.sources[id] ?? { source: id, languageCode: null }),
        preexisting,
      );
      refuse(state, { code: issue.code, details: { ...issue.details, lines: loop.map((id) => lineById.get(id) ?? null) } });
      changed = true;
    }
    return changed;
  }

  /**
   * The graph check classifies a path target no rule answers — is it a former key? — one rule at a
   * time; those classes are read ahead for every row's path target, as the walk parses its first hop.
   */
  private async classifyTargetsAhead(states: readonly RowState[], channels: readonly RuleImportChannel[], registry: ReadAheadRegistry): Promise<void> {
    const sensitivity = await this.deps.validator.caseSensitivity(channels.map((c) => c.id));
    const byChannel = new Map<string, Array<{ languageCode: string; logicalPath: string }>>();
    for (const state of states) {
      const rule = state.normalized;
      if ((state.outcome !== 'created' && state.outcome !== 'updated') || rule === null || rule.targetKind !== 'path' || rule.targetPath === null) continue;
      if (highestCaptureReference(rule.targetPath) > 0) continue;
      const covered = rule.salesChannelId === null ? channels : channels.filter((c) => c.id === rule.salesChannelId);
      for (const channel of covered) {
        const caseSensitive = sensitivity.get(channel.id) === true;
        const languages = rule.languageCode !== null ? [{ code: rule.languageCode, logicalPath: rule.targetPath }] : hopLanguages(rule.targetPath, languagesOf(channel));
        for (const language of languages) {
          if (language === null) continue;
          const normalized = normalizeRequestPath(language.logicalPath, { caseSensitive });
          if (normalized === null) continue;
          const items = byChannel.get(channel.id) ?? [];
          items.push({ languageCode: language.code, logicalPath: joinSegments(normalized.folded) });
          byChannel.set(channel.id, items);
        }
      }
    }
    for (const [channelId, items] of byChannel) await registry.classifyAhead(channelId, items);
  }

  private async report(states: readonly RowState[], flattenedStored: number, language: TranslationLanguage = LANGUAGE_FALLBACK): Promise<UrlRedirectImportReport> {
    const count = (outcome: UrlRedirectImportReportRow['outcome']) => states.filter((s) => s.outcome === outcome).length;
    // One sentence per distinct refusal and warning: a file repeats the same few many times.
    const sentences = new Map<string, Promise<string>>();
    const sentence = (key: string, make: () => Promise<string>): Promise<string> => {
      let found = sentences.get(key);
      if (found === undefined) {
        found = make();
        sentences.set(key, found);
      }
      return found;
    };
    const listed: UrlRedirectImportReportRow[] = [];
    let truncated = 0;
    for (const state of states) {
      const outcome = state.outcome ?? 'refused';
      const plain = (outcome === 'created' || outcome === 'unchanged') && state.warnings.length === 0;
      if (plain) continue;
      if (listed.length >= URL_REDIRECT_IMPORT_REPORT_ROWS_MAX) {
        truncated += 1;
        continue;
      }
      const issue = state.issue;
      const warned = state.warnings.length > 0 && outcome !== 'refused';
      const message =
        issue === null
          ? null
          : await sentence(`r\n${JSON.stringify(issue)}`, () => refusalSentence(issue, language, this.deps.translate));
      const warningMessages = warned
        ? await Promise.all(
            state.warnings.map(async (code) => {
              const details = state.warningDetails.get(code);
              const key = details === undefined ? `w\n${code}` : `w\n${code}\n${JSON.stringify(details)}`;
              return { code, message: await sentence(key, () => warningSentence(code, language, this.deps.translate, details)) };
            }),
          )
        : [];
      listed.push({
        line: state.line,
        outcome,
        ...(issue !== null ? { code: issue.code, ...(issue.details === undefined ? {} : { details: issue.details }), message: message as string } : {}),
        ...(issue === null && state.details !== null ? { details: state.details } : {}),
        ...(warned ? { warnings: [...state.warnings], warningMessages } : {}),
      });
    }
    return {
      created: count('created'),
      updated: count('updated') + flattenedStored,
      unchanged: count('unchanged'),
      deleted: count('deleted'),
      skipped: count('skipped_read_only'),
      refused: count('refused'),
      rows: listed,
      ...(truncated > 0 ? { truncated } : {}),
    };
  }

  // -------------------------------------------------------------------------------------------
  // The export (`urlRedirectRuleReadPort.exportRows`)
  // -------------------------------------------------------------------------------------------

  /**
   * One page of the file: the stored rules ordered by channel, language, match type and source,
   * then the former keys the products and the blog keep, read-only. A rule whose entity target the
   * calling administrator may not see is left out and counted (review 11).
   */
  async exportRows(
    filter: UrlRedirectExportFilter,
    cursor: string | null,
    limit: number,
  ): Promise<{ rows: UrlRedirectCsvRow[]; omittedNotVisible: number; next: string | null }> {
    const viewer = ambientViewer();
    const channels = await this.deps.channels();
    const codeOf = new Map(channels.map((channel) => [channel.id, channel.code]));
    const position = decodeExportCursor(cursor);
    const formerOwners = this.formerOwners(filter);
    if (position.p === 'r' && (filter.origin === undefined || !(filter.origin in FORMER_KEY_OWNERS))) {
      const rules = await this.deps.emFactory().find(UrlRedirectRule, this.exportWhere(filter), {
        // Literal at the call site: a paged read ends its order on `id` (issue #1760).
        orderBy: { salesChannelId: 'asc nulls first', languageCode: 'asc nulls first', matchType: 'asc', sourcePath: 'asc', id: 'asc' },
        limit,
        offset: position.o,
      });
      const hidden = await this.hiddenTargets(
        rules.filter((rule) => rule.targetKind === 'entity').map((rule) => ({ entityType: rule.targetEntityType ?? '', entityId: rule.targetEntityId ?? '' })),
        viewer,
      );
      const visible = rules.filter((rule) => rule.targetKind !== 'entity' || !hidden.has(`${rule.targetEntityType}\n${rule.targetEntityId}`));
      const next: ExportCursor | null = rules.length === limit ? { p: 'r', o: position.o + limit } : formerOwners.length > 0 ? { p: 'f', s: 0, c: null } : null;
      return {
        rows: visible.map((rule) => ruleRow(rule, codeOf)),
        omittedNotVisible: rules.length - visible.length,
        next: next === null ? null : encodeExportCursor(next),
      };
    }
    const at = position.p === 'f' ? position : { p: 'f' as const, s: 0, c: null };
    const entry = formerOwners[at.s];
    if (entry === undefined) return { rows: [], omittedNotVisible: 0, next: null };
    const page = await entry.entry.source.formerAddresses(filter.channelId ?? null, at.c, limit);
    const items = page.items.filter((item) => filter.languageCode === undefined || item.languageCode?.toLowerCase() === filter.languageCode.toLowerCase());
    const hidden = await this.hiddenTargets(items.map((item) => ({ entityType: item.entityType, entityId: item.entityId })), viewer);
    const visible = items.filter((item) => !hidden.has(`${item.entityType}\n${item.entityId}`));
    const next: ExportCursor | null = page.next !== null ? { p: 'f', s: at.s, c: page.next } : at.s + 1 < formerOwners.length ? { p: 'f', s: at.s + 1, c: null } : null;
    return {
      rows: visible.map((item) => formerRow(item, entry.origin, codeOf, redirectsFormerKeys(entry.entry.source))),
      omittedNotVisible: items.length - visible.length,
      next: next === null ? null : encodeExportCursor(next),
    };
  }

  private exportWhere(filter: UrlRedirectExportFilter): FilterQuery<UrlRedirectRule> {
    const where: Record<string, unknown> = {};
    if (filter.channelId === 'all') where['salesChannelId'] = null;
    // Principle XII: a channel's rules are its own and the all-channels rules, never another channel's.
    else if (filter.channelId !== undefined) where['$or'] = [{ salesChannelId: filter.channelId }, { salesChannelId: null }];
    if (filter.languageCode !== undefined) where['languageCode'] = filter.languageCode;
    if (filter.origin !== undefined) where['origin'] = filter.origin;
    if (filter.enabled !== undefined) where['enabled'] = filter.enabled;
    return where as FilterQuery<UrlRedirectRule>;
  }

  /** The sources of the former keys the filter lets through: none for an all-channels export, and by whether the owner redirects them now. */
  private formerOwners(filter: UrlRedirectExportFilter): Array<{ entry: AddressSourceEntry; origin: 'product' | 'blog' }> {
    if (filter.channelId === 'all') return [];
    const origins = (Object.keys(FORMER_KEY_OWNERS) as Array<'product' | 'blog'>).filter((origin) => filter.origin === undefined || filter.origin === origin);
    return origins.flatMap((origin) =>
      this.deps.registry
        .list()
        .filter((entry) => entry.contributorModuleId === FORMER_KEY_OWNERS[origin])
        .filter((entry) => filter.enabled === undefined || filter.enabled === redirectsFormerKeys(entry.source))
        .map((entry) => ({ entry, origin })),
    );
  }

  /** The entity targets the administrator may not see, as `type \n id`; a type with no present source is hidden. */
  private async hiddenTargets(targets: ReadonlyArray<{ entityType: string; entityId: string }>, viewer: AdminViewerContext): Promise<Set<string>> {
    const byType = new Map<string, Set<string>>();
    for (const target of targets) byType.set(target.entityType, (byType.get(target.entityType) ?? new Set()).add(target.entityId));
    const hidden = new Set<string>();
    for (const [type, ids] of byType) {
      const entry = this.deps.registry.lookup(type);
      const visible = new Set<string>();
      if (entry !== null) for (const part of chunks([...ids])) for (const id of await entry.source.visibleToAdmin(part, viewer)) visible.add(id);
      for (const id of ids) if (!visible.has(id)) hidden.add(`${type}\n${id}`);
    }
    return hidden;
  }

  // -------------------------------------------------------------------------------------------
  // Applied imports and their undo (`contracts/admin-api.md` §2)
  // -------------------------------------------------------------------------------------------

  async listImports(): Promise<UrlRedirectImportSummary[]> {
    const rows = await this.deps.emFactory().find(UrlRedirectImport, {}, { orderBy: { createdAt: 'desc', id: 'asc' }, limit: IMPORTS_LISTED });
    return rows.map((row) => ({
      id: row.id,
      fileName: row.fileName,
      createdCount: row.createdCount,
      updatedCount: row.updatedCount,
      deletedCount: row.deletedCount,
      unchangedCount: row.unchangedCount,
      createdAt: row.createdAt.toISOString(),
      revertedAt: row.revertedAt == null ? null : row.revertedAt.toISOString(),
      revertible: row.revertedAt == null && row.preState != null,
    }));
  }

  /** One `url_redirect.import.revert` Command, under `url_redirects:rules` alone (T082 ruling). */
  async revert(importId: string): Promise<UrlRedirectImportRevertResult> {
    const recheck = this.recheck(await this.deps.channels());
    return this.deps.commandBus.run(makeRevertImportCommand({ importId, guard: (em) => lockRules(em), recheck }));
  }

  /** The channels and their case sensitivity — read on the write transaction — for the Commands' re-checks (T082a). */
  private recheck(channels: readonly RuleImportChannel[]): ImportRecheck {
    return {
      channels: channels.map((channel) => ({ id: channel.id, active: channel.active })),
      caseSensitivity: (em, channelIds) => this.deps.validator.caseSensitivity(channelIds, em),
    };
  }
}

/** The settings reads of one import: each (codes, channel) read once. */
function memoizedSettings(validator: RuleValidator): RuleValidatorDeps['settings'] {
  const inner = (validator as unknown as { deps: RuleValidatorDeps }).deps.settings;
  const cache = new Map<string, ReturnType<RuleValidatorDeps['settings']['getMany']>>();
  return {
    getMany(codes, salesChannelId, options) {
      if (options?.em !== undefined) return inner.getMany(codes, salesChannelId, options);
      const key = `${salesChannelId ?? '*'}\n${codes.join(',')}`;
      let found = cache.get(key);
      if (found === undefined) {
        found = inner.getMany(codes, salesChannelId);
        cache.set(key, found);
      }
      return found;
    },
  };
}

/** A stored rule as a row of the file. */
function ruleRow(rule: UrlRedirectRule, codeOf: ReadonlyMap<string, string>): UrlRedirectCsvRow {
  const target =
    rule.targetKind === 'path'
      ? { target_type: 'path', target: rule.targetPath ?? '/' }
      : rule.targetKind === 'url'
        ? { target_type: 'url', target: rule.targetUrl ?? '' }
        : rule.targetKind === 'entity'
          ? { target_type: rule.targetEntityType ?? '', target: rule.targetEntityId ?? '' }
          : {};
  return {
    action: 'upsert',
    channel: rule.salesChannelId == null ? '' : (codeOf.get(rule.salesChannelId) ?? rule.salesChannelId),
    language: rule.languageCode ?? '',
    match: rule.matchType,
    source: rule.sourceDisplay,
    query: rule.queryHandling,
    applies: rule.applies,
    status: String(rule.statusCode) as UrlRedirectCsvRow['status'],
    ...target,
    keep_remainder: rule.keepRemainder ? 'true' : 'false',
    enabled: rule.enabled ? 'true' : 'false',
    note: rule.note ?? '',
    origin: rule.origin,
    id: rule.id,
  };
}

/** A former key an owner keeps, as a read-only row: it re-imports as `skipped_read_only`. */
function formerRow(item: FormerAddress, origin: 'product' | 'blog', codeOf: ReadonlyMap<string, string>, redirects: boolean): UrlRedirectCsvRow {
  return {
    action: 'upsert',
    channel: item.salesChannelId === null ? '' : (codeOf.get(item.salesChannelId) ?? item.salesChannelId),
    language: item.languageCode ?? '',
    match: 'exact',
    source: item.logicalPath,
    query: 'ignore',
    applies: 'if_not_found',
    status: '308',
    target_type: item.entityType,
    target: item.entityId,
    keep_remainder: 'false',
    enabled: redirects ? 'true' : 'false',
    note: '',
    origin,
    id: formerKeyId(item),
  };
}
