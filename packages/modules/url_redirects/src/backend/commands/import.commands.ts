import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type UrlRedirectImportRevertResult } from '@endora-commerce/contracts';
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
 * Commands: a rule whose `version` moved since the import is a conflict, left as it is. The hit
 * counters are written by a raw update that leaves `version` alone (data-model §1), so a rule
 * whose only change since is its hit count is restored like any other.
 *
 * Validation, the graph check and the flattening are the import service's, before the Command;
 * the Command re-checks only what a concurrent writer can change under it — the natural keys and
 * the versions — after the guard has taken the rules' locks.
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
  /** Runs first on the Command's transaction: the locks, and the re-check under them. */
  readonly guard?: RuleWriteGuard;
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

export function makeImportRulesCommand(input: ImportRulesInput): Command<ImportRulesResult> {
  return {
    action: 'url_redirect.import',
    objectType: 'url_redirect_import',
    objectId: input.importId,
    run: async ({ em }) => {
      await input.guard?.(em);
      // The import row first: every rule it writes references it.
      const record = em.create(UrlRedirectImport, {
        id: input.importId,
        fileName: input.fileName.slice(0, 255),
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
  /** Runs first on the Command's transaction: the rules' lock. */
  readonly guard?: RuleWriteGuard;
}

/** The undo state an import kept, or `null` once it was purged. */
function revertRecordsOf(record: UrlRedirectImport): RevertRecord[] | null {
  const state = record.preState as { records?: unknown } | null;
  return state !== null && typeof state === 'object' && Array.isArray(state.records) ? (state.records as RevertRecord[]) : null;
}

/**
 * Undoes a whole import: its created rules are deleted first, so the natural keys they hold are
 * free again, then its updated, deleted and flattened rules are restored. A rule changed since is
 * returned as a conflict and left as it is. An import is reverted once.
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
      const second = await applyUndo(em, restored, ruleRevertHandlers);
      await flushRules(em);
      record.revertedAt = new Date();
      await em.flush();
      const result: UrlRedirectImportRevertResult = {
        reverted: first.reverted.length + second.reverted.length,
        conflicts: [...first.conflicts, ...second.conflicts].map((conflict) => ({ ruleId: conflict.recordId, reason: conflict.reason })),
      };
      return {
        result,
        before: { importId: input.importId, revertedAt: null },
        after: { importId: input.importId, reverted: result.reverted, conflicts: result.conflicts },
      };
    },
    // The created rules' channels are not kept: every channel recompiles.
    event: (result) => (result.reverted === 0 ? undefined : changedEvent(null)),
  };
}
