import { createHash, randomUUID } from 'node:crypto';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  URL_REDIRECTS_RULES_CHANGED_EVENT,
  type UrlRedirectRulesChangedEvent,
} from '@endora-commerce/contracts';
import type { Command, CommandEvent, RevertHandlers, RevertRecord } from '@endora-commerce/platform/commands';
import { OPERATION_RETENTION_DAYS, UrlRedirectOperation } from '../entities/url-redirect-operation.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { refusalError } from '../services/issues.js';
import type { NormalizedRule } from '../services/rule-validator.js';
import type { FlattenedTarget } from '../services/graph-check.js';
import { resolveNotFoundEntry } from './not-found.commands.js';

/**
 * The rule Commands (`specs/213-url-redirects/` research R-15; Constitution XIII):
 * `url_redirect.create`, `url_redirect.update`, `url_redirect.delete` and
 * `url_redirect.bulk_update`. One audit entry each, with the **full** rule before and after — the
 * records are platform-global, so their values may be recorded
 * (`specs/conventions/audit-state.md`). Each committed Command announces
 * `url_redirects.rules.changed.v1` with the channels it touched (`null` once an all-channels rule
 * is among them); the bus dispatches it after commit and drops it on rollback.
 *
 * **None of them is `reversible`** (ruling Q3, research R-15). That flag marks the commands wired
 * into feature 054's stored-revert undo: single-rule create/update/delete are not
 * operator-undoable. A bulk delete keeps its undo state in its own `url_redirect_operations` row,
 * written in the same Command (owner ruling OD-1, research R-22), which
 * `url_redirect.operation.undo` restores. The results carry the per-record {@link RevertRecord}s,
 * and {@link ruleRevertHandlers} restore them through the platform's `applyUndo` — create undone
 * deletes the rule, update and delete undone restore its values; a rule whose `version` moved
 * since is refused as a conflict, never overwritten — for that undo and for an import's
 * (`url_redirect_imports.pre_state`).
 *
 * Validation, the graph check and the shadowing confirmation are the service's, before the
 * Command; the Command re-checks only what a concurrent writer can change under it — the natural
 * key and the version.
 */

/**
 * A rule's audit projection: every column but the telemetry counters. The ORM hydrates a `null`
 * column as `undefined` (`forceUndefined`), so every nullable column is read back to `null`.
 */
export function ruleAuditState(row: UrlRedirectRule): Record<string, unknown> {
  return {
    id: row.id,
    salesChannelId: row.salesChannelId ?? null,
    languageCode: row.languageCode ?? null,
    matchType: row.matchType,
    sourcePath: row.sourcePath,
    sourcePathFolded: row.sourcePathFolded,
    sourceQuery: row.sourceQuery ?? null,
    sourceQueryKey: row.sourceQueryKey,
    sourceDisplay: row.sourceDisplay,
    queryHandling: row.queryHandling,
    applies: row.applies,
    statusCode: row.statusCode,
    targetKind: row.targetKind,
    targetPath: row.targetPath ?? null,
    targetUrl: row.targetUrl ?? null,
    targetEntityType: row.targetEntityType ?? null,
    targetEntityId: row.targetEntityId ?? null,
    keepRemainder: row.keepRemainder,
    enabled: row.enabled,
    origin: row.origin,
    importId: row.importId ?? null,
    note: row.note ?? null,
    naturalKeyHash: row.naturalKeyHash,
    version: row.version,
  };
}

/** The columns a rule's values are restored from (everything the audit state holds but its identity and version). */
const RESTORABLE = [
  'salesChannelId',
  'languageCode',
  'matchType',
  'sourcePath',
  'sourcePathFolded',
  'sourceQuery',
  'sourceQueryKey',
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
  'origin',
  'importId',
  'note',
  'naturalKeyHash',
] as const;

/**
 * A digest of what a rule says: every restorable column but the import it came from and the derived
 * natural-key hash, which can move while the rule stays the same.
 */
function ruleContent(state: Record<string, unknown>): string {
  const values = RESTORABLE.filter((key) => key !== 'importId' && key !== 'naturalKeyHash').map((key) => state[key] ?? null);
  return createHash('sha256').update(JSON.stringify(values)).digest('base64url');
}

/** The result every rule Command answers with. */
export interface RuleWriteResult {
  /** The written rule (create, update); `null` for delete. */
  readonly rule: UrlRedirectRule | null;
  /** Per-record undo state, for {@link ruleRevertHandlers}. */
  readonly revert: RevertRecord[];
  /** `null` ⇒ an all-channels rule was touched. */
  readonly salesChannelIds: string[] | null;
}

export interface BulkRuleWriteResult extends RuleWriteResult {
  readonly affected: number;
  /** The `url_redirect_operations` row a delete recorded for its undo; `null` for enable, disable and a delete of nothing. */
  readonly operationId: string | null;
}

/** A flattening rewrite of an upstream rule (research R-12 step 4), applied in the same Command. */
export interface RuleRewrite {
  readonly ruleId: string;
  /** The upstream rule's version when the graph check read it: a rule moved since is refused (review item 6). */
  readonly expectedVersion: number;
  readonly target: FlattenedTarget;
  readonly statusCode: 301 | 302 | 307 | 308 | 410;
}

/**
 * Runs first on the Command's own transaction (review nit: concurrent saves): the service takes
 * the rules' advisory lock there and re-runs the graph check against what is committed, so two
 * saves that each pass alone cannot together close a loop.
 */
export type RuleWriteGuard = (em: EntityManager) => Promise<void>;

const NATURAL_KEY_CONSTRAINT = 'url_redirect_rules_natural_key_hash_unique';

/** Flushes, answering a concurrent duplicate natural key as the module's own refusal. */
export async function flushRules(em: EntityManager): Promise<void> {
  try {
    await em.flush();
  } catch (err) {
    if (err instanceof UniqueConstraintViolationException && String(err.message).includes(NATURAL_KEY_CONSTRAINT)) {
      throw refusalError({ code: 'URL_REDIRECT_SOURCE_TAKEN', details: { ruleId: null } });
    }
    throw err;
  }
}

export function changedEvent(salesChannelIds: string[] | null): CommandEvent<UrlRedirectRulesChangedEvent> {
  return {
    eventName: URL_REDIRECTS_RULES_CHANGED_EVENT,
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), salesChannelIds },
  };
}

/** The channels a set of rule states touches: `null` when one of them is an all-channels rule. */
export function channelsOf(states: ReadonlyArray<{ salesChannelId: string | null } | null>): string[] | null {
  const ids = new Set<string>();
  for (const state of states) {
    if (state === null) continue;
    if (state.salesChannelId == null) return null;
    ids.add(state.salesChannelId);
  }
  return [...ids].sort();
}

export function assignRule(row: UrlRedirectRule, rule: NormalizedRule): void {
  row.salesChannelId = rule.salesChannelId;
  row.languageCode = rule.languageCode;
  row.matchType = rule.matchType;
  row.sourcePath = rule.sourcePath;
  row.sourcePathFolded = rule.sourcePathFolded;
  row.sourceQuery = rule.sourceQuery;
  row.sourceQueryKey = rule.sourceQueryKey;
  row.sourceDisplay = rule.sourceDisplay;
  row.queryHandling = rule.queryHandling;
  row.applies = rule.applies;
  row.statusCode = rule.statusCode;
  row.targetKind = rule.targetKind;
  row.targetPath = rule.targetPath;
  row.targetUrl = rule.targetUrl;
  row.targetEntityType = rule.targetEntityType;
  row.targetEntityId = rule.targetEntityId;
  row.keepRemainder = rule.keepRemainder;
  row.enabled = rule.enabled;
  row.note = rule.note;
  row.naturalKeyHash = rule.naturalKeyHash;
}

async function assertKeyFree(em: EntityManager, hash: string, ownId: string): Promise<void> {
  const holder = await em.findOne(UrlRedirectRule, { naturalKeyHash: hash });
  if (holder !== null && holder.id !== ownId) {
    throw refusalError({ code: 'URL_REDIRECT_SOURCE_TAKEN', details: { ruleId: holder.id } });
  }
}

async function findRule(em: EntityManager, id: string): Promise<UrlRedirectRule> {
  const row = await em.findOne(UrlRedirectRule, { id });
  if (row === null) throw refusalError({ code: 'URL_REDIRECT_RULE_NOT_FOUND', details: { ruleId: id } });
  return row;
}

export function bump(row: UrlRedirectRule): void {
  row.version += 1;
  row.updatedAt = new Date();
}

/** What a re-created rule must not lose beside its audit state (research R-22 §4). */
export interface RuleTelemetry {
  readonly createdAt: string;
  readonly hitCount: string;
  readonly lastHitAt: string | null;
}

/**
 * The undo state of one rule. Besides the audit state, `before.telemetry` keeps what a
 * re-created rule must not lose (review nit; research R-22 §4): its creation time — which decides
 * precedence between equal rules — and its hit count and last hit. It lives in the undo state only,
 * never in an audit entry.
 */
export function revertRecord(id: string, before: Record<string, unknown> | null, after: UrlRedirectRule | null, row?: UrlRedirectRule): RevertRecord {
  const kept =
    before === null || row === undefined
      ? {}
      : {
          telemetry: {
            createdAt: row.createdAt.toISOString(),
            hitCount: String(row.hitCount ?? '0'),
            lastHitAt: row.lastHitAt == null ? null : row.lastHitAt.toISOString(),
          },
        };
  return {
    recordId: id,
    before: { version: before === null ? null : before['version'], row: before, ...kept },
    after: after === null ? { version: null } : { version: after.version, content: ruleContent(ruleAuditState(after)) },
  };
}

/** Applies flattening rewrites to upstream rules; answers their before/after audit states and undo records. */
export async function applyRewrites(
  em: EntityManager,
  rewrites: readonly RuleRewrite[],
): Promise<{ audit: Array<Record<string, unknown>>; revert: RevertRecord[]; states: Array<{ salesChannelId: string | null }> }> {
  const audit: Array<Record<string, unknown>> = [];
  const revert: RevertRecord[] = [];
  const states: Array<{ salesChannelId: string | null }> = [];
  for (const rewrite of rewrites) {
    const row = await findRule(em, rewrite.ruleId);
    if (row.version !== rewrite.expectedVersion) {
      throw refusalError({ code: 'URL_REDIRECT_VERSION_CONFLICT', details: { ruleId: row.id, version: row.version } });
    }
    const before = ruleAuditState(row);
    row.statusCode = rewrite.statusCode;
    row.targetKind = rewrite.target.kind;
    row.targetPath = rewrite.target.kind === 'path' ? rewrite.target.path : null;
    row.targetUrl = rewrite.target.kind === 'url' ? rewrite.target.url : null;
    row.targetEntityType = rewrite.target.kind === 'entity' ? rewrite.target.entityType : null;
    row.targetEntityId = rewrite.target.kind === 'entity' ? rewrite.target.entityId : null;
    row.keepRemainder = rewrite.target.kind === 'path' && rewrite.target.keepRemainder === true;
    bump(row);
    audit.push({ ruleId: row.id, before, after: ruleAuditState(row) });
    revert.push(revertRecord(row.id, before, row, row));
    states.push({ salesChannelId: row.salesChannelId });
  }
  return { audit, revert, states };
}

export interface CreateRuleInput {
  readonly id?: string;
  readonly rule: NormalizedRule;
  readonly origin: 'manual' | 'not_found_log';
  /** The not-found entry the rule is created from: resolved in this Command's transaction (research R-10). */
  readonly notFoundEntryId?: string;
  readonly rewrites?: readonly RuleRewrite[];
  readonly guard?: RuleWriteGuard;
}

export function makeCreateRuleCommand(input: CreateRuleInput): Command<RuleWriteResult> {
  const id = input.id ?? randomUUID();
  return {
    action: 'url_redirect.create',
    objectType: 'url_redirect',
    objectId: id,
    run: async ({ em }) => {
      await input.guard?.(em);
      await assertKeyFree(em, input.rule.naturalKeyHash, id);
      const now = new Date();
      const row = em.create(UrlRedirectRule, {
        id,
        sourcePath: input.rule.sourcePath,
        sourcePathFolded: input.rule.sourcePathFolded,
        sourceDisplay: input.rule.sourceDisplay,
        matchType: input.rule.matchType,
        statusCode: input.rule.statusCode,
        targetKind: input.rule.targetKind,
        origin: input.origin,
        naturalKeyHash: input.rule.naturalKeyHash,
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
      assignRule(row, input.rule);
      em.persist(row);
      if (input.notFoundEntryId !== undefined) await resolveNotFoundEntry(em, input.notFoundEntryId, input.rule.salesChannelId, id);
      const rewrites = await applyRewrites(em, input.rewrites ?? []);
      await flushRules(em);
      const rowState = ruleAuditState(row);
      const after = input.notFoundEntryId === undefined ? rowState : { ...rowState, notFoundEntryId: input.notFoundEntryId };
      return {
        result: {
          rule: row,
          revert: [revertRecord(id, null, row), ...rewrites.revert],
          salesChannelIds: channelsOf([row, ...rewrites.states]),
        },
        before: null,
        after: rewrites.audit.length === 0 ? after : { ...after, flattened: rewrites.audit },
      };
    },
    event: (result) => changedEvent(result.salesChannelIds),
  };
}

export interface UpdateRuleInput {
  readonly id: string;
  readonly rule: NormalizedRule;
  readonly expectedVersion: number;
  readonly rewrites?: readonly RuleRewrite[];
  readonly guard?: RuleWriteGuard;
}

export function makeUpdateRuleCommand(input: UpdateRuleInput): Command<RuleWriteResult> {
  return {
    action: 'url_redirect.update',
    objectType: 'url_redirect',
    objectId: input.id,
    run: async ({ em }) => {
      await input.guard?.(em);
      const row = await findRule(em, input.id);
      if (row.version !== input.expectedVersion) {
        throw refusalError({ code: 'URL_REDIRECT_VERSION_CONFLICT', details: { ruleId: row.id, version: row.version } });
      }
      await assertKeyFree(em, input.rule.naturalKeyHash, row.id);
      const before = ruleAuditState(row);
      const beforeChannel = { salesChannelId: row.salesChannelId };
      assignRule(row, input.rule);
      bump(row);
      const rewrites = await applyRewrites(em, input.rewrites ?? []);
      await flushRules(em);
      const after = ruleAuditState(row);
      return {
        result: {
          rule: row,
          revert: [revertRecord(row.id, before, row, row), ...rewrites.revert],
          salesChannelIds: channelsOf([beforeChannel, row, ...rewrites.states]),
        },
        before,
        after: rewrites.audit.length === 0 ? after : { ...after, flattened: rewrites.audit },
      };
    },
    event: (result) => changedEvent(result.salesChannelIds),
  };
}

export interface DeleteRuleInput {
  readonly id: string;
  /** Re-checks, under the lock, that the delete exposes no loop (review N1). */
  readonly guard?: RuleWriteGuard;
}

export function makeDeleteRuleCommand(input: DeleteRuleInput): Command<RuleWriteResult> {
  return {
    action: 'url_redirect.delete',
    objectType: 'url_redirect',
    objectId: input.id,
    run: async ({ em }) => {
      await input.guard?.(em);
      const row = await findRule(em, input.id);
      const before = ruleAuditState(row);
      em.remove(row);
      await em.flush();
      return {
        result: { rule: null, revert: [revertRecord(row.id, before, null, row)], salesChannelIds: channelsOf([row]) },
        before,
        after: null,
      };
    },
    event: (result) => changedEvent(result.salesChannelIds),
  };
}

export interface BulkUpdateRulesInput {
  readonly ids: readonly string[];
  readonly action: 'enable' | 'disable' | 'delete';
  /**
   * Re-checks under the lock: the rules being enabled for loops and chains (review item 1), the
   * rules being disabled or deleted for a loop they expose (review N1).
   */
  readonly guard?: RuleWriteGuard;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * Enables, disables or deletes up to 1 000 rules by id in one Command and one audit entry, with
 * every touched rule's full state. Ids that name no rule, and rules already in the asked state,
 * are skipped; a bulk that changes nothing records and announces nothing.
 *
 * A delete also writes one `url_redirect_operations` row (owner ruling OD-1, research R-22 §1)
 * holding every deleted rule's {@link RevertRecord} with its telemetry, for 180 days; the audit
 * entry is recorded under that row's id, so the deletion and its undo are found under one id.
 */
export function makeBulkUpdateRulesCommand(input: BulkUpdateRulesInput): Command<BulkRuleWriteResult> {
  const operationId = input.action === 'delete' ? randomUUID() : null;
  return {
    action: 'url_redirect.bulk_update',
    objectType: 'url_redirect',
    objectId: operationId ?? randomUUID(),
    run: async ({ em, actor }) => {
      await input.guard?.(em);
      const rows = await em.find(UrlRedirectRule, { id: { $in: [...input.ids] } });
      const touched = input.action === 'delete' ? rows : rows.filter((row) => row.enabled !== (input.action === 'enable'));
      if (touched.length === 0) {
        return { result: { rule: null, revert: [], salesChannelIds: [], affected: 0, operationId: null }, skipAudit: true };
      }
      const before = touched.map(ruleAuditState);
      const revert: RevertRecord[] = [];
      for (const [i, row] of touched.entries()) {
        if (input.action === 'delete') {
          em.remove(row);
          revert.push(revertRecord(row.id, before[i] ?? null, null, row));
        } else {
          row.enabled = input.action === 'enable';
          bump(row);
          revert.push(revertRecord(row.id, before[i] ?? null, row, row));
        }
      }
      if (operationId !== null) {
        const createdAt = new Date();
        em.persist(
          em.create(UrlRedirectOperation, {
            id: operationId,
            kind: 'bulk_delete',
            ruleCount: touched.length,
            revertState: revert,
            requestedByAdminUserId: actor.actorAdminUserId,
            expiresAt: new Date(createdAt.getTime() + OPERATION_RETENTION_DAYS * DAY_MS),
            createdAt,
          }),
        );
      }
      await em.flush();
      return {
        result: { rule: null, revert, salesChannelIds: channelsOf(touched), affected: touched.length, operationId },
        before: { action: input.action, rules: before },
        after: { action: input.action, rules: input.action === 'delete' ? [] : touched.map(ruleAuditState) },
      };
    },
    event: (result) => (result.affected === 0 ? undefined : changedEvent(result.salesChannelIds)),
  };
}

function restorableEqual(current: Record<string, unknown>, before: Record<string, unknown>): boolean {
  return RESTORABLE.every((key) => JSON.stringify(current[key] ?? null) === JSON.stringify(before[key] ?? null));
}

/** What every rule revert shares but its read: the version comparison and the restore. */
const RULE_REVERT_HANDLERS: Required<Pick<RevertHandlers, 'equals' | 'matchesBefore' | 'restore'>> = {
  equals(current, expected) {
    if (current['naturalKeyHeldBy'] !== undefined) return false;
    const version = current['version'] ?? null;
    if (version === (expected['version'] ?? null)) return true;
    // Another undo writes the values back under a new version: such a rule is what the operation left.
    // A record kept before `content` was, has the version alone.
    return version !== null && expected['content'] !== undefined && ruleContent(current) === expected['content'];
  },
  matchesBefore(current, rec) {
    const before = rec.before['row'] as Record<string, unknown> | null;
    if (before === null) return current['version'] === null;
    return current['version'] !== null && restorableEqual(current, before);
  },
  async restore(em, rec) {
    // command-coverage-ignore: called only by `applyUndo` on the transactional em of the undo
    // Command that drives it; that Command writes the audit entry for the restore.
    const before = rec.before['row'] as Record<string, unknown> | null;
    const row = await em.findOne(UrlRedirectRule, { id: rec.recordId });
    if (before === null) {
      if (row !== null) em.remove(row);
      return;
    }
    const target = row ?? em.create(UrlRedirectRule, {
      id: rec.recordId,
      sourcePath: before['sourcePath'] as string,
      sourcePathFolded: before['sourcePathFolded'] as string,
      sourceDisplay: before['sourceDisplay'] as string,
      matchType: before['matchType'] as UrlRedirectRule['matchType'],
      statusCode: before['statusCode'] as UrlRedirectRule['statusCode'],
      targetKind: before['targetKind'] as UrlRedirectRule['targetKind'],
      origin: before['origin'] as UrlRedirectRule['origin'],
      naturalKeyHash: before['naturalKeyHash'] as string,
    });
    for (const key of RESTORABLE) (target as unknown as Record<string, unknown>)[key] = before[key] ?? null;
    if (row === null) {
      const kept = rec.before['telemetry'] as RuleTelemetry | undefined;
      const now = new Date();
      target.createdAt = kept === undefined ? now : new Date(kept.createdAt);
      target.updatedAt = now;
      target.hitCount = kept?.hitCount ?? '0';
      target.lastHitAt = kept?.lastHitAt == null ? null : new Date(kept.lastHitAt);
      target.version = (before['version'] as number) + 1;
      em.persist(target);
    } else {
      bump(target);
    }
  },
};

/**
 * The undo of the rule Commands, for the platform's `applyUndo`: a record compares the rule's
 * current `version` with the one the operation wrote, and its content when the version moved, and
 * restores only when either is unchanged since. Create undone removes the rule; update undone writes its values back with a new version;
 * delete undone re-creates it.
 *
 * `variantHolders` names, by record, a rule committed since that the restore would put a folded
 * variant beside — the same old address in other capital letters, enabled, on a channel that
 * ignores case (owner ruling OD-2). Such a record is a conflict, never a write (T082a); the
 * caller reads them under `url_redirects:rules`.
 */
export function revertHandlersWith(variantHolders: ReadonlyMap<string, string> = new Map()): RevertHandlers {
  return {
    async readCurrent(em, rec) {
      const variant = variantHolders.get(rec.recordId);
      const row = await em.findOne(UrlRedirectRule, { id: rec.recordId });
      if (row !== null) return variant === undefined ? ruleAuditState(row) : { ...ruleAuditState(row), naturalKeyHeldBy: variant };
      if (variant !== undefined) return { version: null, naturalKeyHeldBy: variant };
      // Re-creating a rule whose natural key another rule has taken since would answer two rules
      // for one address: that record is a conflict, never a write (review nit).
      const before = rec.before['row'] as Record<string, unknown> | null;
      const hash = before === null ? null : (before['naturalKeyHash'] as string);
      const holder = hash === null ? null : await em.findOne(UrlRedirectRule, { naturalKeyHash: hash });
      return holder === null ? { version: null } : { version: null, naturalKeyHeldBy: holder.id };
    },
    ...RULE_REVERT_HANDLERS,
  };
}

/** {@link revertHandlersWith} with no variant holders. */
export const ruleRevertHandlers: RevertHandlers = revertHandlersWith();
