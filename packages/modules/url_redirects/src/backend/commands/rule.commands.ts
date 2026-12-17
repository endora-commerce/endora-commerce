import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  URL_REDIRECTS_RULES_CHANGED_EVENT,
  type UrlRedirectRulesChangedEvent,
} from '@endora-commerce/contracts';
import type { Command, CommandEvent, RevertHandlers, RevertRecord } from '@endora-commerce/platform/commands';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { refusalError } from '../services/issues.js';
import type { NormalizedRule } from '../services/rule-validator.js';
import type { FlattenedTarget } from '../services/graph-check.js';

/**
 * The rule Commands (`specs/213-url-redirects/` research R-15; Constitution XIII):
 * `url_redirect.create`, `url_redirect.update`, `url_redirect.delete` and
 * `url_redirect.bulk_update`. One audit entry each, with the **full** rule before and after — the
 * records are platform-global, so their values may be recorded
 * (`specs/conventions/audit-state.md`). Each committed Command announces
 * `url_redirects.rules.changed.v1` with the channels it touched (`null` once an all-channels rule
 * is among them); the bus dispatches it after commit and drops it on rollback.
 *
 * **Reversible**: every result carries the per-record {@link RevertRecord}s that
 * {@link ruleRevertHandlers} restore through the platform's `applyUndo` — create undone deletes the
 * rule, update and delete undone restore its values; a rule whose `version` moved since is refused
 * as a conflict, never overwritten.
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
}

/** A flattening rewrite of an upstream rule (research R-12 step 4), applied in the same Command. */
export interface RuleRewrite {
  readonly ruleId: string;
  readonly target: FlattenedTarget;
  readonly statusCode: 301 | 302 | 307 | 308 | 410;
}

function changedEvent(salesChannelIds: string[] | null): CommandEvent<UrlRedirectRulesChangedEvent> {
  return {
    eventName: URL_REDIRECTS_RULES_CHANGED_EVENT,
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), salesChannelIds },
  };
}

/** The channels a set of rule states touches: `null` when one of them is an all-channels rule. */
function channelsOf(states: ReadonlyArray<{ salesChannelId: string | null } | null>): string[] | null {
  const ids = new Set<string>();
  for (const state of states) {
    if (state === null) continue;
    if (state.salesChannelId == null) return null;
    ids.add(state.salesChannelId);
  }
  return [...ids].sort();
}

function assign(row: UrlRedirectRule, rule: NormalizedRule): void {
  row.salesChannelId = rule.salesChannelId;
  row.languageCode = rule.languageCode;
  row.matchType = rule.matchType;
  row.sourcePath = rule.sourcePath;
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

function bump(row: UrlRedirectRule): void {
  row.version += 1;
  row.updatedAt = new Date();
}

function revertRecord(id: string, before: Record<string, unknown> | null, after: UrlRedirectRule | null): RevertRecord {
  return {
    recordId: id,
    before: { version: before === null ? null : before['version'], row: before },
    after: { version: after === null ? null : after.version },
  };
}

/** Applies flattening rewrites to upstream rules; answers their before/after audit states and undo records. */
async function applyRewrites(
  em: EntityManager,
  rewrites: readonly RuleRewrite[],
): Promise<{ audit: Array<Record<string, unknown>>; revert: RevertRecord[]; states: Array<{ salesChannelId: string | null }> }> {
  const audit: Array<Record<string, unknown>> = [];
  const revert: RevertRecord[] = [];
  const states: Array<{ salesChannelId: string | null }> = [];
  for (const rewrite of rewrites) {
    const row = await findRule(em, rewrite.ruleId);
    const before = ruleAuditState(row);
    row.statusCode = rewrite.statusCode;
    row.targetKind = rewrite.target.kind;
    row.targetPath = rewrite.target.kind === 'path' ? rewrite.target.path : null;
    row.targetUrl = rewrite.target.kind === 'url' ? rewrite.target.url : null;
    row.targetEntityType = rewrite.target.kind === 'entity' ? rewrite.target.entityType : null;
    row.targetEntityId = rewrite.target.kind === 'entity' ? rewrite.target.entityId : null;
    if (rewrite.target.kind !== 'path') row.keepRemainder = false;
    bump(row);
    audit.push({ ruleId: row.id, before, after: ruleAuditState(row) });
    revert.push(revertRecord(row.id, before, row));
    states.push({ salesChannelId: row.salesChannelId });
  }
  return { audit, revert, states };
}

export interface CreateRuleInput {
  readonly id?: string;
  readonly rule: NormalizedRule;
  readonly origin: 'manual' | 'not_found_log';
  readonly rewrites?: readonly RuleRewrite[];
}

export function makeCreateRuleCommand(input: CreateRuleInput): Command<RuleWriteResult> {
  const id = input.id ?? randomUUID();
  return {
    action: 'url_redirect.create',
    objectType: 'url_redirect',
    objectId: id,
    run: async ({ em }) => {
      await assertKeyFree(em, input.rule.naturalKeyHash, id);
      const now = new Date();
      const row = em.create(UrlRedirectRule, {
        id,
        sourcePath: input.rule.sourcePath,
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
      assign(row, input.rule);
      em.persist(row);
      const rewrites = await applyRewrites(em, input.rewrites ?? []);
      await em.flush();
      const after = ruleAuditState(row);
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
}

export function makeUpdateRuleCommand(input: UpdateRuleInput): Command<RuleWriteResult> {
  return {
    action: 'url_redirect.update',
    objectType: 'url_redirect',
    objectId: input.id,
    run: async ({ em }) => {
      const row = await findRule(em, input.id);
      if (row.version !== input.expectedVersion) {
        throw refusalError({ code: 'URL_REDIRECT_VERSION_CONFLICT', details: { ruleId: row.id, version: row.version } });
      }
      await assertKeyFree(em, input.rule.naturalKeyHash, row.id);
      const before = ruleAuditState(row);
      const beforeChannel = { salesChannelId: row.salesChannelId };
      assign(row, input.rule);
      bump(row);
      const rewrites = await applyRewrites(em, input.rewrites ?? []);
      await em.flush();
      const after = ruleAuditState(row);
      return {
        result: {
          rule: row,
          revert: [revertRecord(row.id, before, row), ...rewrites.revert],
          salesChannelIds: channelsOf([beforeChannel, row, ...rewrites.states]),
        },
        before,
        after: rewrites.audit.length === 0 ? after : { ...after, flattened: rewrites.audit },
      };
    },
    event: (result) => changedEvent(result.salesChannelIds),
  };
}

export function makeDeleteRuleCommand(input: { readonly id: string }): Command<RuleWriteResult> {
  return {
    action: 'url_redirect.delete',
    objectType: 'url_redirect',
    objectId: input.id,
    run: async ({ em }) => {
      const row = await findRule(em, input.id);
      const before = ruleAuditState(row);
      em.remove(row);
      await em.flush();
      return {
        result: { rule: null, revert: [revertRecord(row.id, before, null)], salesChannelIds: channelsOf([row]) },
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
}

/**
 * Enables, disables or deletes up to 1 000 rules by id in one Command and one audit entry, with
 * every touched rule's full state. Ids that name no rule, and rules already in the asked state,
 * are skipped; a bulk that changes nothing records and announces nothing.
 */
export function makeBulkUpdateRulesCommand(input: BulkUpdateRulesInput): Command<BulkRuleWriteResult> {
  return {
    action: 'url_redirect.bulk_update',
    objectType: 'url_redirect',
    objectId: randomUUID(),
    run: async ({ em }) => {
      const rows = await em.find(UrlRedirectRule, { id: { $in: [...input.ids] } });
      const touched = input.action === 'delete' ? rows : rows.filter((row) => row.enabled !== (input.action === 'enable'));
      if (touched.length === 0) {
        return { result: { rule: null, revert: [], salesChannelIds: [], affected: 0 }, skipAudit: true };
      }
      const before = touched.map(ruleAuditState);
      const revert: RevertRecord[] = [];
      for (const [i, row] of touched.entries()) {
        if (input.action === 'delete') {
          em.remove(row);
          revert.push(revertRecord(row.id, before[i] ?? null, null));
        } else {
          row.enabled = input.action === 'enable';
          bump(row);
          revert.push(revertRecord(row.id, before[i] ?? null, row));
        }
      }
      await em.flush();
      return {
        result: { rule: null, revert, salesChannelIds: channelsOf(touched), affected: touched.length },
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

/**
 * The undo of the rule Commands, for the platform's `applyUndo`: a record compares the rule's
 * current `version` with the one the operation wrote, and restores only when it is unchanged
 * since. Create undone removes the rule; update undone writes its values back with a new version;
 * delete undone re-creates it.
 */
export const ruleRevertHandlers: RevertHandlers = {
  async readCurrent(em, rec) {
    const row = await em.findOne(UrlRedirectRule, { id: rec.recordId });
    return row === null ? { version: null } : ruleAuditState(row);
  },
  equals(current, expected) {
    return (current['version'] ?? null) === (expected['version'] ?? null);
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
      sourceDisplay: before['sourceDisplay'] as string,
      matchType: before['matchType'] as UrlRedirectRule['matchType'],
      statusCode: before['statusCode'] as UrlRedirectRule['statusCode'],
      targetKind: before['targetKind'] as UrlRedirectRule['targetKind'],
      origin: before['origin'] as UrlRedirectRule['origin'],
      naturalKeyHash: before['naturalKeyHash'] as string,
    });
    for (const key of RESTORABLE) (target as unknown as Record<string, unknown>)[key] = before[key] ?? null;
    if (row === null) {
      target.version = (before['version'] as number) + 1;
      em.persist(target);
    } else {
      bump(target);
    }
  },
};
