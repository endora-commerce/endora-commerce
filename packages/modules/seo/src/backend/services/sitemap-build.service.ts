import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  SITEMAP_MAX_BYTES,
  sitemapChannelUrlFacts,
  storefrontPagePath,
  type SitemapEntity,
  type SitemapFailureCode,
  type SitemapSource,
} from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SitemapChannelContext } from './sitemap-channels.js';
import { SitemapLeaseLostError, fencedStateUpdate, fencedWrite, type SitemapHolder } from './sitemap-fence.js';
import { ListedAddresses, type SitemapPipeline } from './sitemap-pipeline.js';
import { SitemapFileBuilder, SitemapRenderError, sitemapEntityBytes, type RenderedSitemapFile } from './sitemap-renderer.js';
import { SITEMAP_PAGES_TYPE, type SitemapSourceRegistry } from './sitemap-source-registry.js';

/**
 * Writes a channel's sitemap files (`specs/217-sitemap-index/research.md` R-3, R-11, R-12): a whole
 * **new generation**, served by one flip once every part is written, or an **in-place refresh** that
 * lists every part's key range again and writes only the parts whose bytes changed.
 *
 * It streams: one page of entities at a time, one part in memory. Every write is fenced
 * (`sitemap-fence.ts`). What is written of a type depends on its contributor's presence — a module
 * that is off keeps its files, and one that is on but registered no source fails the pass, because a
 * sitemap that silently lost a type looks to a crawler like a shop that lost its pages.
 *
 * Generation is a derived cache: no Command and no audit entry.
 */

/** Addresses per file, before the filters; a page's language versions are never split. */
export const SITEMAP_TARGET_URLS = 10_000;
/** `xhtml:link` rows per file: with many languages these, not the addresses, fill the 50 MB. */
const TARGET_ALTERNATES = 200_000;
const PAGE_SIZE = 1_000;
/** What the head and the tail of a file take, with room to spare. */
const FILE_OVERHEAD_BYTES = 1_000;
export const SITEMAP_RETIRED_SECONDS = 300;

/** `off`: installed, switched off. `absent`: not in this composition. */
export type SitemapContributorPresence = 'present' | 'off' | 'absent';

export class SitemapSourceMissingError extends Error {
  override readonly name = 'SitemapSourceMissingError';
  constructor(
    readonly type: string,
    readonly contributorModuleId: string,
  ) {
    super(`The "${type}" content of module "${contributorModuleId}" has no sitemap source.`);
  }
}

export interface SitemapBuildDeps {
  readonly emFactory: () => EntityManager;
  readonly registry: Pick<SitemapSourceRegistry, 'all' | 'get'>;
  readonly pipeline: SitemapPipeline;
  readonly presenceOf: (moduleId: string) => SitemapContributorPresence;
  readonly log: PlatformLogger;
  readonly targetUrls?: number;
  readonly pageSize?: number;
  readonly maxBytes?: number;
}

/** The part of the state row a pass reads. */
export interface SitemapServedState {
  readonly served_generation: number | null;
}

interface PartRow {
  readonly id: string;
  readonly type: string;
  readonly contributor_module_id: string;
  readonly part: number;
  readonly first_key: string;
  readonly content_hash: string;
}

type TypePlan =
  | { readonly type: string; readonly action: 'render'; readonly source: SitemapSource }
  | { readonly type: string; readonly action: 'keep' }
  | { readonly type: string; readonly action: 'drop' };

/** Requests made up to the pass's start are done; a later one stays, and keeps the channel queued. */
const CLEAR_REQUESTS = `
  generation_requested_at = case when generation_requested_at <= ?::timestamptz then null else generation_requested_at end,
  refresh_requested_at = case when refresh_requested_at <= ?::timestamptz then null else refresh_requested_at end,
  status = case when generation_requested_at > ?::timestamptz then 'queued' else 'idle' end,
  building_generation = null, last_reconciled_at = now(),
  last_error = null, last_failure_code = null, last_failure_type = null, last_failure_module = null`;

export class SitemapBuildService {
  private readonly targetUrls: number;
  private readonly pageSize: number;
  private readonly maxBytes: number;

  constructor(private readonly deps: SitemapBuildDeps) {
    this.targetUrls = deps.targetUrls ?? SITEMAP_TARGET_URLS;
    this.pageSize = deps.pageSize ?? PAGE_SIZE;
    this.maxBytes = deps.maxBytes ?? SITEMAP_MAX_BYTES;
  }

  async newGeneration(holder: SitemapHolder, context: SitemapChannelContext, served: SitemapServedState, scopeChanged: boolean): Promise<void> {
    const em = this.deps.emFactory();
    const plans = this.plan(await this.servedParts(holder.channelId, served.served_generation));
    const { building_generation: generation } = await fencedStateUpdate<{ building_generation: number }>(
      em,
      holder,
      `generation_seq = generation_seq + 1, building_generation = generation_seq + 1, status = 'building'`,
    );
    const listed = new ListedAddresses();
    for (const plan of plans) {
      if (plan.action === 'render') await this.writeType(holder, context, plan.source, generation, served.served_generation, listed);
      // Kept files carry the addresses they were written with, so they do not survive new ones.
      else if (plan.action === 'keep' && !scopeChanged) await this.copyForward(holder, plan.type, served.served_generation, generation);
    }
    await fencedStateUpdate(
      em,
      holder,
      `retired_generation = served_generation,
       retired_until = case when served_generation is null then null else now() + interval '${SITEMAP_RETIRED_SECONDS} seconds' end,
       served_generation = ?, last_built_at = now(), origin = ?, origin_source = ?, scope_signature = ?, ${CLEAR_REQUESTS}`,
      [generation, context.origin, context.address.source, context.scopeSignature, holder.passStart, holder.passStart, holder.passStart],
    );
  }

  /**
   * `false` when the parts no longer fit what they list and the channel needs a new generation: a
   * part above twice the target, or a type whose parts average below a quarter of it. Measured on
   * what the source lists, not on what the filters left, so a new generation always settles it.
   */
  async refresh(holder: SitemapHolder, context: SitemapChannelContext, generation: number): Promise<boolean> {
    const parts = await this.servedParts(holder.channelId, generation);
    const listed = new ListedAddresses();
    for (const plan of this.plan(parts)) {
      if (plan.action === 'keep') continue;
      const own = parts.filter((part) => part.type === plan.type);
      if (plan.action === 'drop') await this.deleteType(holder, generation, plan.type);
      else if (own.length === 0) await this.writeType(holder, context, plan.source, generation, null, listed);
      else if (!(await this.refreshType(holder, context, plan.source, own, generation, listed))) return false;
    }
    await this.finishWithoutBuilding(holder);
    return true;
  }

  /** The pass had nothing to build, or refreshed in place. */
  async finishWithoutBuilding(holder: SitemapHolder): Promise<void> {
    await fencedStateUpdate(this.deps.emFactory(), holder, CLEAR_REQUESTS, [holder.passStart, holder.passStart, holder.passStart]);
  }

  /**
   * A build the previous holder left behind — it died or lost the channel. Its rows go, and so do
   * those of an expired retired generation; the interrupted build is asked for again.
   */
  async recover(holder: SitemapHolder): Promise<void> {
    const em = this.deps.emFactory();
    const interrupted = await fencedWrite(em, holder, async (tx) => {
      await tx.execute(
        `delete from sitemap_file f using sitemap_channel_state s
          where s.sales_channel_id = f.sales_channel_id and f.sales_channel_id = ?
            and f.generation is distinct from s.served_generation
            and not (f.generation is not distinct from s.retired_generation and coalesce(s.retired_until > now(), false))`,
        [holder.channelId],
      );
      return tx.execute<unknown[]>(
        `update sitemap_channel_state
            set status = 'failed', building_generation = null, last_failed_at = now(), last_failure_code = 'interrupted',
                last_failure_type = null, last_failure_module = null, last_error = 'interrupted',
                generation_requested_at = coalesce(generation_requested_at, ?::timestamptz), updated_at = now()
          where sales_channel_id = ? and status = 'building' returning 1`,
        [holder.passStart, holder.channelId],
      );
    });
    if (interrupted.length > 0) this.logFailure(holder.channelId, 'interrupted', 'The previous build stopped before it finished.');
  }

  /** Record a failed pass; the served files stay. `false` when the channel is no longer this holder's. */
  async fail(holder: SitemapHolder, error: unknown): Promise<boolean> {
    if (error instanceof SitemapLeaseLostError) return false;
    const missing = error instanceof SitemapSourceMissingError ? error : null;
    const code: SitemapFailureCode = missing !== null ? 'source_missing' : error instanceof SitemapRenderError ? 'render_error' : 'error';
    // An unexpected error can carry a statement and its values; the operator gets the log's address instead.
    const message =
      code === 'error' ? 'The build stopped on an unexpected error; the server log says which.' : (error as Error).message.slice(0, 2_000);
    try {
      await fencedWrite(this.deps.emFactory(), holder, async (tx) => {
        await tx.execute(
          `delete from sitemap_file f using sitemap_channel_state s
            where s.sales_channel_id = f.sales_channel_id and f.sales_channel_id = ? and f.generation = s.building_generation`,
          [holder.channelId],
        );
        await tx.execute(
          `update sitemap_channel_state
              set status = 'failed', building_generation = null, last_failed_at = now(), last_error = ?, last_failure_code = ?,
                  last_failure_type = ?, last_failure_module = ?, updated_at = now()
            where sales_channel_id = ?`,
          [message, code, missing?.type ?? null, missing?.contributorModuleId ?? null, holder.channelId],
        );
      });
    } catch (failure) {
      if (failure instanceof SitemapLeaseLostError) return false;
      throw failure;
    }
    this.logFailure(holder.channelId, code, message, missing, error);
    return true;
  }

  /** The storefront's fixed pages through the same steps; rendered per request, never stored. */
  async renderPages(context: SitemapChannelContext, paths: readonly string[]): Promise<RenderedSitemapFile> {
    const facts = sitemapChannelUrlFacts(context.channel);
    const entities = [...new Set(paths)].map(
      (path): SitemapEntity => ({
        key: path,
        entityId: path,
        entries: context.channel.languages.map(({ languageCode }) => ({
          languageCode,
          path: storefrontPagePath({ path, languageCode, channel: facts }),
          logicalPath: path,
          lastModified: null,
        })),
        xDefaultPath: path,
      }),
    );
    return this.render(context, SITEMAP_PAGES_TYPE, entities, new ListedAddresses());
  }

  private logFailure(salesChannelId: string, code: SitemapFailureCode, reason: string, missing?: SitemapSourceMissingError | null, err?: unknown): void {
    this.deps.log.error(
      {
        module: 'seo',
        event: 'seo.sitemap.build_failed',
        salesChannelId,
        code,
        reason,
        ...(missing ? { type: missing.type, contributorModuleId: missing.contributorModuleId } : {}),
        ...(err === undefined ? {} : { err }),
      },
      'seo: a sitemap build failed; the sitemap built before it is still served',
    );
  }

  /** What to do with every type that is served or has a source, by type code. */
  private plan(parts: readonly PartRow[]): TypePlan[] {
    const contributors = new Map(parts.map((part) => [part.type, part.contributor_module_id]));
    for (const source of this.deps.registry.all()) contributors.set(source.type, source.contributorModuleId);
    return [...contributors].sort(([a], [b]) => (a < b ? -1 : 1)).map(([type, contributorModuleId]): TypePlan => {
      const presence = this.deps.presenceOf(contributorModuleId);
      if (presence !== 'present') return { type, action: presence === 'off' ? 'keep' : 'drop' };
      const source = this.deps.registry.get(type);
      if (source === undefined) throw new SitemapSourceMissingError(type, contributorModuleId);
      return { type, action: 'render', source };
    });
  }

  private async servedParts(channelId: string, generation: number | null): Promise<PartRow[]> {
    if (generation === null) return [];
    return this.deps.emFactory().execute<PartRow[]>(
      `select id, type, contributor_module_id, part, first_key, content_hash from sitemap_file
        where sales_channel_id = ? and generation = ? order by type, part`,
      [channelId, generation],
    );
  }

  /** Every entity of the range, page by page. */
  private async *entities(holder: SitemapHolder, context: SitemapChannelContext, source: SitemapSource, after: string | null, before: string | null): AsyncGenerator<SitemapEntity> {
    let cursor = after;
    for (;;) {
      if (holder.isLeaseLost()) throw new SitemapLeaseLostError();
      const page = await source.list(context.channel, { after: cursor, before }, this.pageSize);
      yield* page.entities;
      if (page.next === null) return;
      if (page.next === cursor) throw new Error(`The "${source.type}" sitemap source does not advance past "${cursor}".`);
      cursor = page.next;
    }
  }

  private async render(context: SitemapChannelContext, type: string, entities: readonly SitemapEntity[], listed: ListedAddresses): Promise<RenderedSitemapFile> {
    const { channel, origin } = context;
    const builder = new SitemapFileBuilder({ origin, log: this.deps.log, maxBytes: this.maxBytes });
    const input = { salesChannelId: channel.id, origin, defaultLanguage: channel.defaultLanguage, type, listed };
    for (const entity of await this.deps.pipeline.filter(input, entities)) builder.add(entity);
    return builder.finish();
  }

  /** An empty file of `scale` times the target. By size the target is half of what a file may be. */
  private batch({ origin }: SitemapChannelContext, scale: 1 | 2): Batch {
    const bytes = ((this.maxBytes - FILE_OVERHEAD_BYTES) * scale) / 2;
    return new Batch(this.targetUrls * scale, TARGET_ALTERNATES * scale, bytes, (entity) => sitemapEntityBytes(origin, entity));
  }

  /** Write a type whole, from part 1. A type that lists nothing has no file. */
  private async writeType(
    holder: SitemapHolder,
    context: SitemapChannelContext,
    source: SitemapSource,
    generation: number,
    previousGeneration: number | null,
    listed: ListedAddresses,
  ): Promise<void> {
    let batch = this.batch(context, 1);
    let firstKey = '';
    let part = 1;
    const flush = async (): Promise<boolean> => {
      const file = await this.render(context, source.type, batch.entities, listed);
      batch = this.batch(context, 1);
      if (file.urlCount === 0) return false;
      await this.insertPart(holder, { source, generation, previousGeneration, part, firstKey, file });
      part += 1;
      return true;
    };
    for await (const entity of this.entities(holder, context, source, null, null)) {
      // A part the filters emptied is not written: the next one's range starts where it did.
      if (!batch.fits(entity) && (await flush())) firstKey = entity.key;
      batch.add(entity);
    }
    await flush();
  }

  private async insertPart(
    holder: SitemapHolder,
    row: { source: SitemapSource; generation: number; previousGeneration: number | null; part: number; firstKey: string; file: RenderedSitemapFile },
  ): Promise<void> {
    const { source, file } = row;
    await fencedWrite(this.deps.emFactory(), holder, (tx) =>
      tx.execute(
        `insert into sitemap_file (id, sales_channel_id, generation, type, contributor_module_id, part, first_key, url_count, byte_size,
                                   content_hash, content_changed_at, rendered_at, payload)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 coalesce((select content_changed_at from sitemap_file
                            where sales_channel_id = ? and generation = ? and type = ? and part = ? and content_hash = ?), now()),
                 now(), ?)`,
        [
          randomUUID(), holder.channelId, row.generation, source.type, source.contributorModuleId, row.part, row.firstKey, file.urlCount,
          file.byteSize, file.contentHash, holder.channelId, row.previousGeneration, source.type, row.part, file.contentHash, file.payload,
        ],
      ),
    );
  }

  private async copyForward(holder: SitemapHolder, type: string, from: number | null, to: number): Promise<void> {
    await fencedWrite(this.deps.emFactory(), holder, (tx) =>
      tx.execute(
        `insert into sitemap_file (id, sales_channel_id, generation, type, contributor_module_id, part, first_key, url_count, byte_size,
                                   content_hash, content_changed_at, rendered_at, payload)
         select gen_random_uuid(), sales_channel_id, ?::int, type, contributor_module_id, part, first_key, url_count, byte_size,
                content_hash, content_changed_at, rendered_at, payload
           from sitemap_file where sales_channel_id = ? and generation = ? and type = ?`,
        [to, holder.channelId, from, type],
      ),
    );
  }

  private async deleteType(holder: SitemapHolder, generation: number, type: string): Promise<void> {
    await fencedWrite(this.deps.emFactory(), holder, (tx) =>
      tx.execute(`delete from sitemap_file where sales_channel_id = ? and generation = ? and type = ?`, [holder.channelId, generation, type]),
    );
  }

  private async refreshType(
    holder: SitemapHolder,
    context: SitemapChannelContext,
    source: SitemapSource,
    parts: readonly PartRow[],
    generation: number,
    listed: ListedAddresses,
  ): Promise<boolean> {
    let filled = 0;
    let written = 0;
    // `list` excludes its lower bound and a part includes its own, so the walk goes on from the last
    // key it saw and skips what appeared since below the part it is on.
    let after: string | null = null;
    for (const [index, part] of parts.entries()) {
      const batch = this.batch(context, 2);
      for await (const entity of this.entities(holder, context, source, after, parts[index + 1]?.first_key ?? null)) {
        after = entity.key;
        if (entity.key < part.first_key) continue;
        if (!batch.fits(entity)) return false;
        batch.add(entity);
      }
      filled += batch.filled * 2;
      const file = await this.render(context, source.type, batch.entities, listed);
      written += file.urlCount;
      if (file.contentHash === part.content_hash) continue;
      await fencedWrite(this.deps.emFactory(), holder, (tx) =>
        tx.execute(
          `update sitemap_file set url_count = ?, byte_size = ?, content_hash = ?, payload = ?, contributor_module_id = ?,
                                   content_changed_at = now(), rendered_at = now()
            where id = ? and content_hash = ?`,
          [file.urlCount, file.byteSize, file.contentHash, file.payload, source.contributorModuleId, part.id, part.content_hash],
        ),
      );
    }
    if (written === 0) await this.deleteType(holder, generation, source.type);
    else if (parts.length > 1 && filled / parts.length < 1 / 4) return false;
    return true;
  }
}

/** The entities of one file while it fills. One entity always fits an empty batch. */
class Batch {
  readonly entities: SitemapEntity[] = [];
  urls = 0;
  private alternates = 0;
  private bytes = 0;

  constructor(
    private readonly maxUrls: number,
    private readonly maxAlternates: number,
    private readonly maxBytes: number,
    private readonly bytesOf: (entity: SitemapEntity) => number,
  ) {}

  fits(entity: SitemapEntity): boolean {
    const { length } = entity.entries;
    return (
      this.entities.length === 0 ||
      (this.urls + length <= this.maxUrls &&
        this.alternates + length * length <= this.maxAlternates &&
        this.bytes + this.bytesOf(entity) <= this.maxBytes)
    );
  }

  /** How full it is, by the limit it is nearest to. */
  get filled(): number {
    return Math.max(this.urls / this.maxUrls, this.alternates / this.maxAlternates, this.bytes / this.maxBytes);
  }

  add(entity: SitemapEntity): void {
    this.entities.push(entity);
    this.urls += entity.entries.length;
    this.alternates += entity.entries.length ** 2;
    this.bytes += this.bytesOf(entity);
  }
}
