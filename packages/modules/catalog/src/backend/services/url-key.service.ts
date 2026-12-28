import { NO_PRODUCT_HIDDEN, type HiddenProducts } from './admin-product-visibility.js';
import type { EntityManager } from '@mikro-orm/postgresql';
import { randomUUID } from 'node:crypto';
import {
  CHANNEL_LANGUAGE_CONFLICTS_MAX,
  CHANNEL_LANGUAGE_CONFLICTS_NAMED,
  ERROR_CODES,
  URL_REDIRECTS_PER_CHANNEL_MAX,
  normaliseUrlKey,
  productPath,
  productSlugSchema,
  sameLanguage,
  toScopeChannel,
  isUuidShape,
  type ChannelLanguageUrlKeyConflictsDetails,
  type ProductScopedValuesHookScope,
  type ProductUrlKeysResponse,
  type PutProductUrlKeysRequest,
  type SalesChannelUpdateHookData,
  type ScopeChannel,
  type ScopeRef,
  type UrlKeyRedirectTakeoverRequiredDetails,
  type UrlKeyTakenDetails,
  type UrlKeyWriteOutcome,
} from '@endora-commerce/contracts';
import type { Command, CommandBus, CommandEvent } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { MembershipAdmissionRefusal, SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { SalesChannel, effectiveState } from '@endora-commerce/platform/kernel';
import type { ProductUrlKeysHookData } from '../commands/product-hook-data.js';
import { Product } from '../entities/product.entity.js';
import { ProductUrlKey } from '../entities/product-url-key.entity.js';
import { ProductUrlRedirect } from '../entities/product-url-redirect.entity.js';
import { findProductUrlKeys, toProductUrlKeyRow } from './product-url-key-rows.js';
import { channelUrlFactsOf } from './channel-url-facts.js';
import { uuidArrayLiteral } from './sql-id-arrays.js';
import { deadlockDetected, lockNotAvailable, withLockTimeout } from './lock-wait.js';
import { bumpScopeVersion } from './scoped-values-state.js';
import { pendingChannelsFor, type GovernedChannelsSource } from './governed-pending.js';
import { claimFormerProductSlug, moveFormerProductSlug } from './product-former-slugs.js';

/**
 * Feature 174 (T039; `contracts/url-keys.md`, research R12) — URL keys at Global (`products.slug`),
 * Channel and Channel × language, and the redirects per (channel, language).
 *
 * **The one writer.** Every key writer — the product create and duplicate slug, the scoped-values
 * save, `PUT …/url-keys`, the CSV import and the connector port — goes through this service:
 * {@link UrlKeyService.lockAndCheck} for a key write, {@link UrlKeyService.allocateSlug} for a new
 * product's slug. Both take the advisory lock of every key they touch (sorted, `lock_timeout` 5 s)
 * and decide under it. Nothing else writes `product_url_keys`, `product_url_redirects` or
 * `products.slug` (`backend/test/unit/catalog/url-key-writer-ownership.test.ts`, T149).
 *
 * Invariants (§2): a key text belongs to at most one product per channel across all its
 * languages, orphans included (row vs row: the exclusion constraint; slug vs row and redirects:
 * here); a product's slug equals no other product's slug, row key or redirect; a redirect never
 * points at a product whose key it is in that channel, and at most
 * {@link URL_REDIRECTS_PER_CHANNEL_MAX} exist per (product, channel), oldest dropped.
 *
 * A product's keys in a channel change with its membership too, so a product that joins a channel is
 * checked there as well ({@link UrlKeyService.joinRefusals}, issue #3268).
 *
 * **Order of the locks**: sales channels, then products, then key texts, each sorted. Key writes and
 * joins of at most {@link JOIN_KEY_LOCKS_MAX} products share the channel, so they wait for each other
 * only over one product or one key; a larger join holds the channel alone and takes no other lock.
 *
 * A new product's slug is the exception: create and duplicate lock its candidates first
 * ({@link allocateFreeSlug}) and the channels when the product joins them. No circle comes of it.
 * They take the channels shared, so only a write that holds a channel alone makes them wait, and that
 * one holds a single channel and no key: it waits for nothing they hold. While it waits itself, for
 * a key write that wants one of the candidates, PostgreSQL lets the create pass ahead of it.
 *
 * Under these locks every read is on the caller's `em`: a second connection may not be free while
 * others wait here, each holding one. Sales channels are read past its identity map: the caller may
 * have loaded one before the lock, with the languages it had then.
 */

const LOCK_PREFIX = 'catalog.url-key:';

/** One key write at one scope. */
export interface UrlKeyWrite {
  scope: ScopeRef;
  op: { op: 'set'; key: string } | { op: 'inherit' };
}

/** How {@link UrlKeyService.lockAndCheck} answers a taken key (§3). */
export interface UrlKeyCheckOptions {
  /**
   * `interactive` (an operator on a `catalog:write` route): a taken key refuses the call, and a
   * key held by another product's redirect is taken over when `confirmTakeover` names it.
   * `integration` (CSV, connector): a taken key is skipped and reported, never taken over;
   * `confirmTakeover` is ignored.
   */
  mode: 'interactive' | 'integration';
  confirmTakeover?: readonly string[];
  /**
   * Spec 202 (FR-082, TM-2) — for `interactive`: the products hidden from the operator. A refusal
   * names such a holder by key and channel only, never by id or name. `integration` callers hold
   * no admin scope and omit it.
   */
  hidden?: HiddenProducts;
}

export interface UrlRedirectAuditRow {
  id: string;
  productId: string;
  channelId: string;
  languageCode: string;
  key: string;
}

/** A redirect as the set-based statements answer it. */
interface UrlRedirectRow {
  id: string;
  product_id: string;
  language_code: string;
  key: string;
}

/** A change of a channel's languages may move a redirect of every product: its audit entry lists the first ones, and their number. */
const AUDITED_REDIRECTS_MAX = 100;

type KeyList = Array<{ channelId: string; languageCode: string | null; key: string }>;

/** What a key write changed, for the caller's audit before / after (R21). */
export interface UrlKeySideEffects {
  changed: boolean;
  before: { slug: string; keys: KeyList; redirectsDeleted: UrlRedirectAuditRow[] };
  after: { slug: string; keys: KeyList; redirectsInserted: UrlRedirectAuditRow[] };
  /** Integration mode: the writes that were not made, each with its holder. */
  issues: Array<Extract<UrlKeyWriteOutcome, { written: false }>['issue']>;
}

/** A key written by an integration (CSV, connector): `channelId` `null` = Global; `languageCode` `null` = the Channel key. */
export interface ProductUrlKeyWrite {
  channelId: string | null;
  languageCode: string | null;
  /** `null` = inherit (remove the own key). */
  key: string | null;
}

// --- Locks ---------------------------------------------------------------------------

/** A write waits this long for one lock, then is refused ({@link productUrlKeysBusy}). */
const LOCK_TIMEOUT = '5s';

/** The most products one join locks one by one; a larger one holds the channel alone. */
export const JOIN_KEY_LOCKS_MAX = 64;

/**
 * Take the advisory lock of every key, in sorted order, with a 5 s `lock_timeout`. Must run inside
 * the caller's transaction: the locks are released when it ends.
 *
 * `prefix` names the key space: the product keys' by default; feature 214's category writer passes
 * its own (`catalog.category-url-key:`), so a product and a category key of one text never wait
 * on each other — they live under different first path segments (FR-006). `timeout` is the wait per
 * lock, 5 s; only the category writer's tests shorten it.
 */
export async function lockUrlKeys(em: EntityManager, keys: readonly string[], prefix: string = LOCK_PREFIX, timeout: string = LOCK_TIMEOUT): Promise<void> {
  const sorted = [...new Set(keys)].sort();
  if (sorted.length === 0) return;
  await withLockTimeout(em, timeout, async () => {
    for (const key of sorted) {
      await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`${prefix}${key}`]);
    }
  });
}

/**
 * `409 PRODUCT_URL_KEYS_BUSY`: a write waited its 5 s for a sales channel, a product or a key that
 * another one holds, or PostgreSQL ended it because the two waited for each other. Nothing was written; the client may repeat it.
 */
function productUrlKeysBusy(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.PRODUCT_URL_KEYS_BUSY,
    'Many products are being added to a sales channel, or the same URL key is being saved. Nothing was changed; try again in a moment.',
  );
}

async function orBusy(locking: Promise<void>): Promise<void> {
  try {
    await locking;
  } catch (err) {
    throw lockNotAvailable(err) || deadlockDetected(err) ? productUrlKeysBusy() : err;
  }
}

/** {@link lockUrlKeys} of product keys, with its answer. */
const lockProductKeys = (em: EntityManager, keys: readonly string[]): Promise<void> => orBusy(lockUrlKeys(em, keys));

/** The key space of each channel: `shared` with other writers, or `alone`. */
function lockChannelKeys(em: EntityManager, channelIds: readonly string[], as: 'shared' | 'alone'): Promise<void> {
  const sorted = [...new Set(channelIds.map((id) => id.toLowerCase()))].sort();
  if (sorted.length === 0) return Promise.resolve();
  const lock = as === 'alone' ? 'pg_advisory_xact_lock' : 'pg_advisory_xact_lock_shared';
  return orBusy(
    withLockTimeout(em, LOCK_TIMEOUT, async () => {
      for (const id of sorted) await em.execute(`select ${lock}(hashtextextended(?, 0))`, [`catalog.product-url-keys:${id}`]);
    }),
  );
}

/** What one product's keys are, and where it is a member, as far as they decide its addresses. */
const lockProducts = (em: EntityManager, productIds: readonly string[]): Promise<void> =>
  orBusy(lockUrlKeys(em, productIds.map((id) => id.toLowerCase()), 'catalog.url-keys-of-product:'));

/**
 * Whether some language of C uses the slug of the product row `alias` ({@link effectiveKeyAt}): it has
 * no key for the whole channel, and none for at least one of C's languages.
 */
function slugUsedInChannel(alias: string, channel: ScopeChannel): { sql: string; params: unknown[] } {
  return {
    sql: `not exists (select 1 from product_url_keys ck where ck.product_id = ${alias}.id and ck.sales_channel_id = ? and ck.language_code is null)
      and exists (select 1 from unnest(array[?]::text[]) as l(code)
                   where not exists (select 1 from product_url_keys lk where lk.product_id = ${alias}.id and lk.sales_channel_id = ? and lower(lk.language_code) = lower(l.code)))`,
    params: [channel.id, [...channel.languages], channel.id],
  };
}

/** Whether the row `alias` is for the whole channel or for a language C offers. */
function offeredLanguage(alias: string, channel: ScopeChannel): { sql: string; params: unknown[] } {
  return {
    sql: `(${alias}.language_code is null or lower(${alias}.language_code) = any(array[?]::text[]))`,
    params: [channel.languages.map((code) => code.toLowerCase())],
  };
}

/** The claims (`product_id`, `key`, `language_code`) of products that join C: the keys that can open there. */
function joinClaims(channel: ScopeChannel, productIds: readonly string[]): { sql: string; params: unknown[] } {
  const ids = uuidArrayLiteral([...productIds]);
  const slugUsed = slugUsedInChannel('p', channel);
  const offered = offeredLanguage('k', channel);
  return {
    sql: `select k.product_id, k.key, k.language_code from product_url_keys k join products p on p.id = k.product_id
           where k.sales_channel_id = ? and k.product_id = any(?::uuid[]) and p.deleted_at is null and ${offered.sql}
          union all
          select p.id, p.slug, null from products p where p.id = any(?::uuid[]) and p.deleted_at is null and ${slugUsed.sql}`,
    params: [channel.id, ids, ...offered.params, ids, ...slugUsed.params],
  };
}

/**
 * A CTE `name` (id, key, shared, global): the key each member of C uses in each of its languages
 * ({@link effectiveKeyAt}). `shared`: not that language's own; `global`: C has no key for the whole
 * channel. Set-based: over a whole assortment, one lookup per product and language takes minutes.
 */
function keysUsedByMembers(
  name: string,
  channel: ScopeChannel,
  members: { sql: string; params: readonly unknown[] },
): { sql: string; params: unknown[] } {
  return {
    sql: `${name} as materialized (
      select p.id, coalesce(lk.key, ck.key, p.slug) as key, lk.key is null as shared, ck.key is null as global
        from products p
        cross join (select distinct lower(code) as code from unnest(array[?]::text[]) as t(code)) l
        left join (select product_id, key from product_url_keys where sales_channel_id = ? and language_code is null) ck on ck.product_id = p.id
        left join (select product_id, lower(language_code) as code, key from product_url_keys where sales_channel_id = ? and language_code is not null) lk
          on lk.product_id = p.id and lk.code = l.code
       where p.deleted_at is null and p.id in (${members.sql}))`,
    params: [[...channel.languages], channel.id, channel.id, ...members.params],
  };
}

/**
 * The one statement of "taken in C by another product" (§1), for any number of claims
 * (`product_id`, `key`, `language_code`): a key row of C, the slug of a member where C uses it, or a
 * redirect of C.
 *
 * `offeredOnly` leaves out what is stored for a language C does not offer: no page answers there. It
 * is for a join, which writes no key. A key write counts those too, as the exclusion constraint does.
 * `currentOnly` leaves out the redirects.
 */
async function channelConflicts(
  em: EntityManager,
  membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
  channel: ScopeChannel,
  claims: { sql: string; params: readonly unknown[] },
  { offeredOnly = false, currentOnly = false }: { offeredOnly?: boolean; currentOnly?: boolean } = {},
): Promise<
  Array<{ product_id: string; key: string; claim_language: string | null; holder_id: string; language_code: string | null; kind: 'current' | 'redirect' }>
> {
  const members = membership.entityIdsInChannelSubquery(channel.id, 'product');
  const slugUsed = slugUsedInChannel('p', channel);
  const offered = (alias: string) => (offeredOnly ? offeredLanguage(alias, channel) : { sql: 'true', params: [] });
  const ofKey = offered('k');
  const ofRedirect = offered('r');
  return em.execute(
    // Three joins rather than one lateral: a batch is matched by hash, a single claim by index.
    `with claims as (${claims.sql})
     select c.product_id::text as product_id, c.key, c.language_code as claim_language, k.product_id::text as holder_id, k.language_code, 'current' as kind
       from claims c join product_url_keys k on k.key = c.key and k.product_id <> c.product_id
       join products p on p.id = k.product_id
      where k.sales_channel_id = ? and p.deleted_at is null and ${ofKey.sql}
     union all
     select c.product_id::text, c.key, c.language_code, p.id::text, null, 'current'
       from claims c join products p on p.slug = c.key and p.id <> c.product_id
      where p.deleted_at is null and p.id in (${members.sql}) and ${slugUsed.sql}
     ${
       currentOnly
         ? ''
         : `union all
     select c.product_id::text, c.key, c.language_code, r.product_id::text, r.language_code, 'redirect'
       from claims c join product_url_redirects r on r.key = c.key and r.product_id <> c.product_id
      where r.sales_channel_id = ? and ${ofRedirect.sql}`
     }`,
    [...claims.params, channel.id, ...ofKey.params, ...members.params, ...slugUsed.params, ...(currentOnly ? [] : [channel.id, ...ofRedirect.params])],
  );
}

/**
 * Whether `key` is free to become a **new** product's slug (§2.2): no product's slug (soft-deleted
 * ones included — the column is unique), no live product's row key in any channel, no redirect.
 */
export async function isUrlKeyFree(em: EntityManager, key: string): Promise<boolean> {
  const rows = await em.execute<unknown[]>(
    `select 1 from "products" where "slug" = ?
     union all
     select 1 from "product_url_keys" k join "products" p on p."id" = k."product_id"
       where k."key" = ? and p."deleted_at" is null
     union all
     select 1 from "product_url_redirects" where "key" = ?
     limit 1`,
    [key, key, key],
  );
  return rows.length === 0;
}

/**
 * {@link UrlKeyService.allocateSlug} as a function, for the product create and duplicate paths that
 * hold no service instance: the free-looking candidates (at most `limit`) are locked together in
 * sorted order and re-checked under the locks in the given order; the first still free wins.
 */
export async function allocateFreeSlug(em: EntityManager, candidates: readonly string[], limit = candidates.length): Promise<string | null> {
  const probes: string[] = [];
  for (const candidate of candidates) {
    if (probes.length >= limit) break;
    if (!probes.includes(candidate) && (await isUrlKeyFree(em, candidate))) probes.push(candidate);
  }
  if (probes.length === 0) return null;
  await lockProductKeys(em, probes);
  for (const candidate of probes) {
    if (!(await isUrlKeyFree(em, candidate))) continue;
    // Issue #3088 — it names the new product now, not the one that had it before.
    await claimFormerProductSlug(em, candidate);
    return candidate;
  }
  return null;
}

// --- Pure helpers --------------------------------------------------------------------

export interface KeyRowLike {
  salesChannelId: string;
  languageCode: string | null;
  key: string;
}

/** P's effective key at (C, L): its C×L row → its C row → the slug (§1). */
export function effectiveKeyAt(rows: readonly KeyRowLike[], slug: string, channelId: string, languageCode: string): string {
  const cl = rows.find((row) => row.salesChannelId === channelId && row.languageCode != null && sameLanguage(row.languageCode, languageCode));
  if (cl) return cl.key;
  const c = rows.find((row) => row.salesChannelId === channelId && row.languageCode == null);
  return c?.key ?? slug;
}

/** P's keys in channel C (§1): every row of C (orphans included), plus the slug where some language of C uses it. */
export function keysInChannel(rows: readonly KeyRowLike[], slug: string, channel: ScopeChannel | undefined, channelId: string): Set<string> {
  const keys = new Set(rows.filter((row) => row.salesChannelId === channelId).map((row) => row.key));
  if (channel && channel.languages.some((languageCode) => effectiveKeyAt(rows, slug, channelId, languageCode) === slug)) keys.add(slug);
  return keys;
}

/**
 * The keys some language of C **uses**: P's effective keys there. Narrower than {@link keysInChannel}:
 * a Channel key every language overrides is still P's key — it stays taken — but no page answers
 * at it. Without the channel record (P is not on C) nothing tells which are used, so all count.
 */
export function usedKeysInChannel(rows: readonly KeyRowLike[], slug: string, channel: ScopeChannel | undefined, channelId: string): Set<string> {
  if (!channel) return keysInChannel(rows, slug, channel, channelId);
  return new Set(channel.languages.map((languageCode) => effectiveKeyAt(rows, slug, channelId, languageCode)));
}

/**
 * The (language, key) pairs of C that need a redirect after a write: the keys C used before and no
 * longer uses. A key of one language leads on in the languages that used it. The Channel key and the
 * slug name the product in every language, so they lead on in all of them — also in a language
 * that got its own key by an earlier write, while another still used the shared one (issue #3267).
 */
export function formerKeysInChannel(
  before: { rows: readonly KeyRowLike[]; slug: string },
  after: { rows: readonly KeyRowLike[]; slug: string },
  channel: ScopeChannel,
  channelId: string,
): Array<{ languageCode: string; key: string }> {
  const used = usedKeysInChannel(after.rows, after.slug, channel, channelId);
  const shared = new Set([before.slug, ...before.rows.filter((row) => row.salesChannelId === channelId && row.languageCode == null).map((row) => row.key)]);
  const out: Array<{ languageCode: string; key: string }> = [];
  for (const key of usedKeysInChannel(before.rows, before.slug, channel, channelId)) {
    if (used.has(key)) continue;
    for (const languageCode of channel.languages) {
      if (shared.has(key) || effectiveKeyAt(before.rows, before.slug, channelId, languageCode) === key) out.push({ languageCode, key });
    }
  }
  return out;
}

const display = (product: Pick<Product, 'name' | 'sku'>): string => (product.name?.trim() ? product.name : product.sku);

/** A residual constraint violation is a taken key — never a 500, never the constraint's name. */
function isKeyViolation(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code;
  return code === '23P01' || code === '23505';
}

const keyRowsOf = (rows: readonly ProductUrlKey[]): KeyRowLike[] =>
  rows.map(toProductUrlKeyRow).map(({ salesChannelId, languageCode, key }) => ({ salesChannelId, languageCode, key }));

const keyList = (list: readonly KeyRowLike[]): KeyList =>
  list
    .map((row) => ({ channelId: row.salesChannelId, languageCode: row.languageCode, key: row.key }))
    .sort((a, b) => a.channelId.localeCompare(b.channelId) || (a.languageCode ?? '').localeCompare(b.languageCode ?? ''));

function urlKeysUpdatedEvent(
  productId: string,
): CommandEvent<{ eventId: string; occurredAt: string; productId: string; changedFields: string[] }> {
  return {
    eventName: 'product.updated.v1',
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), productId, changedFields: ['urlKeys'] },
  };
}

interface Conflict {
  holderId: string;
  key: string;
  channelId: string | null;
  languageCode: string | null;
  kind: 'current' | 'redirect';
}

// --- The service ---------------------------------------------------------------------

export class UrlKeyService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly membership: Pick<SalesChannelMembershipPort, 'listChannelsForEntity' | 'entityIdsInChannelSubquery'>,
    private readonly commandBus?: CommandBus,
    /** Whether `seo` is effectively present: it decides whether redirects are listed (Q-C). Writes never ask. */
    private readonly seoPresent: () => boolean = () => effectiveState.isPresent('seo'),
    /** Spec 202 T070 (FR-093) — the governed channels, presence-probed by the wiring; absent = none. */
    private readonly governedChannels?: GovernedChannelsSource,
  ) {}

  /**
   * §3 — the one key write. On the caller's `em`, inside the caller's transaction: locks, checks
   * and writes. A taken key throws (`interactive`) or is reported and skipped (`integration`);
   * every other refusal (`SCOPE_INVALID`, the grammar) throws in both modes.
   */
  async lockAndCheck(
    em: EntityManager,
    productId: string,
    writes: readonly UrlKeyWrite[],
    options: UrlKeyCheckOptions,
  ): Promise<UrlKeySideEffects> {
    // command-coverage-ignore: runs only on the caller's Command `em` (the scoped-values save,
    // PUT …/url-keys, the import and connector Commands).
    const product = await em.findOne(Product, { id: productId });
    if (!product || product.deletedAt) throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    // Read ahead of the locks: it is another module's read, on a connection of its own.
    const governed = this.governedChannels ? await this.governedChannels() : [];
    // Before the memberships are read: a join of this product, or a large one of the channel, has
    // either committed or waits. A Global key counts on every channel the product joins.
    const written = writes.flatMap((write) => (write.scope.level === 'global' ? [] : [write.scope.channelId])).filter(isUuidShape);
    const global = writes.some((write) => write.scope.level === 'global');
    const all = global ? await em.find(SalesChannel, {}, { fields: ['id'], disableIdentityMap: true }) : [];
    await lockChannelKeys(em, [...written, ...all.map(({ id }) => id)], 'shared');
    await lockProducts(em, [productId]);
    // In turn, not `Promise.all`: `em` holds one pg client for the transaction (issue #1634).
    const members = await this.membership.listChannelsForEntity('product', productId, { em: em.fork({ keepTransactionContext: true }) });
    const ownRows = await em.find(ProductUrlKey, { productId });
    const ownRedirects = await em.find(ProductUrlRedirect, { productId });
    // Spec 202 T070 (FR-093) — a governed channel the product is not on yet takes a key too
    // (stored pending admission; the write adds no membership).
    const pending = await pendingChannelsFor(async () => governed, members);
    const channels = new Map<string, ScopeChannel>([
      ...pending.map((channel) => [channel.id, channel] as const),
      ...members.map((channel) => [channel.id, toScopeChannel(channel)] as const),
    ]);
    // Issue #3268 — a key may be set on any channel before the product joins it, or after it left.
    // Only the keys set there are the product's: its Global key counts once it is a member.
    const away = new Map<string, ScopeChannel>();
    const awayIds = written.filter((id) => !channels.has(id));
    if (awayIds.length > 0) {
      for (const channel of await em.find(SalesChannel, { id: { $in: awayIds } }, { disableIdentityMap: true })) away.set(channel.id, toScopeChannel(channel));
    }
    const confirm = new Set(options.mode === 'interactive' ? (options.confirmTakeover ?? []).map(normaliseUrlKey) : []);

    // The planned state: own rows and slug after every write; languages in the channel's spelling.
    const slugBefore = product.slug;
    const beforeRows = keyRowsOf(ownRows);
    const rows: KeyRowLike[] = keyRowsOf(ownRows);
    let slug = slugBefore;
    for (const write of writes) {
      const key = write.op.op === 'set' ? normaliseUrlKey(write.op.key) : null;
      if (key !== null && !productSlugSchema.safeParse(key).success) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A URL key must be lower-case words joined by hyphens.', { field: 'urlKey' });
      }
      if (write.scope.level === 'global') {
        if (key === null) {
          throw new HttpError(422, ERROR_CODES.SCOPED_VALUE_INVALID, 'The Global URL key cannot inherit.', {
            fields: [{ field: 'urlKey', scope: write.scope, reason: 'inherit_at_global' }],
          });
        }
        slug = key;
        continue;
      }
      const channelId = write.scope.channelId;
      const channel = channels.get(channelId) ?? away.get(channelId);
      let languageCode: string | null = null;
      if (write.scope.level === 'channel_language') {
        const wanted = write.scope.languageCode;
        languageCode = channel?.languages.find((code) => sameLanguage(code, wanted)) ?? wanted;
      }
      const index = rows.findIndex(
        (row) =>
          row.salesChannelId === channelId &&
          (languageCode === null ? row.languageCode === null : row.languageCode !== null && sameLanguage(row.languageCode, languageCode)),
      );
      if (key === null) {
        // Removing an own key is always allowed, an orphan's included (163 FR-015).
        if (index !== -1) rows.splice(index, 1);
        continue;
      }
      const offered = channel !== undefined && (languageCode === null || channel.languages.some((code) => sameLanguage(code, languageCode)));
      if (!offered) {
        throw new HttpError(
          422,
          ERROR_CODES.SCOPE_INVALID,
          channel ? 'The sales channel does not offer this language.' : 'This sales channel does not exist.',
          { channelId, ...(languageCode ? { languageCode } : {}), reason: channel ? 'language_not_offered' : 'not_a_member' },
        );
      }
      if (index !== -1) rows[index] = { ...rows[index]!, key };
      else rows.push({ salesChannelId: channelId, languageCode, key });
    }

    // Lock every key the write touches: both slugs, every outgoing and newly effective key, every new row key.
    const touched = new Set<string>([slugBefore, slug, ...rows.map((row) => row.key)]);
    for (const [channelId, channel] of channels) {
      for (const languageCode of channel.languages) {
        touched.add(effectiveKeyAt(beforeRows, slugBefore, channelId, languageCode));
        touched.add(effectiveKeyAt(rows, slug, channelId, languageCode));
      }
    }
    await lockProductKeys(em, [...touched]);

    // Under the locks: the keys P newly holds — the slug anywhere, and per channel every key it did not hold there.
    const conflicts: Conflict[] = [];
    if (slug !== slugBefore) {
      for (const holder of await this.#slugConflicts(em, productId, slug)) conflicts.push({ ...holder, key: slug });
    }
    for (const [channelId, channel] of channels) {
      const held = keysInChannel(beforeRows, slugBefore, channel, channelId);
      const claimed = [...keysInChannel(rows, slug, channel, channelId)].filter((key) => !held.has(key));
      conflicts.push(...(await this.#channelConflicts(em, productId, channel, claimed)));
    }
    for (const [channelId, channel] of away) {
      const held = keysInChannel(beforeRows, slugBefore, undefined, channelId);
      const claimed = [...keysInChannel(rows, slug, undefined, channelId)].filter((key) => !held.has(key));
      conflicts.push(...(await this.#channelConflicts(em, productId, channel, claimed)));
    }

    if (options.mode === 'integration' && conflicts.length > 0) {
      const blocked = new Set(conflicts.map((conflict) => conflict.key));
      const kept = writes.filter((write) => !(write.op.op === 'set' && blocked.has(normaliseUrlKey(write.op.key))));
      const issues = conflicts.map((conflict) => ({
        channelId: conflict.channelId,
        languageCode: conflict.languageCode,
        key: conflict.key,
        heldByProductId: conflict.holderId,
        kind: conflict.kind,
      }));
      if (kept.length === writes.length) {
        // The conflict comes from a key that only becomes effective (an `inherit`): nothing is written.
        const keys = keyList(beforeRows);
        return { changed: false, before: { slug: slugBefore, keys, redirectsDeleted: [] }, after: { slug: slugBefore, keys, redirectsInserted: [] }, issues };
      }
      const retried = await this.lockAndCheck(em, productId, kept, options);
      return { ...retried, issues: [...issues, ...retried.issues] };
    }
    // Spec 202 (FR-082, owner ruling 2026-11-26) — to an operator who cannot see it, a key a hidden
    // product's redirect holds is simply taken: answered with the current holders, never offered
    // (or, confirmed, given) as a takeover, and named by key and channel only.
    const redirectHolders = [...new Set(conflicts.filter((conflict) => conflict.kind === 'redirect').map((conflict) => conflict.holderId))];
    const hiddenRedirectHolders =
      redirectHolders.length > 0 ? await (options.hidden ?? NO_PRODUCT_HIDDEN)(redirectHolders) : new Set<string>();
    const current = conflicts.filter((conflict) => conflict.kind === 'current' || hiddenRedirectHolders.has(conflict.holderId));
    if (current.length > 0) {
      const names = await this.#names(em, current.map((conflict) => conflict.holderId));
      const hidden = await (options.hidden ?? NO_PRODUCT_HIDDEN)(current.map((conflict) => conflict.holderId));
      const details: UrlKeyTakenDetails = {
        conflicts: current.map((conflict) => ({
          channelId: conflict.channelId,
          languageCode: conflict.languageCode,
          key: conflict.key,
          ...(hidden.has(conflict.holderId)
            ? {}
            : { heldByProductId: conflict.holderId, heldByProductName: names.get(conflict.holderId) ?? conflict.holderId }),
        })),
      };
      throw new HttpError(409, ERROR_CODES.URL_KEY_TAKEN, 'This URL key is used by another product.', details);
    }
    const redirectConflicts = conflicts.filter((conflict) => conflict.kind === 'redirect' && !hiddenRedirectHolders.has(conflict.holderId));
    const unconfirmed = redirectConflicts.filter((conflict) => !confirm.has(conflict.key));
    if (unconfirmed.length > 0) {
      const names = await this.#names(em, unconfirmed.map((conflict) => conflict.holderId));
      const hidden = await (options.hidden ?? NO_PRODUCT_HIDDEN)(unconfirmed.map((conflict) => conflict.holderId));
      const details: UrlKeyRedirectTakeoverRequiredDetails = {
        takeovers: unconfirmed.map((conflict) => ({
          channelId: conflict.channelId,
          languageCode: conflict.languageCode,
          key: conflict.key,
          ...(hidden.has(conflict.holderId)
            ? {}
            : { losingProductId: conflict.holderId, losingProductName: names.get(conflict.holderId) ?? conflict.holderId }),
        })),
      };
      throw new HttpError(409, ERROR_CODES.URL_KEY_REDIRECT_TAKEOVER_REQUIRED, 'This URL key redirects to another product; confirm to take it over.', details);
    }

    // Apply. Takeovers first: another product's redirects for the confirmed keys go (listed in the audit).
    const deleted: UrlRedirectAuditRow[] = [];
    for (const conflict of redirectConflicts) {
      const lost = await em.find(ProductUrlRedirect, {
        key: conflict.key,
        productId: conflict.holderId,
        ...(conflict.channelId ? { salesChannelId: conflict.channelId } : {}),
      });
      for (const row of lost) {
        if (deleted.some((d) => d.id === row.id)) continue;
        deleted.push({ id: row.id, productId: row.productId, channelId: row.salesChannelId, languageCode: row.languageCode, key: row.key });
        em.remove(row);
      }
    }

    // P's redirects: for every key a channel used and no longer uses ({@link formerKeysInChannel}).
    const inserted: UrlRedirectAuditRow[] = [];
    const live = [...ownRedirects];
    // On a channel the product is not on, only a key that was set there leaves one: nothing tells
    // whether the product was ever on it, and an old address lost is worse than a spare one.
    const former = [...channels, ...away].flatMap(([channelId, channel]) => {
      const member = !away.has(channelId);
      return formerKeysInChannel(
        { rows: beforeRows, slug: member ? slugBefore : '' },
        { rows, slug: member ? slug : '' },
        channel,
        channelId,
      )
        .filter(({ key }) => key !== '')
        .map((entry) => ({ channelId, ...entry }));
    });
    // Another product may hold the text there, for a language the channel does not offer now: a join does
    // not count such a key (issue #3268). It stays that product's, so no redirect takes it. A deleted
    // product's keys are released and never come back.
    const heldRows =
      former.length === 0
        ? []
        : await em.execute<Array<{ channel_id: string; key: string }>>(
            `select k.sales_channel_id::text as channel_id, k.key from product_url_keys k join products p on p.id = k.product_id
              where p.deleted_at is null and k.product_id <> ? and k.sales_channel_id = any(?::uuid[]) and k.key = any(array[?]::text[])`,
            [productId, uuidArrayLiteral([...new Set(former.map(({ channelId }) => channelId))]), [...new Set(former.map(({ key }) => key))]],
          );
    const heldThere = new Set(heldRows.map((row) => `${row.channel_id} ${row.key}`));
    for (const { channelId, languageCode, key } of former) {
      {
        if (heldThere.has(`${channelId} ${key}`)) continue;
        if (live.some((row) => row.salesChannelId === channelId && sameLanguage(row.languageCode, languageCode) && row.key === key)) continue;
        const row = em.create(ProductUrlRedirect, { id: randomUUID(), productId, salesChannelId: channelId, languageCode, key, createdAt: new Date() });
        em.persist(row);
        live.push(row);
        inserted.push({ id: row.id, productId, channelId, languageCode, key });
      }
    }
    // No self-redirect (§2.3): a redirect of P whose key a language of its channel uses goes.
    for (const row of [...live]) {
      if (!usedKeysInChannel(rows, slug, channels.get(row.salesChannelId), row.salesChannelId).has(row.key)) continue;
      em.remove(row);
      live.splice(live.indexOf(row), 1);
      const fresh = inserted.findIndex((i) => i.id === row.id);
      if (fresh !== -1) inserted.splice(fresh, 1);
      else deleted.push({ id: row.id, productId, channelId: row.salesChannelId, languageCode: row.languageCode, key: row.key });
    }
    // The cap per (product, channel): the oldest beyond it go, listed in the audit.
    for (const channelId of new Set(live.map((row) => row.salesChannelId))) {
      const list = live
        .filter((row) => row.salesChannelId === channelId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
      for (const row of list.slice(URL_REDIRECTS_PER_CHANNEL_MAX)) {
        em.remove(row);
        deleted.push({ id: row.id, productId, channelId, languageCode: row.languageCode, key: row.key });
      }
    }

    // The key rows and the slug.
    for (const row of ownRows) {
      const next = rows.find((r) => r.salesChannelId === row.salesChannelId && sameLanguage(r.languageCode, row.languageCode ?? null));
      if (!next) em.remove(row);
      else if (next.key !== row.key) {
        row.key = next.key;
        row.updatedAt = new Date();
        em.persist(row);
      }
    }
    for (const next of rows) {
      if (ownRows.some((row) => row.salesChannelId === next.salesChannelId && sameLanguage(row.languageCode ?? null, next.languageCode))) continue;
      em.persist(em.create(ProductUrlKey, { id: randomUUID(), productId, salesChannelId: next.salesChannelId, languageCode: next.languageCode, key: next.key }));
    }
    if (slug !== slugBefore) product.slug = slug;
    try {
      await em.flush();
    } catch (err) {
      if (isKeyViolation(err)) throw new HttpError(409, ERROR_CODES.URL_KEY_TAKEN, 'This URL key is used by another product.', { conflicts: [] });
      throw err;
    }
    // Issue #3088 — what stored the product by its slug finds it by the earlier one too.
    if (slug !== slugBefore) await moveFormerProductSlug(em, productId, slugBefore, slug);
    const changed =
      slug !== slugBefore || JSON.stringify(keyList(beforeRows)) !== JSON.stringify(keyList(rows)) || inserted.length > 0 || deleted.length > 0;
    return {
      changed,
      before: { slug: slugBefore, keys: keyList(beforeRows), redirectsDeleted: deleted },
      after: { slug, keys: keyList(rows), redirectsInserted: inserted },
      issues: [],
    };
  }

  /** §2.2 — another product holding `key` as its slug, a row key (any channel) or a redirect. */
  async #slugConflicts(em: EntityManager, productId: string, key: string): Promise<Array<Omit<Conflict, 'key'>>> {
    const rows = await em.execute<Array<{ product_id: string; channel_id: string | null; language_code: string | null; kind: 'current' | 'redirect' }>>(
      `select id::text as product_id, null::text as channel_id, null::text as language_code, 'current' as kind from products where slug = ? and id <> ?
       union all
       select k.product_id::text, k.sales_channel_id::text, k.language_code, 'current' from product_url_keys k
         join products p on p.id = k.product_id where k.key = ? and k.product_id <> ? and p.deleted_at is null
       union all
       select r.product_id::text, r.sales_channel_id::text, r.language_code, 'redirect' from product_url_redirects r where r.key = ? and r.product_id <> ?`,
      [key, productId, key, productId, key, productId],
    );
    return rows.map((row) => ({ holderId: row.product_id, channelId: row.channel_id, languageCode: row.language_code, kind: row.kind }));
  }

  /** §3 — which of `keys`, claimed by P in channel C, another product has there ({@link channelConflicts}). */
  async #channelConflicts(em: EntityManager, productId: string, channel: ScopeChannel, keys: readonly string[]): Promise<Conflict[]> {
    if (keys.length === 0) return [];
    const found = await channelConflicts(em, this.membership, channel, {
      sql: `select ?::uuid as product_id, t.key, null::text as language_code from unnest(array[?]::text[]) as t(key)`,
      params: [productId, keys],
    });
    return found.map((row) => ({ holderId: row.holder_id, key: row.key, channelId: channel.id, languageCode: row.language_code, kind: row.kind }));
  }

  /**
   * The locks of products that join several channels in one transaction, ahead of
   * {@link joinRefusals} for each of them: every channel, then every product, then every key.
   */
  async lockJoins(em: EntityManager, channelIds: readonly string[], productIds: readonly string[]): Promise<void> {
    const oneByOne = productIds.length <= JOIN_KEY_LOCKS_MAX;
    await lockChannelKeys(em, channelIds, oneByOne ? 'shared' : 'alone');
    if (!oneByOne) return;
    await lockProducts(em, productIds);
    const keys: string[] = [];
    for (const record of await em.find(SalesChannel, { id: { $in: [...channelIds] } }, { disableIdentityMap: true })) {
      keys.push(...(await this.#keysOf(em, joinClaims(toScopeChannel(record), productIds))));
    }
    await lockProductKeys(em, keys);
  }

  async #keysOf(em: EntityManager, claims: { sql: string; params: unknown[] }): Promise<string[]> {
    const rows = await em.execute<Array<{ key: string }>>(`select distinct c.key from (${claims.sql}) c`, claims.params);
    return rows.map(({ key }) => key);
  }

  /**
   * Issue #3268 — the products that cannot join channel C, because a key they would have there is
   * another product's: `catalog`'s membership admission check. One statement for the whole batch, on
   * the transaction that adds the memberships, under the locks this file's head describes.
   *
   * Only a key that can open on C counts, so not one stored for a language C no longer offers. The
   * key for the whole channel counts also while every language has its own: taking one of those away
   * opens it again, and that write asks nobody.
   */
  async joinRefusals(
    em: EntityManager,
    request: { channelId: string; productIds: readonly string[]; movedToDefault?: boolean | undefined },
    /** The products hidden from whoever reads the refusals: such a holder is not named. */
    hiddenProducts: HiddenProducts = NO_PRODUCT_HIDDEN,
  ): Promise<MembershipAdmissionRefusal[]> {
    const oneByOne = request.productIds.length <= JOIN_KEY_LOCKS_MAX;
    await lockChannelKeys(em, [request.channelId], oneByOne ? 'shared' : 'alone');
    if (oneByOne) await lockProducts(em, request.productIds);
    const record = await em.findOne(SalesChannel, { id: request.channelId }, { disableIdentityMap: true });
    if (!record) return [];
    const channel = toScopeChannel(record);
    const claims = joinClaims(channel, request.productIds);
    if (oneByOne) await lockProductKeys(em, await this.#keysOf(em, claims));
    const found = await channelConflicts(em, this.membership, channel, claims, { offeredOnly: true });
    if (found.length === 0) return [];
    const holders = [...new Set(found.map((row) => row.holder_id))];
    const named = [...new Set([...holders, ...found.map((row) => row.product_id)])];
    const names = await this.#names(em, named);
    const hidden = await hiddenProducts(named);
    const byProduct = new Map<string, typeof found>();
    for (const row of found) byProduct.set(row.product_id, [...(byProduct.get(row.product_id) ?? []), row]);
    return [...byProduct].map(([entityId, rows]) => {
      // A page that opens today says more than a former address, so it is the one the sentence names.
      const first = rows.find((row) => row.kind === 'current') ?? rows[0]!;
      const product = hidden.has(first.holder_id) ? undefined : (names.get(first.holder_id) ?? first.holder_id);
      const former = first.kind === 'redirect' && product !== undefined;
      const language = first.claim_language ?? channel.languages.join(', ');
      const details: UrlKeyTakenDetails = {
        code: `${request.movedToDefault ? 'moves_to_default' : 'joins_channel'}${product === undefined ? '_hidden' : former ? '_former' : ''}`,
        key: first.key,
        language,
        channel: record.code,
        ...(product === undefined ? {} : { product }),
        conflicts: rows.map((row) => ({
          channelId: channel.id,
          languageCode: row.language_code,
          key: row.key,
          kind: row.kind,
          claimLanguageCode: row.claim_language,
          ...(hidden.has(row.holder_id) ? {} : { heldByProductId: row.holder_id, heldByProductName: names.get(row.holder_id) ?? row.holder_id }),
        })),
      };
      const holder = product === undefined ? 'another product' : `"${product}"`;
      return {
        entityId,
        ...(hidden.has(entityId) ? {} : { entityName: names.get(entityId) ?? entityId }),
        code: ERROR_CODES.URL_KEY_TAKEN,
        message:
          `The product's URL key "${first.key}" (${language}) is ${former ? 'a former address of' : 'already used by'} ${holder} on the sales channel "${record.code}". ` +
          (request.movedToDefault
            ? 'The product is on no other sales channel, so it would move to that one. Give it its own URL key on that channel, then repeat the removal.'
            : 'Give this product its own URL key on that channel first, then add it.') +
          (former ? ' The URL key editor can also take the former address over.' : ''),
        details,
      };
    });
  }

  /**
   * Issue #3268 — the languages of channel C changed, in C's own transaction. A key a product did not
   * use there may be used now: another product's refuses the change, with their number and the first
   * few. Otherwise the redirects follow: one whose key a language uses goes, so that key answers for
   * that language and only for now elsewhere; a Channel or Global key that only a removed language
   * used leads to the product in every language that is left. With a new language a key in use also
   * takes the place of another product's redirect: one kept for that language, which a join did not
   * count while it was not offered, or one at a key the language begins to use. Three statements
   * whatever the assortment; nothing here loads a product.
   */
  async followChannelLanguages(
    em: EntityManager,
    run: <T>(child: Command<T>) => Promise<T>,
    change: SalesChannelUpdateHookData,
    hiddenProducts: HiddenProducts = NO_PRODUCT_HIDDEN,
  ): Promise<void> {
    const record = await em.findOne(SalesChannel, { id: change.channelId });
    if (!record) return;
    const after = toScopeChannel(record);
    const before = toScopeChannel({ id: record.id, ...change.before });
    const added = after.languages.filter((code) => !before.languages.some((was) => sameLanguage(was, code)));
    const removed = before.languages.filter((was) => !after.languages.some((code) => sameLanguage(was, code)));
    if (added.length === 0 && removed.length === 0) return;
    await lockChannelKeys(em, [after.id], 'alone');
    if (added.length > 0) await this.#refuseSharedAddresses(em, before, after, added, hiddenProducts);
    await run(this.#followLanguagesCommand(before, after, added.length > 0));
  }

  /**
   * Refuses the new languages when a key a product would begin to use there is another product's: its
   * Global key, or one stored for that language, which a join does not count while it is not offered.
   */
  async #refuseSharedAddresses(
    em: EntityManager,
    before: ScopeChannel,
    after: ScopeChannel,
    added: readonly string[],
    hiddenProducts: HiddenProducts,
  ): Promise<void> {
    const members = this.membership.entityIdsInChannelSubquery(after.id, 'product');
    const was = keysUsedByMembers('was_used', before, members);
    const now = keysUsedByMembers('now_used', after, members);
    const claims = {
      sql: `with ${was.sql}, ${now.sql}
            select distinct n.id as product_id, n.key, case when n.shared and n.global then null else 'own' end as language_code from now_used n
             where not exists (select 1 from was_used w where w.id = n.id and w.key = n.key)`,
      params: [...was.params, ...now.params],
    };
    // Another product's redirect gives way instead ({@link #followLanguagesCommand}).
    const found = await channelConflicts(em, this.membership, after, claims, { offeredOnly: true, currentOnly: true });
    if (found.length === 0) return;
    // Two key rows of a channel never share a text, so one of the two products uses its Global key.
    // That one is named first: a key for the whole channel sets it apart.
    const byProduct = new Map(
      found
        .map((row) => (row.claim_language === 'own' ? { ...row, product_id: row.holder_id, holder_id: row.product_id } : row))
        .map((row) => [row.product_id, row]),
    );
    const first = [...byProduct.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, CHANNEL_LANGUAGE_CONFLICTS_MAX);
    const ids = first.flatMap((row) => [row.product_id, row.holder_id]);
    const names = await this.#names(em, ids);
    const hidden = await hiddenProducts([...new Set(ids)]);
    const named = (id: string) => (hidden.has(id) ? undefined : (names.get(id) ?? id));
    const details: ChannelLanguageUrlKeyConflictsDetails = {
      total: byProduct.size,
      languages: added.join(', '),
      examples: first.slice(0, CHANNEL_LANGUAGE_CONFLICTS_NAMED).map((row) => (named(row.product_id) === undefined ? row.key : `${named(row.product_id)} (${row.key})`)).join(', '),
      conflicts: first.map((row) => ({
        key: row.key,
        ...(hidden.has(row.product_id) ? {} : { productId: row.product_id, productName: named(row.product_id)! }),
        ...(hidden.has(row.holder_id) ? {} : { heldByProductId: row.holder_id, heldByProductName: named(row.holder_id)! }),
      })),
    };
    throw new HttpError(
      409,
      ERROR_CODES.CHANNEL_LANGUAGE_URL_KEY_CONFLICTS,
      `The sales channel cannot offer ${details.languages} yet: ${details.total} of its products would then share a URL key with another product there, for example ${details.examples}. ` +
        'First give them their own URL key for the whole channel, not for one language.',
      details,
    );
  }

  #followLanguagesCommand(before: ScopeChannel, after: ScopeChannel, takesOver: boolean): Command<void> {
    return {
      action: 'sales_channel.product_url_redirects.follow_languages',
      objectType: 'sales_channel',
      objectId: after.id,
      run: async ({ em }) => {
        const members = this.membership.entityIdsInChannelSubquery(after.id, 'product');
        const now = keysUsedByMembers('now_used', after, members);
        const offered = offeredLanguage('r', after);
        const deleted = await em.execute<Array<UrlRedirectRow & { taken: boolean }>>(
          `with ${now.sql}
           delete from product_url_redirects r using (select distinct id, key from now_used) u
            where r.sales_channel_id = ? and r.key = u.key and (r.product_id = u.id${takesOver ? ` or ${offered.sql}` : ''})
          returning r.id::text as id, r.product_id::text as product_id, r.language_code, r.key, r.product_id <> u.id as taken`,
          [...now.params, after.id, ...(takesOver ? offered.params : [])],
        );
        // The key several languages share is lost when one that is gone used it and none that is left does.
        const was = keysUsedByMembers('was_used', before, members);
        const inserted = await em.execute<UrlRedirectRow[]>(
          `with ${was.sql}, ${now.sql},
             lost as (
               select distinct w.id, w.key from was_used w
                where w.shared and not exists (select 1 from now_used n where n.id = w.id and n.key = w.key)
             )
           insert into product_url_redirects (id, product_id, sales_channel_id, language_code, key, created_at)
           select gen_random_uuid(), lost.id, ?, l.code, lost.key, now()
             from lost cross join unnest(array[?]::text[]) as l(code)
            where not exists (select 1 from product_url_keys k join products p on p.id = k.product_id
                               where k.sales_channel_id = ? and k.key = lost.key and k.product_id <> lost.id and p.deleted_at is null)
           on conflict do nothing
           returning id::text as id, product_id::text as product_id, language_code, key`,
          [...was.params, ...now.params, after.id, [...after.languages], after.id],
        );
        // The cap per (product, channel), as a key write keeps it: the oldest beyond it go.
        const dropped =
          inserted.length === 0
            ? []
            : await em.execute<UrlRedirectRow[]>(
                `delete from product_url_redirects where id in (
                   select id from (
                     select id, row_number() over (partition by product_id order by created_at desc, id desc) as n
                       from product_url_redirects where sales_channel_id = ? and product_id = any(?::uuid[])
                   ) ranked where n > ?)
                 returning id::text as id, product_id::text as product_id, language_code, key`,
                [after.id, uuidArrayLiteral([...new Set(inserted.map((row) => row.product_id))]), URL_REDIRECTS_PER_CHANNEL_MAX],
              );
        const removed = [...deleted, ...dropped];
        const listed = (rows: readonly UrlRedirectRow[]) =>
          rows.slice(0, AUDITED_REDIRECTS_MAX).map((row) => ({ id: row.id, productId: row.product_id, languageCode: row.language_code, key: row.key }));
        return {
          result: undefined,
          before: {
            languages: before.languages,
            redirectsDeletedCount: removed.length,
            // Those that led to another product than the one whose key took their place.
            redirectsTakenFromOthersCount: deleted.filter((row) => row.taken).length,
            redirectsDeleted: listed(removed),
          },
          after: { languages: after.languages, redirectsInsertedCount: inserted.length, redirectsInserted: listed(inserted) },
        };
      },
    };
  }

  async #names(em: EntityManager, ids: readonly string[]): Promise<Map<string, string>> {
    const products = await em.find(Product, { id: { $in: [...new Set(ids)] } }, { fields: ['id', 'name', 'sku'] });
    return new Map(products.map((product) => [product.id, display(product)]));
  }

  /**
   * A free slug for a **new** product (create, duplicate): the free-looking candidates are locked
   * together in sorted order — the order every key writer locks in — and re-checked under the
   * locks in the given order; the first still free wins. `null` = none is free.
   */
  allocateSlug(em: EntityManager, candidates: readonly string[]): Promise<string | null> {
    return allocateFreeSlug(em, candidates);
  }

  /** `GET /admin/catalog/products/:id/url-keys` (§5). */
  async read(productId: string): Promise<ProductUrlKeysResponse['data']> {
    if (!isUuidShape(productId)) throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    const em = this.emFactory();
    const product = await em.findOne(Product, { id: productId, deletedAt: null });
    if (!product) throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    const [members, rows, redirects] = await Promise.all([
      this.membership.listChannelsForEntity('product', productId),
      findProductUrlKeys(em, { productId }),
      em.find(ProductUrlRedirect, { productId }),
    ]);
    const memberById = new Map(members.map((channel) => [channel.id, channel]));
    const effective: ProductUrlKeysResponse['data']['effective'] = [];
    for (const channel of [...members].sort((a, b) => a.code.localeCompare(b.code))) {
      for (const languageCode of toScopeChannel(channel).languages) {
        const key = effectiveKeyAt(rows, product.slug, channel.id, languageCode);
        const cl = rows.find((row) => row.salesChannelId === channel.id && row.languageCode != null && sameLanguage(row.languageCode, languageCode));
        const c = rows.find((row) => row.salesChannelId === channel.id && row.languageCode == null);
        effective.push({
          channelId: channel.id,
          languageCode,
          key,
          source: cl ? 'channel_language' : c ? 'channel' : 'global',
          url: productPath({ key, languageCode, channel: channelUrlFactsOf(channel) }),
        });
      }
    }
    return {
      globalKey: product.slug,
      channelKeys: keyList(rows).map((row) => {
        const channel = memberById.get(row.channelId);
        return {
          ...row,
          orphaned:
            !channel ||
            (row.languageCode !== null && !toScopeChannel(channel).languages.some((code) => sameLanguage(code, row.languageCode))),
        };
      }),
      effective,
      // Q-C: the redirect list is `seo`'s surface — omitted while it is off; the rows stay and keep reserving.
      ...(this.seoPresent()
        ? {
            redirects: redirects
              .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.key.localeCompare(b.key))
              .map((row) => ({
                id: row.id,
                channelId: row.salesChannelId,
                languageCode: row.languageCode,
                key: row.key,
                createdAt: row.createdAt.toISOString(),
              })),
          }
        : {}),
    };
  }

  /** `PUT /admin/catalog/products/:id/url-keys` (API; §3) — interactive, takeover by confirmation. */
  async update(
    productId: string,
    request: PutProductUrlKeysRequest,
    /** Spec 202 (FR-082) — the products hidden from the operator, left unnamed in a refusal. */
    hidden: HiddenProducts,
  ): Promise<ProductUrlKeysResponse['data']> {
    if (!isUuidShape(productId)) throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    const writes: UrlKeyWrite[] = [];
    if (request.globalKey !== undefined) writes.push({ scope: { level: 'global' }, op: { op: 'set', key: request.globalKey } });
    for (const entry of request.channelKeys ?? []) {
      const scope: ScopeRef = entry.languageCode
        ? { level: 'channel_language', channelId: entry.channelId, languageCode: entry.languageCode }
        : { level: 'channel', channelId: entry.channelId };
      writes.push({ scope, op: typeof entry.key === 'string' ? { op: 'set', key: entry.key } : { op: 'inherit' } });
    }
    await this.#runWrite(this.#writeCommand(productId, writes, { mode: 'interactive', confirmTakeover: request.confirmTakeover ?? [], hidden }));
    return this.read(productId);
  }

  /**
   * An integration's keys (CSV, connector; §3): a taken key is not written and comes back as an
   * issue naming the holder; a redirect is never taken over. One Command per call.
   */
  async importKeys(productId: string, writes: readonly ProductUrlKeyWrite[], source: string): Promise<UrlKeyWriteOutcome[]> {
    if (!isUuidShape(productId)) throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    if (writes.length === 0) return [];
    const keyWrites: UrlKeyWrite[] = writes.map((write) => {
      const scope: ScopeRef =
        write.channelId === null
          ? { level: 'global' }
          : write.languageCode
            ? { level: 'channel_language', channelId: write.channelId, languageCode: write.languageCode }
            : { level: 'channel', channelId: write.channelId };
      return { scope, op: write.key === null ? { op: 'inherit' } : { op: 'set', key: write.key } };
    });
    const effects = await this.#runWrite(this.#writeCommand(productId, keyWrites, { mode: 'integration' }, source));
    return writes.map((write) => {
      const issue = effects.issues.find((i) => write.key !== null && i.key === normaliseUrlKey(write.key));
      return issue ? { written: false as const, issue } : { written: true as const };
    });
  }

  /** `DELETE /admin/catalog/products/:id/url-redirects/:redirectId` (Command `product.url_redirect.delete`). */
  async deleteRedirect(productId: string, redirectId: string): Promise<void> {
    if (!isUuidShape(productId) || !isUuidShape(redirectId)) {
      throw new HttpError(404, ERROR_CODES.URL_REDIRECT_NOT_FOUND, 'Redirect not found.', { redirectId });
    }
    await this.#run<{ id: string }>({
      action: 'product.url_redirect.delete',
      objectType: 'product',
      objectId: productId,
      run: async ({ em }) => {
        if (!isUuidShape(redirectId) || !isUuidShape(productId)) {
          throw new HttpError(404, ERROR_CODES.URL_REDIRECT_NOT_FOUND, 'Redirect not found.', { redirectId });
        }
        const row = await em.findOne(ProductUrlRedirect, { id: redirectId, productId });
        if (!row) throw new HttpError(404, ERROR_CODES.URL_REDIRECT_NOT_FOUND, 'Redirect not found.', { redirectId });
        const before = {
          id: row.id,
          productId: row.productId,
          channelId: row.salesChannelId,
          languageCode: row.languageCode,
          key: row.key,
          createdAt: row.createdAt.toISOString(),
        };
        em.remove(row);
        await em.flush();
        return { result: { id: row.id }, before, after: null };
      },
    });
  }

  #writeCommand(productId: string, writes: readonly UrlKeyWrite[], options: UrlKeyCheckOptions, source?: string): Command<UrlKeySideEffects> {
    return {
      action: 'product.url_keys.update',
      objectType: 'product',
      objectId: productId,
      run: async ({ em }) => {
        // Feature 174 (R7) — a key write is Save-overwritable: it moves the editor's version.
        await bumpScopeVersion(em, productId);
        const effects = await this.lockAndCheck(em, productId, writes, options);
        // A write that changes nothing rolls the version bump back (code review warn).
        if (!effects.changed) throw new UrlKeysNothingChanged(effects);
        return {
          result: effects,
          before: { ...effects.before },
          after: { ...effects.after, changedFields: ['urlKeys'], ...(source ? { source } : {}) },
        };
      },
      event: (effects) => (effects.changed ? urlKeysUpdatedEvent(productId) : undefined),
      // `specs/193-admin-form-extensions/` T110 (D-300.35) — a scoped rule-check-only writer of
      // the product field set: not hookable, read by the platform's field-rule check alone.
      hookData: (effects) => urlKeysHookData(productId, writes, effects),
    };
  }

  /** A key write; one that changes nothing answers its effects with nothing committed. */
  async #runWrite(command: Command<UrlKeySideEffects>): Promise<UrlKeySideEffects> {
    try {
      return await this.#run(command);
    } catch (error) {
      if (error instanceof UrlKeysNothingChanged) return error.effects;
      throw error;
    }
  }

  async #run<T>(command: Command<T>): Promise<T> {
    if (this.commandBus) return this.commandBus.run(command);
    return this.emFactory().transactional(async (em) => {
      const outcome = await command.run({ em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' } });
      return outcome.result;
    });
  }
}

/**
 * The keys a write made, one entry per scope (`ProductUrlKeysHookData`): the normalised key, or
 * `{ inherit: true }` for a removed one. A key an integration's write skipped as taken (an
 * `issues` entry) was not written, so it is not listed.
 */
function urlKeysHookData(productId: string, writes: readonly UrlKeyWrite[], effects: UrlKeySideEffects): ProductUrlKeysHookData {
  const skipped = new Set(effects.issues.map((issue) => issue.key));
  const scopes: ProductScopedValuesHookScope[] = [];
  for (const write of writes) {
    const key = write.op.op === 'set' ? normaliseUrlKey(write.op.key) : null;
    if (key !== null && skipped.has(key)) continue;
    scopes.push({ scope: write.scope, after: { urlKey: key ?? { inherit: true } }, changedFields: ['urlKeys'] });
  }
  return { productId, scopes };
}

/** Thrown inside a key write that changes nothing, so its version bump rolls back. */
class UrlKeysNothingChanged extends Error {
  constructor(readonly effects: UrlKeySideEffects) {
    super('url keys: nothing changed');
  }
}
