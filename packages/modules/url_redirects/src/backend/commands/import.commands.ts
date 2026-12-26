import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  URL_REDIRECT_PATTERNS_PER_CHANNEL,
  URL_REDIRECT_RULES_PER_CHANNEL,
  type UrlRedirectImportRevertResult,
} from '@endora-commerce/contracts';
import { applyUndo, type Command, type RevertRecord } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { UrlRedirectImport } from '../entities/url-redirect-import.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { refusalError } from '../services/issues.js';
import type { NormalizedRule } from '../services/rule-validator.js';
import {
  applyRewrites,
  assignRule,
  bump,
  changedEvent,
  channelsOf,
  flushRules,
  revertRecord,
  revertHandlersWith,
  ruleAuditState,
  ruleRevertHandlers,
  type RuleRewrite,
  type RuleWriteGuard,
} from './rule.commands.js';

/**
 * The import Commands (`specs/213-url-redirects/` research R-15, R-16; Constitution XIII):
 * `url_redirect.import` and `url_redirect.import.revert`.
 *
 * An import is **one** Command and one audit entry whatever the size of the file: the entry
 * carries the import's id and its counts, and the `url_redirect_imports` row holds the detail —
 * the undo state of every rule it created, updated, deleted or flattened (`pre_state`). A revert
 * replays that state through {@link ruleRevertHandlers}, the handlers of the single-rule
 * Commands: a rule whose content changed since the import is a conflict, left as it is; one that a
 * later import changed and its undo put back is not. The hit
 * counters are written by a raw update that leaves `version` alone (data-model §1), so a rule
 * whose only change since is its hit count is restored like any other.
 *
 * Validation, the graph check and the flattening are the import service's, before the Command;
 * the Command re-checks what a concurrent writer can change under it — the natural keys, the
 * versions, the case variants and the per-channel limits — after the guard has taken
 * `url_redirects:rules`. **Both Commands take that lock alone, never the per-key locks of
 * `lockNaturalKeys`** (T082 ruling): a file of 50 000 keys would exceed a default
 * `max_locks_per_transaction`, and every writer runs its re-checks under `url_redirects:rules`,
 * which is what serialises them. Every re-check reads the committed rows in chunks of
 * {@link READ_CHUNK}.
 */

/** The rows one query reads or matches by id or natural key. */
const READ_CHUNK = 1_000;

export interface ImportRulesInput {
  readonly importId: string;
  readonly fileName: string;
  readonly creates: ReadonlyArray<{ readonly id: string; readonly rule: NormalizedRule }>;
  readonly updates: ReadonlyArray<{ readonly id: string; readonly expectedVersion: number; readonly rule: NormalizedRule }>;
  readonly deletes: ReadonlyArray<{ readonly id: string; readonly expectedVersion: number }>;
  /** Stored rules a flattened chain points at its final target (research R-12 step 4). */
  readonly rewrites: readonly RuleRewrite[];
  /** Rows that matched a stored rule as it is: counted, not written. */
  readonly unchanged: number;
  /** Runs first on the Command's transaction: `url_redirects:rules`, and the graph re-check under it. */
  readonly guard?: RuleWriteGuard;
  /** What the case-variant and limit re-checks need beside the rules (T082a); without it they are not run. */
  readonly recheck?: ImportRecheck;
}

/** The channels and their case sensitivity, for the re-checks under `url_redirects:rules` (T082a). */
export interface ImportRecheck {
  /** Every sales channel; an all-channels rule counts against the limits of the active ones. */
  readonly channels: ReadonlyArray<{ readonly id: string; readonly active: boolean }>;
  /** Each channel's `url_redirects.case_sensitive`, read on the write transaction, past any cache. */
  caseSensitivity(em: EntityManager, channelIds: readonly string[]): Promise<ReadonlyMap<string, boolean>>;
}

export interface ImportRulesResult {
  readonly importId: string;
  readonly created: number;
  readonly updated: number;
  readonly deleted: number;
  readonly unchanged: number;
  readonly salesChannelIds: string[] | null;
}

function chunks<T>(items: readonly T[], size = READ_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function rulesById(em: EntityManager, ids: readonly string[]): Promise<Map<string, UrlRedirectRule>> {
  const out = new Map<string, UrlRedirectRule>();
  for (const part of chunks(ids)) for (const row of await em.find(UrlRedirectRule, { id: { $in: part } })) out.set(row.id, row);
  return out;
}

/** The stored rule for an update or a delete, at the version the import read. */
function current(rows: ReadonlyMap<string, UrlRedirectRule>, id: string, expectedVersion: number): UrlRedirectRule {
  const row = rows.get(id);
  if (row === undefined) throw refusalError({ code: 'URL_REDIRECT_RULE_NOT_FOUND', details: { ruleId: id } });
  if (row.version !== expectedVersion) throw refusalError({ code: 'URL_REDIRECT_VERSION_CONFLICT', details: { ruleId: id, version: row.version } });
  return row;
}

/** The scope a case variant shares: the natural key with the source folded (owner ruling OD-2). */
interface FoldedRule {
  readonly id: string;
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: string;
  readonly sourcePath: string;
  readonly sourcePathFolded: string;
  readonly sourceQueryKey: string;
}

function foldedScope(rule: Omit<FoldedRule, 'id' | 'sourcePath'>): string {
  return [rule.salesChannelId ?? '*', rule.languageCode ?? '', rule.matchType, rule.sourcePathFolded, rule.sourceQueryKey].join('\n');
}

/**
 * For each of `rules`, an enabled committed rule of the same scope whose source differs only in
 * case, on a channel the rule covers that ignores case — read in chunks, on the write transaction.
 * Rules in `excluded` (the ones the write itself changes) are not counted.
 */
async function committedCaseVariants(
  em: EntityManager,
  rules: readonly FoldedRule[],
  excluded: ReadonlySet<string>,
  recheck: ImportRecheck,
): Promise<Map<string, { holder: UrlRedirectRule; salesChannelIds: string[] }>> {
  const out = new Map<string, { holder: UrlRedirectRule; salesChannelIds: string[] }>();
  if (rules.length === 0) return out;
  const byScope = new Map<string, UrlRedirectRule[]>();
  for (const part of chunks([...new Set(rules.map((rule) => rule.sourcePathFolded))])) {
    for (const row of await em.find(UrlRedirectRule, { enabled: true, sourcePathFolded: { $in: part } })) {
      if (excluded.has(row.id)) continue;
      const scope = foldedScope({
        salesChannelId: row.salesChannelId ?? null,
        languageCode: row.languageCode ?? null,
        matchType: row.matchType,
        sourcePathFolded: row.sourcePathFolded,
        sourceQueryKey: row.sourceQueryKey,
      });
      byScope.set(scope, [...(byScope.get(scope) ?? []), row]);
    }
  }
  const found = rules
    .map((rule) => ({ rule, holder: (byScope.get(foldedScope(rule)) ?? []).find((row) => row.id !== rule.id && row.sourcePath !== rule.sourcePath) }))
    .filter((entry): entry is { rule: FoldedRule; holder: UrlRedirectRule } => entry.holder !== undefined);
  if (found.length === 0) return out;
  const sensitivity = await recheck.caseSensitivity(em, recheck.channels.map((channel) => channel.id));
  for (const { rule, holder } of found) {
    const covered = rule.salesChannelId === null ? recheck.channels : recheck.channels.filter((channel) => channel.id === rule.salesChannelId);
    const insensitive = covered.filter((channel) => sensitivity.get(channel.id) !== true).map((channel) => channel.id);
    if (insensitive.length > 0) out.set(rule.id, { holder, salesChannelIds: insensitive });
  }
  return out;
}

/** The import's created rules against each channel's limits, over the rules committed now. */
async function refuseOverLimits(em: EntityManager, creates: ImportRulesInput['creates'], recheck: ImportRecheck): Promise<void> {
  const added = new Map<string, { rules: number; patterns: number }>();
  for (const { rule } of creates) {
    const covered = rule.salesChannelId === null ? recheck.channels.filter((c) => c.active) : recheck.channels.filter((c) => c.id === rule.salesChannelId);
    for (const channel of covered) {
      const count = added.get(channel.id) ?? { rules: 0, patterns: 0 };
      count.rules += 1;
      if (rule.matchType !== 'exact') count.patterns += 1;
      added.set(channel.id, count);
    }
  }
  for (const [channelId, count] of added) {
    const scope = { $or: [{ salesChannelId: channelId }, { salesChannelId: null }] };
    if ((await em.count(UrlRedirectRule, scope)) + count.rules > URL_REDIRECT_RULES_PER_CHANNEL) {
      throw refusalError({ code: 'URL_REDIRECT_LIMIT_REACHED', details: { limit: 'rules', max: URL_REDIRECT_RULES_PER_CHANNEL } });
    }
    if (count.patterns > 0 && (await em.count(UrlRedirectRule, { ...scope, matchType: { $ne: 'exact' as const } })) + count.patterns > URL_REDIRECT_PATTERNS_PER_CHANNEL) {
      throw refusalError({ code: 'URL_REDIRECT_LIMIT_REACHED', details: { limit: 'patterns', max: URL_REDIRECT_PATTERNS_PER_CHANNEL } });
    }
  }
}

/**
 * What a writer committed since the file was validated, re-checked under `url_redirects:rules`
 * (T082a): a case variant of a rule the import enables, and the per-channel limits.
 */
async function recheckCommitted(em: EntityManager, input: ImportRulesInput, recheck: ImportRecheck): Promise<void> {
  const touched = new Set([...input.creates, ...input.updates, ...input.deletes].map((entry) => entry.id));
  for (const rewrite of input.rewrites) touched.add(rewrite.ruleId);
  const enabled = [...input.creates, ...input.updates].filter((entry) => entry.rule.enabled).map((entry) => ({ ...entry.rule, id: entry.id }));
  const variants = await committedCaseVariants(em, enabled, touched, recheck);
  const first = variants.values().next();
  if (!first.done) {
    const { holder, salesChannelIds } = first.value;
    throw refusalError({ code: 'URL_REDIRECT_SOURCE_CASE_VARIANT', details: { ruleId: holder.id, sourcePath: holder.sourcePath, salesChannelIds } });
  }
  await refuseOverLimits(em, input.creates, recheck);
}

/**
 * The records of a revert that would put a folded variant beside a rule committed since: a rule
 * restored enabled that is gone or switched off now (T082a). Read after the import's own created
 * rules are deleted, so they are not counted.
 */
async function revertVariantHolders(em: EntityManager, records: readonly RevertRecord[], recheck: ImportRecheck): Promise<Map<string, string>> {
  const enabledBefore = records.filter((rec) => (rec.before['row'] as Record<string, unknown> | null)?.['enabled'] === true);
  const now = await rulesById(em, enabledBefore.map((rec) => rec.recordId));
  const restoring: FoldedRule[] = [];
  for (const rec of enabledBefore) {
    const current = now.get(rec.recordId);
    if (current !== undefined && current.enabled) continue;
    const before = rec.before['row'] as Record<string, unknown>;
    restoring.push({
      id: rec.recordId,
      salesChannelId: (before['salesChannelId'] as string | null) ?? null,
      languageCode: (before['languageCode'] as string | null) ?? null,
      matchType: before['matchType'] as string,
      sourcePath: before['sourcePath'] as string,
      sourcePathFolded: before['sourcePathFolded'] as string,
      sourceQueryKey: (before['sourceQueryKey'] as string | null) ?? '',
    });
  }
  const variants = await committedCaseVariants(em, restoring, new Set(), recheck);
  return new Map([...variants].map(([id, { holder }]) => [id, holder.id]));
}

export function makeImportRulesCommand(input: ImportRulesInput): Command<ImportRulesResult> {
  return {
    action: 'url_redirect.import',
    objectType: 'url_redirect_import',
    objectId: input.importId,
    run: async ({ em }) => {
      await input.guard?.(em);
      if (input.recheck !== undefined) await recheckCommitted(em, input, input.recheck);
      // The import row first: every rule it writes references it.
      const record = em.create(UrlRedirectImport, {
        id: input.importId,
        // By code point, as the column and the request schema count: a UTF-16 cut can split a pair.
        fileName: [...input.fileName].slice(0, 255).join(''),
        createdCount: input.creates.length,
        updatedCount: input.updates.length + input.rewrites.length,
        deletedCount: input.deletes.length,
        unchangedCount: input.unchanged,
        createdAt: new Date(),
      });
      em.persist(record);
      await em.flush();

      const revert: RevertRecord[] = [];
      const states: Array<{ salesChannelId: string | null }> = [];
      const stored = await rulesById(em, [...input.updates.map((u) => u.id), ...input.deletes.map((d) => d.id)]);
      for (const update of input.updates) {
        const row = current(stored, update.id, update.expectedVersion);
        const before = ruleAuditState(row);
        states.push({ salesChannelId: row.salesChannelId ?? null });
        assignRule(row, update.rule);
        row.importId = input.importId;
        bump(row);
        revert.push(revertRecord(row.id, before, row, row));
        states.push(row);
      }
      for (const removal of input.deletes) {
        const row = current(stored, removal.id, removal.expectedVersion);
        revert.push(revertRecord(row.id, ruleAuditState(row), null, row));
        states.push(row);
        em.remove(row);
      }
      const rewrites = await applyRewrites(em, input.rewrites);
      revert.push(...rewrites.revert);
      states.push(...rewrites.states);
      for (const rewrite of input.rewrites) {
        const row = await em.findOne(UrlRedirectRule, { id: rewrite.ruleId });
        if (row !== null) row.importId = input.importId;
      }

      // A natural key a concurrent save took since the import read it is that save's.
      const hashes = input.creates.map((c) => c.rule.naturalKeyHash);
      for (const part of chunks(hashes)) {
        const holder = (await em.find(UrlRedirectRule, { naturalKeyHash: { $in: part } }))[0];
        if (holder !== undefined) throw refusalError({ code: 'URL_REDIRECT_SOURCE_TAKEN', details: { ruleId: holder.id } });
      }
      const now = new Date();
      for (const create of input.creates) {
        const row = em.create(UrlRedirectRule, {
          id: create.id,
          sourcePath: create.rule.sourcePath,
          sourcePathFolded: create.rule.sourcePathFolded,
          sourceDisplay: create.rule.sourceDisplay,
          matchType: create.rule.matchType,
          statusCode: create.rule.statusCode,
          targetKind: create.rule.targetKind,
          origin: 'import',
          naturalKeyHash: create.rule.naturalKeyHash,
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
        assignRule(row, create.rule);
        row.importId = input.importId;
        em.persist(row);
        revert.push(revertRecord(create.id, null, row));
        states.push(row);
      }
      await flushRules(em);

      record.preState = { records: revert };
      await em.flush();
      const result: ImportRulesResult = {
        importId: input.importId,
        created: input.creates.length,
        updated: input.updates.length + input.rewrites.length,
        deleted: input.deletes.length,
        unchanged: input.unchanged,
        salesChannelIds: channelsOf(states),
      };
      return {
        result,
        before: null,
        // The counts, not the rows: the import row holds the detail (research R-16).
        after: {
          importId: input.importId,
          fileName: record.fileName,
          created: result.created,
          updated: result.updated,
          deleted: result.deleted,
          unchanged: result.unchanged,
          flattened: input.rewrites.length,
        },
      };
    },
    event: (result) => changedEvent(result.salesChannelIds),
  };
}

export interface RevertImportInput {
  readonly importId: string;
  /** Runs first on the Command's transaction: `url_redirects:rules`, and nothing else. */
  readonly guard?: RuleWriteGuard;
  /** What the case-variant re-check needs (T082a); without it, it is not run. */
  readonly recheck?: ImportRecheck;
}

/** The undo state an import kept, or `null` once it was purged. */
function revertRecordsOf(record: UrlRedirectImport): RevertRecord[] | null {
  const state = record.preState as { records?: unknown } | null;
  return state !== null && typeof state === 'object' && Array.isArray(state.records) ? (state.records as RevertRecord[]) : null;
}

/** The old address of each rule left as it is: the stored rule's, or the one it had before the import once it is gone. */
async function sourcesOf(em: EntityManager, records: readonly RevertRecord[], ids: readonly string[]): Promise<Map<string, string>> {
  const wanted = new Set(ids);
  const out = new Map<string, string>();
  for (const rec of records) {
    const before = rec.before['row'] as Record<string, unknown> | null;
    if (before !== null && wanted.has(rec.recordId)) out.set(rec.recordId, String(before['sourceDisplay'] ?? ''));
  }
  for (const [id, row] of await rulesById(em, ids)) out.set(id, row.sourceDisplay);
  return out;
}

/**
 * Undoes a whole import: its created rules are deleted first, so the natural keys they hold are
 * free again, then its updated, deleted and flattened rules are restored. A rule changed since is
 * returned as a conflict and left as it is, and so is a rule whose restore would put a folded
 * variant beside a rule committed since, on a channel that ignores case (T082a). An import is
 * reverted once.
 */
export function makeRevertImportCommand(input: RevertImportInput): Command<UrlRedirectImportRevertResult> {
  return {
    action: 'url_redirect.import.revert',
    objectType: 'url_redirect_import',
    objectId: input.importId,
    run: async ({ em }) => {
      await input.guard?.(em);
      const record = await em.findOne(UrlRedirectImport, { id: input.importId });
      if (record === null) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This import does not exist.', { importId: input.importId });
      const records = revertRecordsOf(record);
      if (record.revertedAt != null || records === null) {
        throw refusalError({ code: 'URL_REDIRECT_IMPORT_NOT_REVERTIBLE', details: { importId: input.importId } });
      }
      const created = records.filter((rec) => rec.before['row'] == null);
      const restored = records.filter((rec) => rec.before['row'] != null);
      const first = await applyUndo(em, created, ruleRevertHandlers);
      await em.flush();
      const holders = input.recheck === undefined ? new Map<string, string>() : await revertVariantHolders(em, restored, input.recheck);
      const second = await applyUndo(em, restored, revertHandlersWith(holders));
      await flushRules(em);
      record.revertedAt = new Date();
      await em.flush();
      const refused = [...first.conflicts, ...second.conflicts];
      const names = await sourcesOf(em, records, refused.map((conflict) => conflict.recordId));
      const result: UrlRedirectImportRevertResult = {
        reverted: first.reverted.length + second.reverted.length,
        conflicts: refused.map((conflict) => ({
          ruleId: conflict.recordId,
          sourceDisplay: names.get(conflict.recordId) ?? '',
          reason: conflict.reason,
        })),
      };
      return {
        result,
        before: { importId: input.importId, revertedAt: null },
        after: {
          importId: input.importId,
          reverted: result.reverted,
          conflicts: result.conflicts.map(({ ruleId, reason }) => ({ ruleId, reason })),
        },
      };
    },
    // The created rules' channels are not kept: every channel recompiles.
    event: (result) => (result.reverted === 0 ? undefined : changedEvent(null)),
  };
}
