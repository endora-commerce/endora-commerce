import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { normalizeSource, URL_REDIRECT_RULES_PER_CHANNEL, type TrackedAddress } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { UrlRedirectChannelState } from '../entities/url-redirect-channel-state.entity.js';
import { UrlRedirectKnownAddress } from '../entities/url-redirect-known-address.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { underLanguage, type HopChannelLanguages } from '../services/hop-language.js';
import { entityTypeLockKey, knownKey, readKnown, writeKnown } from '../services/known-addresses.js';
import { lockNaturalKeys, lockRules, naturalKeyHash, type FoldedNaturalKeyParts } from '../services/natural-key.js';
import { bump, changedEvent, flushRules } from './rule.commands.js';

/**
 * The automatic-redirect Commands (`specs/213-url-redirects/` research R-8, R-15; Constitution
 * XIII): `url_redirect.automatic.record` and `url_redirect.automatic.purge`. Neither is an
 * operator's write: the reconcile and the daily maintenance run them as the system actor.
 *
 * **Record** — one Command per reconcile page (re-review S5): it compares the page's current
 * addresses with the known rows, under the entity type's lock, and per move creates an exact,
 * language-scoped, "only when not found", 308 rule from the former path to the entity, unless a
 * manual rule holds that source (FR-024) — or re-points the automatic rule that holds it — and
 * updates the known rows in the same transaction. Its audit entry carries the counts and the
 * entity ids, never one entry per rule. At the channel's rule cap the moves without room keep their
 * known rows, so a later pass retries them, and the channel gets the warning `automatic_overflow`.
 *
 * Locks, in this order (research R-22 §3 step 1): the entity type's (`url_redirects:reconcile:<type>`,
 * which serialises two reconciles of one type), one per folded natural key of the page's moves
 * (`lockNaturalKeys`, ascending), then `url_redirects:rules` (`lockRules`, at most 5 s, else
 * `409 URL_REDIRECT_BULK_CHANGE_IN_PROGRESS`, which the reconcile defers and retries). A page holds
 * at most {@link RECONCILE_PAGE_SIZE} addresses, so at most that many key locks and two more.
 *
 * **Purge** — the automatic rules and known rows of entities a present source reports missing,
 * one Command per batch. It takes `url_redirects:rules` and runs no graph walk: a loop the
 * removal lets into force is dropped by the next compile with its warning (research R-12
 * amendment N1, a write no operator makes).
 */

/** Addresses per reconcile page — and so per record Command (research R-8). */
export const RECONCILE_PAGE_SIZE = 1_000;

/** A rule the record Command creates. */
export interface NewAutomaticRule {
  id: string;
  salesChannelId: string | null;
  languageCode: string | null;
  matchType: 'exact' | 'prefix' | 'pattern';
  sourcePath: string;
  sourcePathFolded: string;
  sourceDisplay: string;
  statusCode: 301 | 302 | 307 | 308 | 410;
  applies: 'always' | 'if_not_found';
  targetKind: 'path' | 'url' | 'entity' | 'none';
  targetEntityType: string | null;
  targetEntityId: string | null;
  naturalKeyHash: string;
}

/** A stored exact rule at a source a move leaves: the channel's or an all-channels rule. */
export interface AutomaticRuleHolder {
  readonly id: string;
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly sourcePathFolded: string;
  readonly origin: 'manual' | 'import' | 'automatic' | 'not_found_log';
  readonly targetEntityType: string | null;
  readonly targetEntityId: string | null;
}

/** What the two Commands read and write, on the Command's transaction. */
export interface AutomaticStore {
  lockEntityType(entityType: string): Promise<void>;
  lockNaturalKeys(keys: readonly FoldedNaturalKeyParts[]): Promise<void>;
  lockRules(): Promise<void>;
  /** The known paths of these entities of a type, by `knownKey`. */
  known(entityType: string, entityIds: readonly string[]): Promise<Map<string, string>>;
  /** The exact, query-less rules at these folded sources and languages, on their channels or all channels. */
  rulesAt(keys: ReadonlyArray<{ readonly salesChannelId: string; readonly languageCode: string; readonly sourcePathFolded: string }>): Promise<AutomaticRuleHolder[]>;
  /** The rules each channel holds against its cap: its own and every all-channels rule. */
  countRules(channelIds: readonly string[]): Promise<Map<string, number>>;
  /** Persists the rules, and every rule `repoint` changed, in one flush. */
  createRules(rows: readonly NewAutomaticRule[]): Promise<void>;
  repoint(ruleId: string, target: { readonly entityType: string; readonly entityId: string }): Promise<void>;
  observe(rows: readonly TrackedAddress[]): Promise<void>;
  /** The channel's `automatic_overflow` warning: the moves not recorded, or `null` to clear it. */
  setOverflow(channelId: string, count: number | null): Promise<void>;
  removeAutomatic(entityType: string, entityIds: readonly string[]): Promise<{ removed: number; salesChannelIds: string[] }>;
  forgetKnown(entityType: string, entityIds: readonly string[]): Promise<number>;
}

export interface RecordAutomaticInput {
  /** The audit entry's object id; a new one when absent. */
  readonly operationId?: string;
  readonly entityType: string;
  /** One page of current addresses, as the owner answers them. */
  readonly observed: readonly TrackedAddress[];
  /** `url_redirects.automatic_enabled` per channel of the page; a channel absent here records no rule. */
  readonly automaticEnabled: ReadonlyMap<string, boolean>;
  /**
   * The URL languages of each channel of the page (`languagesOf`): a language-less manual rule at a
   * move's browser address — the former path, under its language's prefix where it has one — holds
   * it too. A move in a language its channel does not list here is counted as held.
   */
  readonly channelLanguages: ReadonlyMap<string, HopChannelLanguages>;
  /** The per-channel rule cap; `URL_REDIRECT_RULES_PER_CHANNEL` unless a test asks for less. */
  readonly ruleCap?: number;
  /** The store over the Command's transaction; the SQL one unless a test hands its own. */
  readonly store?: (em: EntityManager) => AutomaticStore;
}

export interface RecordAutomaticResult {
  readonly created: number;
  readonly repointed: number;
  /** Moves whose source a manual rule holds (FR-024), that is no valid source, or whose language its channel does not list. */
  readonly skipped: number;
  /** Moves not recorded for want of room, per channel. */
  readonly overflow: Readonly<Record<string, number>>;
  /** Known rows written. */
  readonly observed: number;
  readonly salesChannelIds: string[];
}

interface Move {
  readonly address: TrackedAddress;
  readonly former: string;
}

/** The folded key a move's rule takes, or `null` for a former path that is no valid source. */
function sourceOf(move: Move): { sourcePath: string; sourcePathFolded: string } | null {
  const kept = normalizeSource(move.former, { matchType: 'exact', queryHandling: 'ignore', caseSensitive: true });
  const folded = normalizeSource(move.former, { matchType: 'exact', queryHandling: 'ignore', caseSensitive: false });
  if (!kept.ok || !folded.ok || kept.source.queryKey !== '') return null;
  return { sourcePath: kept.source.path, sourcePathFolded: folded.source.path };
}

const holderKey = (channelId: string | null, languageCode: string | null, folded: string) => `${channelId ?? '*'}\n${languageCode ?? ''}\n${folded}`;

/**
 * The folded browser address of a language rule at `sourcePath` on the move's channel — the path as
 * written where the language carries no prefix, `/<prefix><path>` where it does — which a
 * language-less rule at that path answers too. The mapping is the compile's (`underLanguage` over
 * `channelUrlLanguages`). `null` for a channel or language not known here: the move is then counted
 * as held, so a manual rule is never overtaken by an automatic one.
 */
export function browserSourceFolded(address: TrackedAddress, sourcePath: string, channelLanguages: ReadonlyMap<string, HopChannelLanguages>): string | null {
  const languages = channelLanguages.get(address.salesChannelId);
  if (languages === undefined) return null;
  const browserPath = underLanguage(sourcePath, address.languageCode, languages);
  if (browserPath === null) return null;
  const folded = normalizeSource(browserPath, { matchType: 'exact', queryHandling: 'ignore', caseSensitive: false });
  return folded.ok && folded.source.queryKey === '' ? folded.source.path : null;
}

export function makeRecordAutomaticCommand(input: RecordAutomaticInput): Command<RecordAutomaticResult> {
  const operationId = input.operationId ?? randomUUID();
  const cap = input.ruleCap ?? URL_REDIRECT_RULES_PER_CHANNEL;
  return {
    action: 'url_redirect.automatic.record',
    objectType: 'url_redirect_automatic',
    objectId: operationId,
    run: async ({ em }) => {
      const store = input.store !== undefined ? input.store(em) : createAutomaticStore(em);
      await store.lockEntityType(input.entityType);
      const observed = input.observed.filter((a) => a.entityType === input.entityType);
      const known = await store.known(input.entityType, observed.map((a) => a.entityId));

      // The comparison, under the type's lock: what another reconcile recorded meanwhile is seen.
      const write: TrackedAddress[] = [];
      const moves: Array<Move & { source: { sourcePath: string; sourcePathFolded: string }; browserFolded: string }> = [];
      let skipped = 0;
      for (const address of observed) {
        const former = known.get(knownKey(address));
        if (former === address.logicalPath) continue;
        if (former === undefined || input.automaticEnabled.get(address.salesChannelId) !== true) {
          write.push(address);
          continue;
        }
        const source = sourceOf({ address, former });
        const browserFolded = source === null ? null : browserSourceFolded(address, source.sourcePath, input.channelLanguages);
        if (source === null || browserFolded === null) {
          skipped += 1;
          write.push(address);
          continue;
        }
        moves.push({ address, former, source, browserFolded });
      }

      const keys = moves.map(({ address, source }) => ({
        salesChannelId: address.salesChannelId,
        languageCode: address.languageCode,
        matchType: 'exact',
        sourcePathFolded: source.sourcePathFolded,
        sourceQueryKey: '',
      }));
      // No move, no rule write: the known rows alone need no rule lock.
      if (moves.length > 0) {
        await store.lockNaturalKeys(keys);
        await store.lockRules();
      }

      const holders = new Map<string, AutomaticRuleHolder[]>();
      // One read for both: the rules at each move's source, and the language-less ones at its browser address.
      const browserKeys = moves
        .filter((m) => m.browserFolded !== m.source.sourcePathFolded)
        .map(({ address, browserFolded }) => ({ salesChannelId: address.salesChannelId, languageCode: address.languageCode, sourcePathFolded: browserFolded }));
      for (const holder of moves.length === 0 ? [] : await store.rulesAt([...keys, ...browserKeys])) {
        const key = holderKey(holder.salesChannelId, holder.languageCode, holder.sourcePathFolded);
        holders.set(key, [...(holders.get(key) ?? []), holder]);
      }
      const counts = await store.countRules([...new Set(moves.map((m) => m.address.salesChannelId))]);
      const creates: NewAutomaticRule[] = [];
      const touched = new Set<string>();
      const entityIds = new Set<string>();
      const overflow: Record<string, number> = {};
      const createdOn = new Map<string, number>();
      let repointed = 0;
      for (const { address, former, source, browserFolded } of moves) {
        const own = holders.get(holderKey(address.salesChannelId, address.languageCode, source.sourcePathFolded)) ?? [];
        const shared = holders.get(holderKey(null, address.languageCode, source.sourcePathFolded)) ?? [];
        // A language-less rule at the same browser address (review of #2769): `/old` where the
        // language has no prefix, `/<prefix>/old` where it has one.
        const raw = [...(holders.get(holderKey(address.salesChannelId, null, browserFolded)) ?? []), ...(holders.get(holderKey(null, null, browserFolded)) ?? [])];
        // FR-024: a manual (or imported) rule at that source, on the channel or for every channel, keeps it.
        if ([...own, ...shared, ...raw].some((holder) => holder.origin !== 'automatic')) {
          skipped += 1;
          write.push(address);
          continue;
        }
        const automatic = own.find((holder) => holder.origin === 'automatic');
        if (automatic !== undefined) {
          if (automatic.targetEntityType !== address.entityType || automatic.targetEntityId !== address.entityId) {
            await store.repoint(automatic.id, { entityType: address.entityType, entityId: address.entityId });
            repointed += 1;
            touched.add(address.salesChannelId);
            entityIds.add(address.entityId);
          }
          write.push(address);
          continue;
        }
        const used = (counts.get(address.salesChannelId) ?? 0) + (createdOn.get(address.salesChannelId) ?? 0);
        if (used >= cap) {
          // No room: the known row stays as it is, so a later pass retries the move.
          overflow[address.salesChannelId] = (overflow[address.salesChannelId] ?? 0) + 1;
          continue;
        }
        const rule: NewAutomaticRule = {
          id: randomUUID(),
          salesChannelId: address.salesChannelId,
          languageCode: address.languageCode,
          matchType: 'exact',
          sourcePath: source.sourcePath,
          sourcePathFolded: source.sourcePathFolded,
          sourceDisplay: former,
          statusCode: 308,
          applies: 'if_not_found',
          targetKind: 'entity',
          targetEntityType: address.entityType,
          targetEntityId: address.entityId,
          naturalKeyHash: naturalKeyHash({
            salesChannelId: address.salesChannelId,
            languageCode: address.languageCode,
            matchType: 'exact',
            sourcePath: source.sourcePath,
            sourceQueryKey: '',
          }),
        };
        creates.push(rule);
        // A second move from the same source in this page re-points this one.
        holders.set(holderKey(address.salesChannelId, address.languageCode, source.sourcePathFolded), [
          { id: rule.id, salesChannelId: address.salesChannelId, languageCode: address.languageCode, sourcePathFolded: source.sourcePathFolded, origin: 'automatic', targetEntityType: address.entityType, targetEntityId: address.entityId },
        ]);
        createdOn.set(address.salesChannelId, (createdOn.get(address.salesChannelId) ?? 0) + 1);
        touched.add(address.salesChannelId);
        entityIds.add(address.entityId);
        write.push(address);
      }

      await store.createRules(creates);
      await store.observe(write);
      for (const [channelId, count] of Object.entries(overflow)) await store.setOverflow(channelId, count);
      for (const channelId of createdOn.keys()) if (overflow[channelId] === undefined) await store.setOverflow(channelId, null);

      const totalOverflow = Object.values(overflow).reduce((sum, n) => sum + n, 0);
      const result: RecordAutomaticResult = {
        created: creates.length,
        repointed,
        skipped,
        overflow,
        observed: write.length,
        salesChannelIds: [...touched].sort(),
      };
      if (creates.length + repointed === 0) return { result, skipAudit: true };
      return {
        result,
        before: null,
        // The counts and the entity ids, not the rules (re-review S5; audit-state.md: platform-global records).
        after: {
          source: 'address_reconcile',
          entityType: input.entityType,
          created: creates.length,
          repointed,
          skipped,
          overflow: totalOverflow,
          entityIds: [...entityIds].sort(),
        },
      };
    },
    event: (result) => (result.created + result.repointed === 0 ? undefined : changedEvent(result.salesChannelIds)),
  };
}

export interface PurgeAutomaticInput {
  readonly operationId?: string;
  readonly entityType: string;
  /** Entities the source reports missing; at most one batch. */
  readonly entityIds: readonly string[];
  readonly store?: (em: EntityManager) => AutomaticStore;
}

export interface PurgeAutomaticResult {
  readonly removedRules: number;
  readonly removedKnown: number;
  readonly salesChannelIds: string[];
}

export function makePurgeAutomaticCommand(input: PurgeAutomaticInput): Command<PurgeAutomaticResult> {
  return {
    action: 'url_redirect.automatic.purge',
    objectType: 'url_redirect_automatic',
    objectId: input.operationId ?? randomUUID(),
    run: async ({ em }) => {
      const store = input.store !== undefined ? input.store(em) : createAutomaticStore(em);
      // A removal writes no natural key: the rules' lock alone (as a delete takes).
      await store.lockRules();
      const rules = await store.removeAutomatic(input.entityType, input.entityIds);
      const removedKnown = await store.forgetKnown(input.entityType, input.entityIds);
      const result: PurgeAutomaticResult = { removedRules: rules.removed, removedKnown, salesChannelIds: rules.salesChannelIds };
      if (rules.removed === 0) return { result, skipAudit: true };
      return {
        result,
        before: null,
        after: {
          source: 'address_purge',
          entityType: input.entityType,
          entityIds: [...input.entityIds].sort(),
          removedRules: rules.removed,
          removedKnown,
        },
      };
    },
    event: (result) => (result.removedRules === 0 ? undefined : changedEvent(result.salesChannelIds)),
  };
}

/** The rows one query matches by id or source. */
const CHUNK = 1_000;

/** The channel-level warning the record Command keeps on the channel's compile state. */
export const AUTOMATIC_OVERFLOW = 'automatic_overflow';

/** An all-zero hash for a channel state row the overflow warning creates before any compile. */
const NEVER_COMPILED = '0'.repeat(64);

/** The SQL store, on the Command's transaction. */
export function createAutomaticStore(em: EntityManager): AutomaticStore {
  const loaded = new Map<string, UrlRedirectRule>();
  return {
    async lockEntityType(entityType) {
      await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [entityTypeLockKey(entityType)]);
    },
    lockNaturalKeys: (keys) => lockNaturalKeys(em, keys),
    lockRules: () => lockRules(em),
    known: (entityType, entityIds) => readKnown(em, entityType, entityIds),
    async rulesAt(keys) {
      const out: AutomaticRuleHolder[] = [];
      const folded = [...new Set(keys.map((key) => key.sourcePathFolded))];
      const channels = [...new Set(keys.map((key) => key.salesChannelId))];
      for (let i = 0; i < folded.length; i += CHUNK) {
        const rows = await em.find(UrlRedirectRule, {
          matchType: 'exact',
          sourceQueryKey: '',
          sourcePathFolded: { $in: folded.slice(i, i + CHUNK) },
          $or: [{ salesChannelId: { $in: channels } }, { salesChannelId: null }],
        });
        for (const row of rows) {
          loaded.set(row.id, row);
          out.push({
            id: row.id,
            salesChannelId: row.salesChannelId ?? null,
            languageCode: row.languageCode ?? null,
            sourcePathFolded: row.sourcePathFolded,
            origin: row.origin,
            targetEntityType: row.targetEntityType ?? null,
            targetEntityId: row.targetEntityId ?? null,
          });
        }
      }
      return out;
    },
    async countRules(channelIds) {
      const out = new Map<string, number>();
      for (const channelId of channelIds) {
        out.set(channelId, await em.count(UrlRedirectRule, { $or: [{ salesChannelId: channelId }, { salesChannelId: null }] }));
      }
      return out;
    },
    async createRules(rows) {
      const now = new Date();
      for (const rule of rows) {
        em.persist(
          em.create(UrlRedirectRule, {
            ...rule,
            sourceQuery: null,
            sourceQueryKey: '',
            queryHandling: 'ignore',
            targetPath: null,
            targetUrl: null,
            keepRemainder: false,
            enabled: true,
            origin: 'automatic',
            version: 1,
            createdAt: now,
            updatedAt: now,
          }),
        );
      }
      await flushRules(em);
    },
    async repoint(ruleId, target) {
      const row = loaded.get(ruleId) ?? (await em.findOneOrFail(UrlRedirectRule, { id: ruleId }));
      row.targetEntityType = target.entityType;
      row.targetEntityId = target.entityId;
      bump(row);
    },
    observe: (rows) => writeKnown(em, rows),
    async setOverflow(channelId, count) {
      const state = await em.findOne(UrlRedirectChannelState, { salesChannelId: channelId });
      if (state === null && count === null) return;
      const row =
        state ??
        em.create(UrlRedirectChannelState, { salesChannelId: channelId, publicHash: NEVER_COMPILED, lazyHash: NEVER_COMPILED, compiledAt: new Date(0) });
      const rest = (row.warnings as Array<{ code?: unknown }>).filter((w) => w.code !== AUTOMATIC_OVERFLOW);
      row.warnings = count === null ? rest : [...rest, { ruleId: null, code: AUTOMATIC_OVERFLOW, count }];
      em.persist(row);
      await em.flush();
    },
    async removeAutomatic(entityType, entityIds) {
      let removed = 0;
      const channels = new Set<string>();
      for (let i = 0; i < entityIds.length; i += CHUNK) {
        const rows = await em.find(UrlRedirectRule, {
          origin: 'automatic',
          targetEntityType: entityType,
          targetEntityId: { $in: entityIds.slice(i, i + CHUNK) },
        });
        if (rows.length === 0) continue;
        for (const row of rows) if (row.salesChannelId != null) channels.add(row.salesChannelId);
        removed += await em.nativeDelete(UrlRedirectRule, { id: { $in: rows.map((row) => row.id) } });
      }
      return { removed, salesChannelIds: [...channels].sort() };
    },
    async forgetKnown(entityType, entityIds) {
      let removed = 0;
      for (let i = 0; i < entityIds.length; i += CHUNK) {
        removed += await em.nativeDelete(UrlRedirectKnownAddress, { entityType, entityId: { $in: entityIds.slice(i, i + CHUNK) } });
      }
      return removed;
    },
  };
}
