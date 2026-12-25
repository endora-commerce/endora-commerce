import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  SITEMAP_MAX_BYTES,
  sitemapChannelUrlFacts,
  storefrontPagePath,
  type SeoEntityType,
  type SitemapEntity,
  type SitemapFailureCode,
  type SitemapSource,
} from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SitemapChannelContext } from './sitemap-channels.js';
import { SITEMAP_WHOLE_TYPE } from './sitemap-dirty.js';
import { SitemapLeaseLostError, fencedStateUpdate, fencedWrite, type SitemapHolder } from './sitemap-fence.js';
import { ListedAddresses, inTurns, type SitemapPipeline } from './sitemap-pipeline.js';
import { SitemapRedirectsUnreadableError } from './sitemap-redirect-filter.js';
import { SitemapFileBuilder, SitemapRenderError, sitemapEntityBytes, type RenderedSitemapFile } from './sitemap-renderer.js';
import { SITEMAP_PAGES_TYPE, type SitemapSourceRegistry } from './sitemap-source-registry.js';

/**
 * Writes a channel's sitemap files (`specs/217-sitemap-index/research.md` R-3, R-11, R-12): a whole
 * **new generation**, served by one flip once every part is written, or an **in-place refresh** that
 * lists every part's key range again and writes only the parts whose bytes changed. Between the two
 * passes the parts that hold a marked entity are rendered again, the same way (R-4).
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

function failureCodeOf(error: unknown): SitemapFailureCode {
  if (error instanceof SitemapSourceMissingError) return 'source_missing';
  if (error instanceof SitemapRedirectsUnreadableError) return 'redirects_unreadable';
  return error instanceof SitemapRenderError ? 'render_error' : 'error';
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
  readonly url_count: number;
  readonly content_hash: string;
}

/** What rendering one stored part again found. */
interface RenderedPart {
  /** How full what the source lists would make it, before the filters: 1 is the target. */
  readonly filled: number;
  readonly urlCount: number;
  /** The last key the source listed. */
  readonly last: string | null;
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

/** A dirty render of more parts than this is as heavy as a full pass: about 100 000 addresses. */
const PARTS_WITHOUT_SLOT = 10;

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
      else if (!(await this.refreshType(holder, context, plan.source, own, listed))) return false;
    }
    await this.finishWithoutBuilding(holder);
    return true;
  }

  /**
   * Render again the parts of a type that hold a marked entity. `claimed` is read before the
   * database is, so what commits later is a mark of its own. `rebuild` as for {@link refresh}: the
   * channel needs a new generation. `busy`: this is as much work as a full pass, and `takeSlot` said
   * another one runs, so nothing was rendered.
   *
   * Addresses are compared within the part only; the next pass over the channel compares them all.
   */
  async refreshDirty(
    holder: SitemapHolder,
    context: SitemapChannelContext,
    generation: number,
    type: string,
    claimed: AsyncIterable<readonly string[]>,
    takeSlot: () => boolean,
  ): Promise<'done' | 'rebuild' | 'busy'> {
    const source = this.deps.registry.get(type);
    // A contributor that is off keeps its files, and marks its whole type when it comes back.
    if (source === undefined || this.deps.presenceOf(source.contributorModuleId) !== 'present') return 'done';
    const parts = await this.servedParts(holder.channelId, generation, type);
    const dirty = new Set<number>();
    for await (const members of claimed) {
      for (const member of members) {
        if (member === SITEMAP_WHOLE_TYPE) for (const index of parts.keys()) dirty.add(index);
        else dirty.add(partOf(parts, member));
      }
      if (dirty.size >= parts.length) break;
    }
    // A type without a file yet may hold any number of pages.
    if ((parts.length === 0 || dirty.size > PARTS_WITHOUT_SLOT) && !takeSlot()) return 'busy';
    if (parts.length === 0) {
      await this.writeType(holder, context, source, generation, null, new ListedAddresses());
      return 'done';
    }
    if (dirty.size === parts.length) return (await this.refreshType(holder, context, source, parts, new ListedAddresses())) ? 'done' : 'rebuild';

    let total = parts.reduce((sum, part) => sum + part.url_count, 0);
    let thinned = false;
    for (const index of [...dirty].sort((a, b) => a - b)) {
      const part = parts[index]!;
      const after = keyBefore(part.first_key) ?? parts[index - 1]?.first_key ?? null;
      const rendered = await this.refreshPart(holder, context, source, part, after, parts[index + 1]?.first_key ?? null, new ListedAddresses());
      if (rendered === null) return 'rebuild';
      total += rendered.urlCount - part.url_count;
      // The last part is as small as what is left over, and says nothing about the others.
      thinned ||= index < parts.length - 1 && rendered.filled < 1 / 4;
    }
    return !thinned || total / parts.length >= this.targetUrls / 4 ? 'done' : 'rebuild';
  }

  /** The pass had nothing to build, or refreshed in place. */
  async finishWithoutBuilding(holder: SitemapHolder): Promise<void> {
    await fencedStateUpdate(this.deps.emFactory(), holder, CLEAR_REQUESTS, [holder.passStart, holder.passStart, holder.passStart]);
  }

  /**
   * The channel advertises no sitemap, so its files are not kept fresh from here on. Without a
   * signature they fit no channel, and the channel that opens again is built anew.
   */
  async finishUnadvertised(holder: SitemapHolder): Promise<void> {
    await fencedStateUpdate(this.deps.emFactory(), holder, `scope_signature = null, ${CLEAR_REQUESTS}`, [
      holder.passStart, holder.passStart, holder.passStart,
    ]);
  }

  /**
   * A build the previous holder left behind — it died or lost the channel. Its rows go and it is asked
   * for again. The rows of an expired retired generation go too: a channel can be due for just that.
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
      await tx.execute(
        `update sitemap_channel_state set retired_generation = null, retired_until = null where sales_channel_id = ? and retired_until <= now()`,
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
    const code = failureCodeOf(error);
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

  private async servedParts(channelId: string, generation: number | null, type?: string): Promise<PartRow[]> {
    if (generation === null) return [];
    return this.deps.emFactory().execute<PartRow[]>(
      `select id, type, contributor_module_id, part, first_key, url_count, content_hash from sitemap_file
        where sales_channel_id = ? and generation = ? ${type === undefined ? '' : 'and type = ?'} order by type, part`,
      [channelId, generation, ...(type === undefined ? [] : [type])],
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

  private async render(
    context: SitemapChannelContext,
    type: string,
    entities: readonly SitemapEntity[],
    listed: ListedAddresses,
    seoEntityType?: SeoEntityType,
  ): Promise<RenderedSitemapFile> {
    const { channel, origin } = context;
    const builder = new SitemapFileBuilder({ origin, log: this.deps.log, maxBytes: this.maxBytes });
    const input = { channel, origin, type, ...(seoEntityType === undefined ? {} : { seoEntityType }), listed };
    for await (const entity of inTurns(await this.deps.pipeline.filter(input, entities), 200)) builder.add(entity);
    return builder.finish();
  }

  /** An empty file of `scale` times the target. By size the target is half of what a file may be. */
  private batch({ origin }: SitemapChannelContext, scale: 1 | 2): Batch {
    const bytes = ((this.maxBytes - FILE_OVERHEAD_BYTES) * scale) / 2;
    return new Batch(this.targetUrls * scale, TARGET_ALTERNATES * scale, bytes, (entity) => sitemapEntityBytes(origin, entity));
  }

  /**
   * Write a type whole, from part 1. A part the filters emptied is stored too: no index names it, but
   * without it the next part's range would grow by its keys, past what one file may list. A type that
   * lists nothing has no file.
   */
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
    const flush = async (): Promise<void> => {
      const file = await this.render(context, source.type, batch.entities, listed, source.seoEntityType);
      batch = this.batch(context, 1);
      await this.insertPart(holder, { source, generation, previousGeneration, part, firstKey, file });
      part += 1;
    };
    for await (const entity of this.entities(holder, context, source, null, null)) {
      if (!batch.fits(entity)) {
        await flush();
        firstKey = entity.key;
      }
      batch.add(entity);
    }
    if (batch.entities.length > 0) await flush();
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
    listed: ListedAddresses,
  ): Promise<boolean> {
    let filled = 0;
    // `list` excludes its lower bound and a part includes its own, so the walk goes on from the last
    // key it saw.
    let after: string | null = null;
    for (const [index, part] of parts.entries()) {
      const rendered = await this.refreshPart(holder, context, source, part, after, parts[index + 1]?.first_key ?? null, listed);
      if (rendered === null) return false;
      after = rendered.last ?? after;
      filled += rendered.filled;
    }
    return parts.length === 1 || filled / parts.length >= 1 / 4;
  }

  /**
   * List one stored part's keys again and write it when its bytes changed. `after` is any key below
   * the part's first; what lies between the two belongs to the part before. `null`: it outgrew twice
   * the target.
   */
  private async refreshPart(
    holder: SitemapHolder,
    context: SitemapChannelContext,
    source: SitemapSource,
    part: PartRow,
    after: string | null,
    before: string | null,
    listed: ListedAddresses,
  ): Promise<RenderedPart | null> {
    const batch = this.batch(context, 2);
    let last: string | null = null;
    for await (const entity of this.entities(holder, context, source, after, before)) {
      last = entity.key;
      if (entity.key < part.first_key) continue;
      if (!batch.fits(entity)) return null;
      batch.add(entity);
    }
    const file = await this.render(context, source.type, batch.entities, listed, source.seoEntityType);
    if (file.contentHash !== part.content_hash) {
      await fencedWrite(this.deps.emFactory(), holder, (tx) =>
        tx.execute(
          `update sitemap_file set url_count = ?, byte_size = ?, content_hash = ?, payload = ?, contributor_module_id = ?,
                                   content_changed_at = now(), rendered_at = now()
            where id = ? and content_hash = ?`,
          [file.urlCount, file.byteSize, file.contentHash, file.payload, source.contributorModuleId, part.id, part.content_hash],
        ),
      );
    }
    return { filled: batch.filled * 2, urlCount: file.urlCount, last };
  }
}

/** The part a key belongs to: the last one that starts at or below it. Part 1 starts at `''`. */
function partOf(parts: readonly PartRow[], key: string): number {
  let low = 0;
  let high = parts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (parts[middle]!.first_key <= key) low = middle;
    else high = middle - 1;
  }
  return low;
}

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The UUID just below a UUID key. `null` for any other key: the caller starts a part earlier. */
export function keyBefore(key: string): string | null {
  if (!UUID_RE.test(key)) return null;
  const value = BigInt(`0x${key.replaceAll('-', '')}`);
  if (value === 0n) return null;
  const hex = (value - 1n).toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
