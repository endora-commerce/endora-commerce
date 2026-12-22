import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { SitemapChange } from '@endora-commerce/contracts';
import { effectiveState, rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SitemapBuildService, SitemapServedState } from './sitemap-build.service.js';
import type { SitemapChannelContext, SitemapChannels } from './sitemap-channels.js';
import { takeSitemapToken, type SitemapHolder } from './sitemap-fence.js';
import { SITEMAP_LEASE_HEARTBEAT_MS, SITEMAP_LEASE_TRUST_MS, type SitemapLeaseStore } from './sitemap-lease.js';

/**
 * When a channel's sitemap is built, and by whom (`specs/217-sitemap-index/research.md` R-3).
 *
 * **Requests are rows, not jobs**: setting one that waits changes nothing, and a pass clears only
 * those made up to its start by the database's clock, so none is lost to a dropped job or to a build
 * that was already running. **One holder per channel**: a lease, and the token of `sitemap-fence.ts`
 * on every write.
 *
 * Without a queue (`lease: null` — the test harness, a single-process development setup) nothing runs
 * in the background: the request that finds the sitemap missing or stale builds it, once for every
 * request waiting for the same channel.
 */

/** Every channel is refreshed at least this often, whatever was or was not announced. */
export const SITEMAP_RECONCILE_MS = 6 * 60 * 60_000;
/** A failed channel is tried again after this; a request made after the failure is not held back. */
const RETRY_FAILED_AFTER_SECONDS = 5 * 60;
/** A public request may ask for a channel's first build this often, per process. */
const FIRST_BUILD_REQUEST_EVERY_MS = 30_000;

export type SitemapPassResult =
  | 'built'
  | 'refreshed'
  /** The channel advertises no sitemap, so there was nothing to build. */
  | 'not_advertised'
  | 'failed'
  | 'leased_elsewhere'
  | 'lease_lost'
  /** Another full pass runs in this process; the request waits for a later tick. */
  | 'busy'
  /** The channel no longer exists. */
  | 'gone';

export interface SitemapWorkDeps {
  readonly emFactory: () => EntityManager;
  readonly channels: SitemapChannels;
  readonly build: SitemapBuildService;
  /** `null`: this composition has no queue. */
  readonly lease: SitemapLeaseStore | null;
  /** Without a queue: how old a served sitemap may be before the next request refreshes it. */
  readonly staleAfterMs?: number | undefined;
  /** Tell a worker there is work. Throttled, never throws. */
  readonly wake: () => void;
  readonly log: PlatformLogger;
  readonly now?: () => number;
  readonly heartbeat?: (beat: () => void, everyMs: number) => () => void;
}

interface StateRow extends SitemapServedState {
  readonly generation_requested_at: Date | string | null;
  readonly refresh_requested_at: Date | string | null;
  readonly last_reconciled_at: Date | string | null;
  readonly scope_signature: string | null;
}

export class SitemapWork {
  private readonly now: () => number;
  private readonly staleAfterMs: number;
  private fullPassRunning = false;
  /** Without a queue: channels somebody reported a change of (`null`: every one not refreshed since). */
  private stale: { readonly all: boolean; readonly except: Set<string>; readonly ids: Set<string> } = { all: false, except: new Set(), ids: new Set() };
  private readonly flights = new Map<string, Promise<void>>();
  private readonly firstBuildAskedAt = new Map<string, number>();

  constructor(private readonly deps: SitemapWorkDeps) {
    this.now = deps.now ?? Date.now;
    this.staleAfterMs = deps.staleAfterMs ?? SITEMAP_RECONCILE_MS;
  }

  get queued(): boolean {
    return this.deps.lease !== null;
  }

  /**
   * Ask for a new generation. Nothing changes while an earlier request still waits for its pass; one
   * that a pass has started on is renewed, because that pass may have read past what changed.
   */
  async requestGeneration(channelId: string): Promise<void> {
    await this.deps.emFactory().execute(
      `insert into sitemap_channel_state as s (sales_channel_id, status, generation_requested_at) values (?, 'queued', now())
       on conflict (sales_channel_id) do update
          set generation_requested_at = now(), updated_at = now(),
              status = case when s.status = 'building' then s.status else 'queued' end
        where s.generation_requested_at is null or s.generation_requested_at <= s.last_failed_at
           or s.generation_requested_at <= s.pass_started_at`,
      [channelId],
    );
    this.deps.wake();
  }

  /** Ask for an in-place refresh of the channels, or of every channel that has a sitemap. Renewed likewise. */
  async requestRefresh(channelIds: readonly string[] | null): Promise<void> {
    if (channelIds?.length === 0) return;
    await this.deps.emFactory().execute(
      `update sitemap_channel_state set refresh_requested_at = now(), updated_at = now()
        where served_generation is not null and (refresh_requested_at is null or refresh_requested_at <= last_failed_at or refresh_requested_at <= pass_started_at)
          ${channelIds === null ? '' : `and sales_channel_id in (${channelIds.map(() => '?').join(', ')})`}`,
      [...(channelIds ?? [])],
    );
    this.deps.wake();
  }

  /** A public request found no sitemap at all. A storm of them costs one write in 30 s per process. */
  async requestFirstBuild(channelId: string): Promise<void> {
    const at = this.now();
    if (at - (this.firstBuildAskedAt.get(channelId) ?? Number.NEGATIVE_INFINITY) >= FIRST_BUILD_REQUEST_EVERY_MS) {
      this.firstBuildAskedAt.set(channelId, at);
      await this.requestGeneration(channelId);
      return;
    }
    this.deps.wake();
  }

  /** At boot: a build for every active channel never built, or built for other addresses. */
  async requestMissing(): Promise<void> {
    for (const channel of await this.deps.channels.listActive()) {
      const context = await this.deps.channels.describe(channel);
      const state = await this.state(channel.id);
      if (state?.served_generation == null || state.scope_signature !== context.scopeSignature) await this.requestGeneration(channel.id);
    }
  }

  /** What a source's `notify` reaches. Never throws into the contributor's subscriber. */
  changed(change: SitemapChange): void {
    if (this.queued) {
      this.requestRefresh(change.salesChannelIds).catch((err: unknown) => {
        this.deps.log.error({ module: 'seo', err }, 'seo: a sitemap refresh could not be requested; the 6-hour refresh covers it');
      });
      return;
    }
    if (change.salesChannelIds === null) this.stale = { all: true, except: new Set(), ids: new Set() };
    else for (const id of change.salesChannelIds) this.markStale(id, true);
  }

  /** The channels with a request, or due for their 6-hour refresh. Reads nothing tenant-scoped. */
  async dueChannels(): Promise<string[]> {
    const active = new Set((await this.deps.channels.listActive()).map((channel) => channel.id));
    const rows = await this.deps.emFactory().execute<Array<{ id: string; requested: boolean }>>(
      `select sales_channel_id::text as id, (generation_requested_at is not null or refresh_requested_at is not null) as requested
         from sitemap_channel_state
        where (generation_requested_at is not null or refresh_requested_at is not null
               or (served_generation is not null and last_reconciled_at < now() - interval '${SITEMAP_RECONCILE_MS / 1_000} seconds'))
          and (last_failed_at is null or last_failure_code is null
               or last_failed_at < now() - interval '${RETRY_FAILED_AFTER_SECONDS} seconds'
               or generation_requested_at > last_failed_at or refresh_requested_at > last_failed_at)
        order by coalesce(generation_requested_at, refresh_requested_at, last_reconciled_at)`,
    );
    return rows.filter((row) => row.requested || active.has(row.id)).map((row) => row.id);
  }

  /** One full pass over a channel: a new generation where one is needed, else an in-place refresh. */
  async runChannel(channelId: string): Promise<SitemapPassResult> {
    const { lease } = this.deps;
    if (lease === null) return this.pass(channelId, randomUUID(), () => false);
    // One at a time, so the memory of a process stays that of one build.
    if (this.fullPassRunning) return 'busy';
    this.fullPassRunning = true;
    try {
      const token = randomUUID();
      const startedAt = this.now();
      if (!(await lease.acquire(channelId, token))) return 'leased_elsewhere';
      let lost = false;
      let confirmedAt = startedAt;
      const stop = (this.deps.heartbeat ?? defaultHeartbeat)(() => {
        const sentAt = this.now();
        lease.extend(channelId, token).then(
          (held) => {
            if (held) confirmedAt = Math.max(confirmedAt, sentAt);
            else lost = true;
          },
          (err: unknown) => {
            this.deps.log.warn({ module: 'seo', salesChannelId: channelId, err }, 'seo: the sitemap lease could not be extended; the next beat tries again');
          },
        );
      }, SITEMAP_LEASE_HEARTBEAT_MS);
      try {
        return await this.pass(channelId, token, () => lost || this.now() - confirmedAt >= SITEMAP_LEASE_TRUST_MS);
      } finally {
        stop();
        await lease.release(channelId, token).catch((err: unknown) => {
          this.deps.log.warn({ module: 'seo', salesChannelId: channelId, err }, 'seo: the sitemap lease could not be released; it expires on its own');
        });
      }
    } finally {
      this.fullPassRunning = false;
    }
  }

  /** Without a queue: build or refresh before answering, where the served sitemap is missing or stale. */
  async ensureFresh(context: SitemapChannelContext): Promise<void> {
    const id = context.channel.id;
    let flight = this.flights.get(id);
    if (flight === undefined) {
      flight = this.refreshWhenStale(context).finally(() => this.flights.delete(id));
      this.flights.set(id, flight);
    }
    await flight;
  }

  private markStale(id: string, stale: boolean): void {
    if (stale) {
      this.stale.ids.add(id);
      this.stale.except.delete(id);
    } else {
      this.stale.ids.delete(id);
      this.stale.except.add(id);
    }
  }

  private async refreshWhenStale(context: SitemapChannelContext): Promise<void> {
    const id = context.channel.id;
    const state = await this.state(id);
    const missedChange = this.stale.ids.has(id) || (this.stale.all && !this.stale.except.has(id));
    const age = state?.last_reconciled_at == null ? Number.POSITIVE_INFINITY : this.now() - new Date(state.last_reconciled_at).getTime();
    if (
      state?.served_generation != null &&
      state.scope_signature === context.scopeSignature &&
      state.generation_requested_at === null &&
      state.refresh_requested_at === null &&
      !missedChange &&
      age < this.staleAfterMs
    ) {
      return;
    }
    // Before the pass, so a change reported while it runs marks the channel again.
    this.markStale(id, false);
    if ((await this.runChannel(id)) === 'failed') this.markStale(id, true);
  }

  private async pass(channelId: string, token: string, isLeaseLost: () => boolean): Promise<SitemapPassResult> {
    const { build } = this.deps;
    const context = await this.deps.channels.describeById(channelId);
    if (context === null) return 'gone';
    const passStart = await takeSitemapToken(this.deps.emFactory(), channelId, token);
    if (passStart === null) return 'lease_lost';
    const holder: SitemapHolder = { channelId, token, passStart, isLeaseLost };
    try {
      await build.recover(holder);
      if (context.advertised !== 'yes') {
        await build.finishWithoutBuilding(holder);
        return 'not_advertised';
      }
      const state = (await this.state(channelId))!;
      const scopeChanged = state.served_generation !== null && state.scope_signature !== context.scopeSignature;
      const inPlace = state.served_generation !== null && !scopeChanged && state.generation_requested_at === null;
      if (inPlace && (await build.refresh(holder, context, state.served_generation!))) return 'refreshed';
      await build.newGeneration(holder, context, state, scopeChanged);
      return 'built';
    } catch (error) {
      const recorded = await build.fail(holder, error);
      rethrowIfModuleDisabled(error);
      return recorded ? 'failed' : 'lease_lost';
    }
  }

  private async state(channelId: string): Promise<StateRow | undefined> {
    const rows = await this.deps.emFactory().execute<StateRow[]>(
      `select served_generation, generation_requested_at, refresh_requested_at, last_reconciled_at, scope_signature
         from sitemap_channel_state where sales_channel_id = ?`,
      [channelId],
    );
    return rows[0];
  }
}

function defaultHeartbeat(beat: () => void, everyMs: number): () => void {
  // Switched off in the middle of a pass: the lease runs out and the pass stops writing.
  const timer = setInterval(() => {
    if (!effectiveState.isPresent('seo')) return;
    beat();
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
