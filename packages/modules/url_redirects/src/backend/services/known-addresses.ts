import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { TrackedAddress } from '@endora-commerce/contracts';
import { UrlRedirectKnownAddress } from '../entities/url-redirect-known-address.entity.js';

/**
 * `url_redirect_known_addresses` (`specs/213-url-redirects/data-model.md` §5a, research R-8) — the
 * last storefront address this module observed for each tracked entity, per channel and language.
 * A move is the difference between a row and the owner's current answer, so it is found whether or
 * not a change event reached the module.
 *
 * The rows are a derived observation, not an operator's decision, so a first observation, a move
 * while automatic redirects are off and a baseline pass write them without a Command (plan
 * § Complexity Tracking). A move that becomes a rule updates its row inside
 * `url_redirect.automatic.record`, in the transaction that writes the rule.
 */

/** The rows one statement reads or writes. */
const CHUNK = 1_000;

/** One tracked address's place in the table, without its entity type: entity, channel, language. */
export function knownKey(address: { readonly entityId: string; readonly salesChannelId: string; readonly languageCode: string }): string {
  return `${address.entityId}\n${address.salesChannelId}\n${address.languageCode}`;
}

/** The key of the transaction-scoped lock that serialises the reconciles of one entity type. */
export function entityTypeLockKey(entityType: string): string {
  return `url_redirects:reconcile:${entityType}`;
}

export interface KnownAddressStore {
  /** The recorded paths of these entities of a type, by {@link knownKey}. */
  read(entityType: string, entityIds: readonly string[]): Promise<Map<string, string>>;
  /** Records these addresses as the last ones observed (insert or replace). */
  observe(rows: readonly TrackedAddress[]): Promise<void>;
}

/** The recorded paths of these entities of a type, on `em`. */
export async function readKnown(em: EntityManager, entityType: string, entityIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(entityIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const rows = await em.execute<Array<{ entity_id: string; sales_channel_id: string; language_code: string; logical_path: string }>>(
      `select entity_id::text as entity_id, sales_channel_id::text as sales_channel_id, language_code, logical_path
         from url_redirect_known_addresses
        where entity_type = ? and entity_id::text = any(array[?]::text[])`,
      [entityType, ids.slice(i, i + CHUNK)],
    );
    for (const row of rows) {
      out.set(knownKey({ entityId: row.entity_id, salesChannelId: row.sales_channel_id, languageCode: row.language_code }), row.logical_path);
    }
  }
  return out;
}

/** Inserts or replaces these observations, on `em`. */
export async function writeKnown(em: EntityManager, rows: readonly TrackedAddress[]): Promise<void> {
  // command-coverage-ignore: known-address observations are derived state, written without a
  // Command (plan § Complexity Tracking; research R-15): a first observation, a move while
  // automatic redirects are off, a baseline pass. They record no operator decision. The automatic
  // rules they lead to are written by `url_redirect.automatic.record`, which also calls this on its
  // own transaction for the rows of the moves it records.
  if (rows.length === 0) return;
  const observedAt = new Date();
  // One row per key: the last observation of a key in the batch wins.
  const unique = new Map(rows.map((row) => [`${row.entityType}\n${knownKey(row)}`, row]));
  const data = [...unique.values()].map((row) => ({
    entityType: row.entityType,
    entityId: row.entityId,
    salesChannelId: row.salesChannelId,
    languageCode: row.languageCode,
    logicalPath: row.logicalPath,
    pathHash: createHash('sha256').update(row.logicalPath, 'utf8').digest('hex'),
    observedAt,
  }));
  for (let i = 0; i < data.length; i += CHUNK) {
    await em.upsertMany(UrlRedirectKnownAddress, data.slice(i, i + CHUNK), {
      onConflictFields: ['entityType', 'entityId', 'salesChannelId', 'languageCode'],
      onConflictAction: 'merge',
      onConflictMergeFields: ['logicalPath', 'pathHash', 'observedAt'],
    });
  }
}

/** The store the reconcile reads and records observations through, each call on its own transaction. */
export function createKnownAddressStore(emFactory: () => EntityManager): KnownAddressStore {
  return {
    read: (entityType, entityIds) => readKnown(emFactory(), entityType, entityIds),
    async observe(rows) {
      if (rows.length === 0) return;
      const types = [...new Set(rows.map((row) => row.entityType))].sort();
      await emFactory().transactional(async (tx) => {
        for (const type of types) await tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [entityTypeLockKey(type)]);
        await writeKnown(tx, rows);
      });
    },
  };
}
