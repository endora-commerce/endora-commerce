import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  TRANSLATIONS_CHANGED_EVENT,
  TranslationsChangedSignalSchema,
  type TranslationBundleEntries,
  type TranslationsChangedEventPayload,
  type TranslationsChangedSignal,
} from '@endora-commerce/contracts';
import { enterSystemScope, subscribeWhenReady, type HandshakeAwareSubscriber } from '@endora-commerce/platform/kernel';
import { ChannelDeltaCache, groupOverrideRows, type ChannelOverrideRow } from './channel-delta.js';
import { mergeOverlayOverrides, type OverlayOverrideSource } from './overlay-override-loader.js';
import { StorefrontDeltaCache, type StorefrontOverrideRow } from './storefront-delta.js';
import type { OverrideLayer } from './translation-resolver.js';

/**
 * Spec 206 (FR-050, FR-051, research R8, `plan.md` § Cache design) — the
 * per-process instance snapshot of one language, and the store that keeps it.
 *
 * A snapshot is everything `translate()` needs below the channel layer, held in
 * memory: the owner bundles (layer 1), the overlay override files (layer 3) and
 * the instance override rows (layer 4), each keyed by the namespace as
 * `translation_bundles` stores it (`_i18n`, not the client alias `core`).
 * A warm lookup reads no database.
 *
 * Invalidation:
 *   - the Redis channel {@link TRANSLATIONS_CHANGED_CHANNEL}: a commit in any
 *     process publishes `{ surface, namespace, language, salesChannelId,
 *     revision }`; every process drops what it names and announces
 *     {@link TRANSLATIONS_CHANGED_EVENT} on its EventBus for derived caches.
 *     The same channel carries `{ languages: true }` when the enabled
 *     languages change, which only the writing process's EventBus hears;
 *   - a reconcile (bundles moved) and a module-state change (presence moved):
 *     everything;
 *   - {@link TRANSLATION_SNAPSHOT_TTL_MS} — **only** while the subscriber is
 *     not up, so a healthy process never re-reads without a reason;
 *   - a generation counter, so a fill an invalidation overtook is not kept.
 */

export const TRANSLATIONS_CHANGED_CHANNEL = 'b2b:_i18n:translations-changed';
/** The one namespace of the storefront surface — overlay files name it `storefront.<language>.json`. */
export const STOREFRONT_NAMESPACE = 'storefront';
export { TRANSLATIONS_CHANGED_EVENT };
/** Degraded-mode fallback, `custom-field-definitions-cache.ts`' figure. */
export const TRANSLATION_SNAPSHOT_TTL_MS = 5_000;

export interface TranslationSnapshot {
  readonly language: string;
  /** `max(version)` of the language's bundle rows; `0` when no module ships it. */
  readonly bundleVersion: number;
  /** `translation_override_revision` as the same statement as the instance rows read it. */
  readonly overrideRevision: number;
  readonly bundles: ReadonlyMap<string, TranslationBundleEntries>;
  readonly overlay: ReadonlyMap<string, TranslationBundleEntries>;
  /** namespace → key → the overlay module that wrote the overlay text. */
  readonly overlayOwners: ReadonlyMap<string, Readonly<Record<string, string>>>;
  readonly instance: ReadonlyMap<string, OverrideLayer>;
}

/** What a commit announces — the contracts' `TranslationsChangedSignal`. */
export type TranslationChange = TranslationsChangedSignal;

/** What each process announces on its EventBus — the contracts' payload. */
export type TranslationsChangedEvent = TranslationsChangedEventPayload;

/** Whether a module's keys are served (both presence axes). `_i18n` itself is always present. */
export type NamespacePresence = (moduleId: string) => boolean;

/** The part of an ioredis publisher this store uses; `Redis` satisfies it. */
export interface TranslationChangePublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

/** The part of the shared ioredis subscriber this store uses; `Redis` satisfies it. */
export interface TranslationChangeSubscriber extends HandshakeAwareSubscriber {
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  on(event: 'ready', listener: () => void): unknown;
}

export interface TranslationSnapshotStoreOptions {
  readonly em: () => EntityManager;
  readonly publisher?: TranslationChangePublisher | null;
  readonly emit?: (event: TranslationsChangedEvent) => void;
  readonly isPresent?: NamespacePresence;
  /**
   * Whether `language` is an enabled translation language. One that is not gets
   * an empty snapshot that is neither read nor kept, so an arbitrary language
   * string cannot fill the store.
   */
  readonly isLanguageEnabled?: (language: string) => boolean;
  /** Another process changed the enabled languages: re-read them. */
  readonly onLanguagesChanged?: () => void;
  readonly now?: () => number;
}

interface Entry {
  readonly snapshot: TranslationSnapshot;
  readonly loadedAt: number;
}

export class TranslationSnapshotStore {
  readonly channelDeltas: ChannelDeltaCache;
  /** Spec 206 WP-7 — what the storefront delivery route serves, per language and channel. */
  readonly storefrontDeltas: StorefrontDeltaCache;
  private readonly entries = new Map<string, Entry>();
  /** The fill under way per language, and the generation it started under. */
  private readonly inflight = new Map<string, { generation: number; promise: Promise<TranslationSnapshot> }>();
  private generation = 0;
  private overlaySources: readonly OverlayOverrideSource[] = [];
  /** The overlays that are on, merged; dropped with every invalidation. */
  private overlayMerge: ReturnType<typeof mergeOverlayOverrides> | null = null;
  private subscriber: TranslationChangeSubscriber | null = null;
  private subscribed = false;
  private closed = false;
  /** Tells this process's own messages apart from another's. */
  private readonly origin = randomUUID();
  private readonly now: () => number;

  constructor(private readonly options: TranslationSnapshotStoreOptions) {
    this.now = options.now ?? (() => Date.now());
    this.channelDeltas = new ChannelDeltaCache({
      load: (language, salesChannelId) => this.loadChannelRows(language, salesChannelId),
      maxAgeMs: () => (this.isLive() ? null : TRANSLATION_SNAPSHOT_TTL_MS),
      now: this.now,
    });
    this.storefrontDeltas = new StorefrontDeltaCache({
      load: (language, salesChannelId) => this.loadStorefrontRows(language, salesChannelId),
      overlay: (language) => this.mergedOverlay().entries.get(language)?.get(STOREFRONT_NAMESPACE),
      isLanguageEnabled: (language) => this.options.isLanguageEnabled?.(language) ?? true,
      maxAgeMs: () => (this.isLive() ? null : TRANSLATION_SNAPSHOT_TTL_MS),
      now: this.now,
    });
  }

  /** The instance snapshot of `language`, read on a miss. */
  async get(language: string): Promise<TranslationSnapshot> {
    if (this.options.isLanguageEnabled && !this.options.isLanguageEnabled(language)) return emptySnapshot(language);
    const hit = this.entries.get(language);
    if (hit && (this.isLive() || this.now() - hit.loadedAt < TRANSLATION_SNAPSHOT_TTL_MS)) {
      return hit.snapshot;
    }
    // One fill per language: concurrent lookups after a reset share it. A fill
    // that an invalidation overtook is not joined; the next lookup reads again.
    const running = this.inflight.get(language);
    if (running && running.generation === this.generation) return running.promise;
    const generation = this.generation;
    const promise = this.load(language)
      .then((snapshot) => {
        if (generation === this.generation) this.entries.set(language, { snapshot, loadedAt: this.now() });
        return snapshot;
      })
      .finally(() => {
        if (this.inflight.get(language)?.promise === promise) this.inflight.delete(language);
      });
    this.inflight.set(language, { generation, promise });
    return promise;
  }

  /** Channel overrides of `(language, channel)`; no channel reads nothing. */
  getChannelDelta(language: string, salesChannelId: string | null): Promise<ReadonlyMap<string, OverrideLayer>> {
    return this.channelDeltas.get(language, salesChannelId);
  }

  /** The overlay override files the last reconcile found. */
  setOverlaySources(sources: readonly OverlayOverrideSource[]): void {
    this.overlaySources = sources;
    this.invalidateAll();
  }

  /** The overlay layer of one `(language, namespace)` for the overlays that are on. */
  overlayFor(language: string, namespace: string): TranslationBundleEntries | undefined {
    return this.mergedOverlay().entries.get(language)?.get(namespace);
  }

  /** Who wrote each overlay key of `(language, namespace)`: key → overlay module id. */
  overlayOwnersFor(language: string, namespace: string): Readonly<Record<string, string>> | undefined {
    return this.mergedOverlay().owners.get(language)?.get(namespace);
  }

  /** Drop one language's instance snapshot, or every one. */
  invalidate(language?: string): void {
    this.generation += 1;
    // Presence may have moved, so the overlays that are on may have too.
    this.overlayMerge = null;
    if (language === undefined) this.entries.clear();
    else this.entries.delete(language);
  }

  /**
   * Drop every snapshot and every channel delta, and say so: a derived cache
   * (the palette) cannot see a reconnect, an unreadable message or a reset,
   * so it hears `scope: 'all'` and drops everything too (spec 206, WP-6).
   */
  invalidateAll(): void {
    this.invalidate();
    this.channelDeltas.invalidate();
    this.storefrontDeltas.invalidate();
    this.options.emit?.({ scope: 'all' });
  }

  /**
   * The composition is being disposed: a message or a reconnect that still
   * arrives does nothing. The shared connection outlives this store for a
   * moment, and the EventBus it would announce on is gone.
   */
  close(): void {
    this.closed = true;
  }

  /**
   * After a commit: drop this process's entry and tell every other process.
   * A publish failure is swallowed — the TTL keeps the others eventually right.
   */
  async publishChange(change: TranslationChange): Promise<void> {
    this.apply(change);
    await this.publish({ ...change, origin: this.origin });
  }

  /**
   * After this process saw `languages.changed`: tell the others, whose
   * EventBus never carries it, to re-read their enabled languages.
   */
  async publishLanguagesChanged(): Promise<void> {
    await this.publish({ languages: true, origin: this.origin });
  }

  /** After a reconcile: every process drops everything. */
  async publishReset(): Promise<void> {
    this.invalidateAll();
    await this.publish({ reset: true, origin: this.origin });
  }

  /** Arm the cross-process subscriber on the shared connection. Idempotent. */
  async start(redisSubscriber: TranslationChangeSubscriber): Promise<void> {
    if (this.subscriber) return;
    this.subscriber = redisSubscriber;
    // A pub/sub callback has no caller to inherit a scope from, so it opens its
    // own around the drop; nothing here reads a tenant-scoped row.
    redisSubscriber.on('message', (channel: string, message: string) => {
      if (channel !== TRANSLATIONS_CHANGED_CHANNEL || this.closed) return;
      void enterSystemScope('i18n: translations changed', () => this.handleMessage(message), {
        entryPoint: 'message',
      }).catch(() => {
        if (!this.closed) this.invalidateAll();
      });
    });
    // A reconnect may have missed messages: start again from the table.
    redisSubscriber.on('ready', () => {
      if (this.subscribed && !this.closed) this.invalidateAll();
    });
    // Issue #1096 — never SUBSCRIBE mid-handshake.
    await subscribeWhenReady(redisSubscriber, TRANSLATIONS_CHANGED_CHANNEL);
    this.subscribed = true;
  }

  /** Apply one message. A message this store cannot read drops everything. */
  handleMessage(message: string): void {
    if (this.closed) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(message) as Record<string, unknown>;
    } catch {
      this.invalidateAll();
      return;
    }
    if (parsed['origin'] === this.origin) return;
    if (parsed['languages'] === true) {
      this.options.onLanguagesChanged?.();
      return;
    }
    const change = changeOf(parsed);
    if (change === null) {
      this.invalidateAll();
      return;
    }
    this.apply(change);
  }

  private apply(change: TranslationChange): void {
    if (change.surface === 'platform') {
      if (change.salesChannelId === null) this.invalidate(change.language);
      else this.channelDeltas.invalidate({ language: change.language, salesChannelId: change.salesChannelId });
    } else {
      this.storefrontDeltas.invalidate({ language: change.language, salesChannelId: change.salesChannelId });
    }
    this.options.emit?.({
      surface: change.surface,
      language: change.language,
      scope: change.salesChannelId === null ? 'instance' : 'channel',
    });
  }

  private async publish(payload: Record<string, unknown>): Promise<void> {
    if (!this.options.publisher) return;
    try {
      await this.options.publisher.publish(TRANSLATIONS_CHANGED_CHANNEL, JSON.stringify(payload));
    } catch {
      // Degraded: rely on the TTL fallback.
    }
  }

  /** Subscribed, and the connection is up: no TTL is needed. */
  private isLive(): boolean {
    return this.subscribed && this.subscriber !== null && this.subscriber.status === 'ready';
  }

  /** Whether a module's keys are served — what the editor's catalogue lists. */
  isNamespacePresent(namespace: string): boolean {
    return this.isPresent(namespace);
  }

  private isPresent(namespace: string): boolean {
    return this.options.isPresent ? this.options.isPresent(namespace) : true;
  }

  private mergedOverlay(): ReturnType<typeof mergeOverlayOverrides> {
    this.overlayMerge ??= mergeOverlayOverrides(
      this.overlaySources.filter((source) => this.isPresent(source.overlayId)),
    );
    return this.overlayMerge;
  }

  private async load(language: string): Promise<TranslationSnapshot> {
    const em = this.options.em();
    const bundleRows = (await em.execute(
      `select "module_id", "entries", "version" from "translation_bundles" where "language_code" = ?`,
      [language],
    )) as Array<{ module_id: string; entries: TranslationBundleEntries; version: string | number }>;
    // The counter and the rows in one statement, so one MVCC snapshot: a
    // commit that bumped the revision is seen with its rows or not at all, and
    // a fill never keeps rows from before a write under that write's revision.
    const joined = (await em.execute(
      `select r."value" as "revision", o."namespace", o."key", o."shape", o."forms", o."status" ` +
        `from "translation_override_revision" r ` +
        `left join "translation_overrides" o on o."surface" = 'platform' and o."language" = ? ` +
        `and o."sales_channel_id" is null ` +
        `where r."id" = 1`,
      [language],
    )) as Array<{ revision: string | number } & { [K in keyof ChannelOverrideRow]: ChannelOverrideRow[K] | null }>;
    const overrideRows = joined.filter((row) => row.namespace !== null) as unknown as ChannelOverrideRow[];

    const bundles = new Map<string, TranslationBundleEntries>();
    let bundleVersion = 0;
    for (const row of bundleRows) {
      bundles.set(row.module_id, row.entries);
      bundleVersion = Math.max(bundleVersion, Number(row.version));
    }
    const instance = new Map<string, OverrideLayer>();
    for (const [namespace, layer] of groupOverrideRows(overrideRows)) {
      if (this.isPresent(namespace)) instance.set(namespace, layer);
    }
    const overlay = new Map<string, TranslationBundleEntries>();
    const overlayOwners = new Map<string, Readonly<Record<string, string>>>();
    const merged = this.mergedOverlay();
    const languageOwners = merged.owners.get(language);
    for (const [namespace, entries] of merged.entries.get(language) ?? []) {
      if (!this.isPresent(namespace)) continue;
      overlay.set(namespace, entries);
      const owned = languageOwners?.get(namespace);
      if (owned !== undefined) overlayOwners.set(namespace, owned);
    }
    return {
      language,
      bundleVersion,
      overrideRevision: joined[0] ? Number(joined[0].revision) : 0,
      bundles,
      overlay,
      overlayOwners,
      instance,
    };
  }

  /**
   * The override revision and the storefront rows of a language — the
   * instance rows and, with a channel, that channel's — in one statement, so
   * the revision and the rows come from one MVCC snapshot.
   */
  private async loadStorefrontRows(
    language: string,
    salesChannelId: string | null,
  ): Promise<{ revision: number; rows: StorefrontOverrideRow[] }> {
    const joined = (await this.options.em().execute(
      `select r."value" as "revision", o."key", o."shape", o."forms", o."status", o."sales_channel_id" ` +
        `from "translation_override_revision" r ` +
        `left join "translation_overrides" o on o."surface" = 'storefront' and o."language" = ? ` +
        `and (o."sales_channel_id" is null or o."sales_channel_id" = ?) ` +
        `where r."id" = 1`,
      [language, salesChannelId],
    )) as Array<{
      revision: string | number;
      key: string | null;
      shape: StorefrontOverrideRow['shape'];
      forms: Record<string, string>;
      status: StorefrontOverrideRow['status'];
      sales_channel_id: string | null;
    }>;
    const rows: StorefrontOverrideRow[] = [];
    for (const row of joined) {
      if (row.key === null) continue;
      rows.push({ key: row.key, shape: row.shape, forms: row.forms, status: row.status, salesChannelId: row.sales_channel_id });
    }
    return { revision: joined[0] ? Number(joined[0].revision) : 0, rows };
  }

  private async loadChannelRows(language: string, salesChannelId: string): Promise<ChannelOverrideRow[]> {
    const rows = (await this.options.em().execute(
      `select "namespace", "key", "shape", "forms", "status" from "translation_overrides" ` +
        `where "surface" = 'platform' and "language" = ? and "sales_channel_id" = ?`,
      [language, salesChannelId],
    )) as ChannelOverrideRow[];
    return rows.filter((row) => this.isPresent(row.namespace));
  }
}

function emptySnapshot(language: string): TranslationSnapshot {
  return {
    language,
    bundleVersion: 0,
    overrideRevision: 0,
    bundles: new Map(),
    overlay: new Map(),
    overlayOwners: new Map(),
    instance: new Map(),
  };
}

/**
 * The signal a message carries, read with the contracts' schema. The
 * transport adds `origin` (which process published it) beside the signal's
 * own fields; a reset after a reconcile is `{ reset: true, origin }` and,
 * like anything else this cannot read, drops everything.
 */
function changeOf(parsed: Record<string, unknown>): TranslationChange | null {
  const result = TranslationsChangedSignalSchema.safeParse(parsed);
  return result.success ? result.data : null;
}
