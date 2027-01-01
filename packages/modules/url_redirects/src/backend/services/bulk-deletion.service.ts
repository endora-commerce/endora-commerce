import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  UrlRedirectOperation as UrlRedirectOperationResponse,
  UrlRedirectOperationListQuery,
  UrlRedirectOperationListResponse,
  UrlRedirectOperationUndoResponse,
  UrlRedirectUndoConflict,
} from '@endora-commerce/contracts';
import type { CommandBus, RevertRecord } from '@endora-commerce/platform/commands';
import { UrlRedirectImport } from '../entities/url-redirect-import.entity.js';
import { UrlRedirectOperation } from '../entities/url-redirect-operation.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { beforeRow, makeUndoOperationCommand, type UndoPlan } from '../commands/operation-undo.commands.js';
import type { RuleTelemetry } from '../commands/rule.commands.js';
import type { AdminNameReader } from './admin-names.js';
import type { GraphReport, GraphRule } from './graph-check.js';
import { lockNaturalKeys, lockRules, naturalKeyHash } from './natural-key.js';
import type { RuleValidator, RuleValidatorChannel, StoredRuleShape } from './rule-validator.js';
import { foldedKeyOf, type GraphRemoval } from './rule.service.js';

export interface BulkDeletionServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly validator: Pick<RuleValidator, 'caseVariantIssue' | 'revalidateStored' | 'limitAdmission'>;
  /** `RuleService.checkGraph`: the R-12 graph check, on the given transaction. */
  readonly graph: (drafts: readonly GraphRule[], em: EntityManager, removal: GraphRemoval | undefined, locked: boolean) => Promise<GraphReport>;
  readonly channels: () => Promise<readonly RuleValidatorChannel[]>;
  /** Administrator names by id, read once per page after the rows (213 T160). */
  readonly adminNames: AdminNameReader;
}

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

/** The row as stored: the administrator by id only. The name is attached after the read ({@link BulkDeletionService.list}). */
function toResponse(row: UrlRedirectOperation): Omit<UrlRedirectOperationResponse, 'requestedByName'> {
  return {
    id: row.id,
    kind: row.kind,
    ruleCount: row.ruleCount,
    requestedByAdminUserId: row.requestedByAdminUserId ?? null,
    undoStatus: row.undoStatus,
    undoneAt: row.undoneAt === null || row.undoneAt === undefined ? null : row.undoneAt.toISOString(),
    lastConflicts: row.lastConflicts ?? null,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/** A deleted rule as the graph check reads it, under its own id and creation time. */
function graphRuleOf(row: Record<string, unknown>, id: string, createdAt: Date): GraphRule {
  const value = <T>(key: string): T => (row[key] ?? null) as T;
  return {
    id,
    salesChannelId: value('salesChannelId'),
    languageCode: value('languageCode'),
    matchType: value('matchType'),
    sourcePath: value('sourcePath'),
    sourcePathFolded: value('sourcePathFolded'),
    sourceDisplay: value('sourceDisplay'),
    sourceQuery: value('sourceQuery'),
    queryHandling: value('queryHandling'),
    keepRemainder: row['keepRemainder'] === true,
    statusCode: value('statusCode'),
    targetKind: value('targetKind'),
    targetPath: value('targetPath'),
    targetUrl: value('targetUrl'),
    targetEntityType: value('targetEntityType'),
    targetEntityId: value('targetEntityId'),
    enabled: row['enabled'] === true,
    createdAt,
  };
}

/**
 * The bulk deletions an operator can undo (owner ruling OD-1; `specs/213-url-redirects/` FR-044,
 * research R-22, `contracts/admin-api.md` §2a): the list the Bulk deletions screen reads, and the
 * undo. The undo is one `url_redirect.operation.undo` Command; this service is its planner — the
 * checks of research R-22 §3 steps 1 – 6, run on the Command's transaction.
 */
export class BulkDeletionService {
  constructor(private readonly deps: BulkDeletionServiceDeps) {}

  /** Newest first, then by id; a row past its expiry is gone even before the daily job deletes it. The revert state is never read. */
  async list(query: UrlRedirectOperationListQuery): Promise<UrlRedirectOperationListResponse> {
    const offset = decodeCursor(query.cursor);
    const rows = await this.deps.emFactory().find(
      UrlRedirectOperation,
      { expiresAt: { $gt: new Date() } },
      { orderBy: { createdAt: 'desc', id: 'asc' }, limit: query.limit + 1, offset, exclude: ['revertState'] as never },
    );
    const page = rows.slice(0, query.limit).map(toResponse);
    // One name read for the page, outside any transaction (213 T160).
    const names = await this.deps.adminNames(page.flatMap((row) => (row.requestedByAdminUserId === null ? [] : [row.requestedByAdminUserId])));
    const data = page.map((row) => ({
      ...row,
      requestedByName: row.requestedByAdminUserId === null ? null : (names.get(row.requestedByAdminUserId) ?? null),
    }));
    return { data, nextCursor: rows.length > query.limit ? encodeCursor(offset + query.limit) : null };
  }

  /** Restores what can be restored now; refuses an unknown or expired operation (404) and one already reverted (409). */
  async undo(operationId: string): Promise<UrlRedirectOperationUndoResponse> {
    const result = await this.deps.commandBus.run(
      makeUndoOperationCommand({ operationId, planner: (em, candidates) => this.plan(em, candidates) }),
    );
    return { operationId: result.operationId, undoStatus: result.undoStatus, restored: result.restored, conflicts: result.conflicts };
  }

  /**
   * Research R-22 §3 steps 1 – 6 over `candidates`, already in their order: the folded natural keys'
   * locks, then `url_redirects:rules`; per candidate the natural key (recomputed, never the stored
   * hash) against the rules in force and the candidates accepted before it, case variants on a
   * channel that ignores case, and a save's other refusals; the graph check once; the limits in
   * order. Nothing here writes.
   */
  private async plan(em: EntityManager, candidates: readonly RevertRecord[]): Promise<UndoPlan> {
    const conflicts: UrlRedirectUndoConflict[] = [];
    if (candidates.length === 0) return { accepted: [], conflicts };
    const rowOf = (rec: RevertRecord) => beforeRow(rec);
    const displayOf = (rec: RevertRecord) => String(rowOf(rec)['sourceDisplay'] ?? '');

    // Step 1: the folded natural keys in ascending order, then the rules' own lock.
    await lockNaturalKeys(em, candidates.map((rec) => foldedKeyOf(rowOf(rec) as unknown as Parameters<typeof foldedKeyOf>[0])));
    await lockRules(em);

    const channels = await this.deps.channels();
    const importIds = [...new Set(candidates.map((rec) => rowOf(rec)['importId']).filter((id): id is string => typeof id === 'string'))];
    const liveImports =
      importIds.length === 0 ? new Set<string>() : new Set((await em.find(UrlRedirectImport, { id: { $in: importIds } })).map((row) => row.id));

    interface Accepted {
      readonly rec: RevertRecord;
      readonly row: Record<string, unknown>;
      readonly hash: string;
      readonly stored: boolean;
    }
    const accepted: Accepted[] = [];
    for (const rec of candidates) {
      const row = rowOf(rec);
      const key = foldedKeyOf(row as unknown as Parameters<typeof foldedKeyOf>[0]);
      // Step 3: the natural key, recomputed from the stored columns (S4).
      const hash = naturalKeyHash(key);
      const holder = await em.findOne(UrlRedirectRule, { naturalKeyHash: hash, id: { $ne: rec.recordId } });
      const twin = holder === null ? accepted.find((other) => other.hash === hash) : undefined;
      const takenBy = holder?.id ?? twin?.rec.recordId;
      if (takenBy !== undefined) {
        conflicts.push({ ruleId: rec.recordId, sourceDisplay: displayOf(rec), reason: 'source_taken', details: { ruleId: takenBy } });
        continue;
      }
      if (row['enabled'] === true) {
        const alongside = accepted
          .filter((other) => other.row['enabled'] === true)
          .map((other) => ({ id: other.rec.recordId, ...foldedKeyOf(other.row as unknown as Parameters<typeof foldedKeyOf>[0]) }));
        const variant = await this.deps.validator.caseVariantIssue(key, rec.recordId, channels, alongside, em);
        if (variant !== null) {
          const variantId = String((variant.details as { ruleId?: unknown } | undefined)?.ruleId ?? '');
          conflicts.push({ ruleId: rec.recordId, sourceDisplay: displayOf(rec), reason: 'source_taken', details: { ruleId: variantId } });
          continue;
        }
      }
      // Step 4: a save's other refusals today, but the limit.
      const [refusal] = await this.deps.validator.revalidateStored(row as unknown as StoredRuleShape, channels);
      if (refusal !== undefined) {
        conflicts.push({ ruleId: rec.recordId, sourceDisplay: displayOf(rec), reason: 'no_longer_valid', details: { code: refusal.code } });
        continue;
      }
      const stored = (await em.findOne(UrlRedirectRule, { id: rec.recordId })) !== null;
      accepted.push({ rec, row, hash, stored });
    }

    // Step 5: the graph check once, over the rules in force and every candidate still accepted.
    const createdAtOf = (rec: RevertRecord) => {
      const telemetry = rec.before['telemetry'] as RuleTelemetry | undefined;
      return telemetry === undefined ? new Date() : new Date(telemetry.createdAt);
    };
    const drafts = accepted.filter((a) => a.row['enabled'] === true).map((a) => graphRuleOf(a.row, a.rec.recordId, createdAtOf(a.rec)));
    const inGraph = new Map<string, UrlRedirectUndoConflict>();
    if (drafts.length > 0) {
      const report = await this.deps.graph(drafts, em, undefined, true);
      const candidateIds = new Set(drafts.map((d) => d.id));
      const displayById = new Map(accepted.map((a) => [a.rec.recordId, displayOf(a.rec)]));
      for (const loop of report.loops) {
        for (const id of loop) {
          if (candidateIds.has(id) && !inGraph.has(id)) {
            inGraph.set(id, { ruleId: id, sourceDisplay: displayById.get(id) ?? '', reason: 'loop', details: { ruleIds: [...loop] } });
          }
        }
      }
      for (const chain of report.chains) {
        const ids = [chain.ruleId, ...chain.via];
        for (const id of ids) {
          if (candidateIds.has(id) && !inGraph.has(id)) {
            inGraph.set(id, { ruleId: id, sourceDisplay: displayById.get(id) ?? '', reason: 'chain', details: { chain: ids } });
          }
        }
      }
    }
    conflicts.push(...inGraph.values());
    const admitted = accepted.filter((a) => !inGraph.has(a.rec.recordId));

    // Step 6: the limits, per channel, in the candidates' order (S5).
    const overLimit = await this.deps.validator.limitAdmission(
      admitted.map((a) => ({
        id: a.rec.recordId,
        salesChannelId: (a.row['salesChannelId'] ?? null) as string | null,
        matchType: a.row['matchType'] as 'exact' | 'prefix' | 'pattern',
        stored: a.stored,
      })),
      em,
      channels,
    );
    const restorable: RevertRecord[] = [];
    for (const a of admitted) {
      const refusal = overLimit.get(a.rec.recordId);
      if (refusal !== undefined) {
        conflicts.push({ ruleId: a.rec.recordId, sourceDisplay: displayOf(a.rec), reason: 'no_longer_valid', details: { code: refusal.code } });
        continue;
      }
      // Step 7's input: the recomputed hash, and the import only while it still exists (R-22 §4).
      const importId = a.row['importId'];
      const row = { ...a.row, naturalKeyHash: a.hash, importId: typeof importId === 'string' && liveImports.has(importId) ? importId : null };
      restorable.push({ ...a.rec, before: { ...a.rec.before, row } });
    }
    return { accepted: restorable, conflicts };
  }
}
