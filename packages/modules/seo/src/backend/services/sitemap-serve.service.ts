import type { EntityManager } from '@mikro-orm/postgresql';
import {
  SITEMAP_FILE_NAME_RE,
  renderSitemapIndex,
  type SitemapChannelFile,
  type SitemapChannelStatus,
  type SitemapHostCheck,
  type SitemapHostCheckState,
  type SitemapManifest,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SitemapBuildService } from './sitemap-build.service.js';
import { SitemapRedirectsUnreadableError } from './sitemap-redirect-filter.js';
import type { SitemapChannelContext, SitemapChannels } from './sitemap-channels.js';
import type { SitemapWork } from './sitemap-work.js';

/**
 * What a sitemap request gets (`specs/217-sitemap-index/contracts/storefront-sitemap-api.md`). It
 * reads stored rows and never generates where a queue exists; the fixed pages are the one document
 * rendered per request. Two things are decided on every call rather than stored: the channel gate,
 * and the files of a contributor that is off now, which are withheld and kept.
 */
export interface SitemapDocument {
  readonly payload: string;
  /** SHA-256 of the payload; the strong `ETag`. */
  readonly hash: string;
  readonly lastModified: Date | null;
}

/** `none`: nothing to serve, `404`. `pending`: never built, a build is asked for, `503`. */
export type SitemapIndexAnswer = { readonly state: 'ready'; readonly payload: string } | { readonly state: 'none' } | { readonly state: 'pending' };

export interface SitemapServeDeps {
  readonly emFactory: () => EntityManager;
  readonly channels: SitemapChannels;
  readonly build: Pick<SitemapBuildService, 'renderPages'>;
  readonly work: Pick<SitemapWork, 'queued' | 'ensureFresh' | 'requestFirstBuild' | 'requestGeneration'>;
  readonly isPresent: (moduleId: string) => boolean;
  readonly log: PlatformLogger;
  readonly now?: () => number;
}

interface FileRow {
  readonly type: string;
  readonly part: number;
  readonly contributor_module_id: string;
  readonly url_count: number;
  readonly byte_size: number;
  readonly content_changed_at: Date | string;
  readonly rendered_at: Date | string;
}

interface AdminStateRow {
  readonly served_generation: number | null;
  readonly status: 'idle' | 'queued' | 'building' | 'failed';
  readonly last_built_at: Date | string | null;
  readonly last_failed_at: Date | string | null;
  readonly last_error: string | null;
  readonly last_failure_code: SitemapChannelStatus['failureCode'];
  readonly last_failure_type: string | null;
  readonly last_failure_module: string | null;
  readonly mismatch_host: string | null;
  readonly mismatch_at: Date | string | null;
  readonly mismatch_configured_host: string | null;
  readonly match_at: Date | string | null;
}

/** A rebuild asked of a channel that lists no sitemap; `advertised` says why. */
export class SitemapNotAdvertisedError extends Error {
  constructor(readonly advertised: string) {
    super(`The sales channel lists no sitemap (${advertised}).`);
    this.name = 'SitemapNotAdvertisedError';
  }
}

const HOST_CHECK_WRITE_EVERY_MS = 60_000;
/** How long a mismatch, or a match with no mismatch, is reported at all. */
const HOST_CHECK_WINDOW_MS = 24 * 60 * 60_000;
/** How long after the last mismatch a later match clears it (FR-065, ruling of 2026-12-25). */
const HOST_CHECK_CLEAR_AFTER_MS = 60 * 60_000;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?)*\.?|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/;

export class SitemapServeService {
  private readonly now: () => number;
  private readonly hostWrittenAt = new Map<string, number>();

  constructor(private readonly deps: SitemapServeDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** The channel's sitemap: whether it has one, and the files of the served generation. */
  async manifest(channelId: string, options: { readonly paths: readonly string[]; readonly requestHost: string | undefined }): Promise<SitemapManifest> {
    const context = await this.context(channelId);
    const base = {
      hostCheck: await this.checkHost(context, options.requestHost),
      origin: context.origin,
      indexUrl: `${context.origin}/sitemap.xml`,
    };
    if (context.advertised !== 'yes') return { ...base, state: 'none', reason: context.advertised, pagesUrlCount: 0, files: [] };
    const pagesUrlCount = await this.pagesUrlCount(context, options.paths);
    const files = await this.servedFiles(context);
    if (files === null) return { ...base, state: 'pending', pagesUrlCount, files: [] };
    return {
      ...base,
      state: 'ready',
      pagesUrlCount,
      files: files.map((file) => {
        const name = fileName(file);
        return {
          name,
          type: file.type,
          part: file.part,
          url: `${context.origin}/${name}`,
          lastModified: new Date(file.content_changed_at).toISOString(),
          urlCount: file.url_count,
        };
      }),
    };
  }

  /**
   * How many addresses the fixed pages would list. While the redirect rules cannot be read that is not
   * known, and it must not take the stored files down with it: the index keeps naming the pages file,
   * which answers an error until the rules can be read.
   */
  private async pagesUrlCount(context: SitemapChannelContext, paths: readonly string[]): Promise<number> {
    if (paths.length === 0) return 0;
    try {
      return (await this.deps.build.renderPages(context, paths)).urlCount;
    } catch (err) {
      rethrowIfModuleDisabled(err);
      if (!(err instanceof SitemapRedirectsUnreadableError)) throw err;
      this.deps.log.warn(
        { module: 'seo', event: 'seo.sitemap.redirects_unreadable', salesChannelId: context.channel.id, err },
        'seo: the redirect rules could not be read; the sitemap index names the pages file without counting it',
      );
      return paths.length;
    }
  }

  /** The index of the stored files, for a storefront that proxies it whole. */
  async index(channelId: string): Promise<SitemapIndexAnswer> {
    return this.indexOf(await this.context(channelId));
  }

  /**
   * One stored file, of the served generation or of the one it replaced a moment ago. `null` ⇒ `404`.
   * A file that was emptied is still answered, empty: an index a crawler holds may name it.
   */
  async file(channelId: string, name: string): Promise<SitemapDocument | null> {
    const address = fileAddress(name);
    if (address === null) return null;
    if ((await this.context(channelId)).advertised !== 'yes') return null;
    const [row] = await this.deps.emFactory().execute<Array<{ contributor_module_id: string; payload: string; content_hash: string; content_changed_at: Date | string }>>(
      `select f.contributor_module_id, f.payload, f.content_hash, f.content_changed_at
         from sitemap_file f join sitemap_channel_state s on s.sales_channel_id = f.sales_channel_id
        where f.sales_channel_id = ? and f.type = ? and f.part = ?
          and (f.generation = s.served_generation or (f.generation = s.retired_generation and s.retired_until > now()))
        order by f.generation desc limit 1`,
      [channelId, address[1], Number(address[2])],
    );
    if (row === undefined || !this.deps.isPresent(row.contributor_module_id)) return null;
    return { payload: row.payload, hash: row.content_hash, lastModified: new Date(row.content_changed_at) };
  }

  /** The storefront's fixed pages. `null` when the channel advertises no sitemap or every path is left out. */
  async pages(channelId: string, paths: readonly string[]): Promise<SitemapDocument | null> {
    const context = await this.context(channelId);
    if (context.advertised !== 'yes') return null;
    const file = await this.deps.build.renderPages(context, paths);
    return file.urlCount === 0 ? null : { payload: file.payload, hash: file.contentHash, lastModified: null };
  }

  /** Whether the channel advertises a sitemap, and where: what `robots.txt` names. */
  async advertisedUrl(channelId: string): Promise<string | null> {
    const context = await this.context(channelId);
    return context.advertised === 'yes' ? `${context.origin}/sitemap.xml` : null;
  }

  // -- Admin -----------------------------------------------------------------

  async listStatuses(): Promise<SitemapChannelStatus[]> {
    const channels = await this.deps.channels.listActive();
    const contexts = await Promise.all(channels.map((channel) => this.deps.channels.describe(channel)));
    return Promise.all(contexts.map((context) => this.statusOf(context, contexts)));
  }

  async status(channelCode: string): Promise<SitemapChannelStatus> {
    const context = await this.deps.channels.describeByCode(channelCode);
    const active = await this.deps.channels.listActive();
    return this.statusOf(context, await Promise.all(active.map((channel) => this.deps.channels.describe(channel))));
  }

  /**
   * Ask for a new generation; without a queue it is built before the answer. Derived data, so no Command.
   * A channel that lists no sitemap is refused: its pass builds nothing and would report the old one.
   */
  async rebuild(channelCode: string): Promise<SitemapChannelStatus> {
    const context = await this.deps.channels.describeByCode(channelCode);
    if (context.advertised !== 'yes') throw new SitemapNotAdvertisedError(context.advertised);
    await this.deps.work.requestGeneration(context.channel.id);
    if (!this.deps.work.queued) await this.deps.work.ensureFresh(context);
    return this.status(channelCode);
  }

  /** The index as the shop would serve it. */
  async adminIndex(channelCode: string): Promise<SitemapIndexAnswer> {
    return this.indexOf(await this.deps.channels.describeByCode(channelCode));
  }

  /**
   * Every file of the served generation that lists an address, a switched-off module's included and
   * marked `withheld`: the operator sees what is kept as well as what is served.
   */
  async adminFiles(channelCode: string): Promise<SitemapChannelFile[]> {
    const context = await this.deps.channels.describeByCode(channelCode);
    const served = (await this.adminState(context.channel.id))?.served_generation ?? null;
    if (served === null) return [];
    return (await this.fileRows(context.channel.id, served))
      .filter((file) => file.url_count > 0)
      .map((file) => ({
        name: fileName(file),
        type: file.type,
        part: file.part,
        contributorModuleId: file.contributor_module_id,
        urlCount: file.url_count,
        byteSize: file.byte_size,
        lastModified: new Date(file.content_changed_at).toISOString(),
        renderedAt: new Date(file.rendered_at).toISOString(),
        withheld: !this.deps.isPresent(file.contributor_module_id),
      }));
  }

  /**
   * One stored file of the served generation, for the operator's preview: withheld or not, and
   * whether or not the channel advertises it now. Never built: as the index answers.
   */
  async adminFile(channelCode: string, name: string): Promise<SitemapIndexAnswer> {
    const context = await this.deps.channels.describeByCode(channelCode);
    const advertised = context.advertised === 'yes';
    if (advertised && !this.deps.work.queued) await this.deps.work.ensureFresh(context);
    const served = (await this.adminState(context.channel.id))?.served_generation ?? null;
    if (served === null) {
      if (!advertised) return { state: 'none' };
      if (this.deps.work.queued) await this.deps.work.requestFirstBuild(context.channel.id);
      return { state: 'pending' };
    }
    const address = fileAddress(name);
    if (address === null) return { state: 'none' };
    const [row] = await this.deps.emFactory().execute<Array<{ payload: string }>>(
      `select payload from sitemap_file where sales_channel_id = ? and generation = ? and type = ? and part = ?`,
      [context.channel.id, served, address[1], Number(address[2])],
    );
    return row === undefined ? { state: 'none' } : { state: 'ready', payload: row.payload };
  }

  // -- Internals ---------------------------------------------------------------

  private async context(channelId: string): Promise<SitemapChannelContext> {
    const context = await this.deps.channels.describeById(channelId);
    if (context === null) throw new Error(`Sales channel ${channelId} no longer exists.`);
    return context;
  }

  private async indexOf(context: SitemapChannelContext): Promise<SitemapIndexAnswer> {
    if (context.advertised !== 'yes') return { state: 'none' };
    const files = await this.servedFiles(context);
    if (files === null) return { state: 'pending' };
    // An index naming no sitemap is invalid.
    if (files.length === 0) return { state: 'none' };
    return {
      state: 'ready',
      payload: renderSitemapIndex(files.map((file) => ({ url: `${context.origin}/${fileName(file)}`, lastModified: file.content_changed_at }))),
    };
  }

  /** The served files a crawler may have, by type code then part; `null` when nothing was ever built. */
  private async servedFiles(context: SitemapChannelContext): Promise<FileRow[] | null> {
    if (!this.deps.work.queued) await this.deps.work.ensureFresh(context);
    const generation = (await this.adminState(context.channel.id))?.served_generation ?? null;
    if (generation === null) {
      if (this.deps.work.queued) await this.deps.work.requestFirstBuild(context.channel.id);
      return null;
    }
    return (await this.fileRows(context.channel.id, generation)).filter((file) => file.url_count > 0 && this.deps.isPresent(file.contributor_module_id));
  }

  /** Every column but the payload, which is megabytes. */
  private async fileRows(channelId: string, generation: number): Promise<FileRow[]> {
    return this.deps.emFactory().execute<FileRow[]>(
      `select type, part, contributor_module_id, url_count, byte_size, content_changed_at, rendered_at from sitemap_file
        where sales_channel_id = ? and generation = ? order by type collate "C", part`,
      [channelId, generation],
    );
  }

  private async adminState(channelId: string): Promise<AdminStateRow | undefined> {
    const rows = await this.deps.emFactory().execute<AdminStateRow[]>(
      `select s.served_generation, s.status, s.last_built_at, s.last_failed_at, s.last_error, s.last_failure_code, s.last_failure_type,
              s.last_failure_module, c.mismatch_host, c.mismatch_at, c.mismatch_configured_host, c.match_at
         from sitemap_channel_state s left join sitemap_channel_host_check c on c.sales_channel_id = s.sales_channel_id
        where s.sales_channel_id = ?`,
      [channelId],
    );
    return rows[0];
  }

  private async statusOf(context: SitemapChannelContext, active: readonly SitemapChannelContext[]): Promise<SitemapChannelStatus> {
    const state = await this.adminState(context.channel.id);
    const served = state?.served_generation ?? null;
    const files = served === null ? [] : await this.fileRows(context.channel.id, served);
    const builtAt = iso(state?.last_built_at);
    const sum = (column: 'url_count' | 'byte_size') => (served === null ? null : files.reduce((total, file) => total + file[column], 0));
    const configured = context.address.source === 'fallback' ? null : new URL(context.origin).host;
    return {
      salesChannelCode: context.channel.code,
      salesChannelName: context.name['en-US'] ?? Object.values(context.name)[0] ?? context.channel.code,
      storefrontUrl: context.address.url,
      storefrontUrlSource: context.address.source,
      generatedAt: builtAt,
      urlCount: sum('url_count'),
      byteSize: sum('byte_size'),
      state: state === undefined || state.status === 'idle' ? (served === null ? 'not_built' : 'built') : state.status,
      advertised: context.advertised,
      lastFailedAt: iso(state?.last_failed_at),
      lastError: state?.last_error ?? null,
      failureCode: state?.last_failure_code ?? null,
      missingSource:
        state?.last_failure_type != null && state.last_failure_module !== null
          ? { type: state.last_failure_type, contributorModuleId: state.last_failure_module }
          : null,
      servedGeneratedAt: builtAt,
      servedAgeSeconds: builtAt === null ? null : Math.max(0, Math.floor((this.now() - Date.parse(builtAt)) / 1_000)),
      hostCheck: {
        state: this.hostCheckState(state, new URL(context.origin).host),
        configuredHost: configured,
        seenHost: state?.mismatch_host ?? null,
        lastMismatchAt: iso(state?.mismatch_at),
        lastMatchAt: iso(state?.match_at),
      },
      fileCount: files.filter((file) => file.url_count > 0).length,
      indexUrl: `${context.origin}/sitemap.xml`,
      sharedHostWith:
        configured === null
          ? []
          : active
              .filter((other) => other.channel.id !== context.channel.id && other.address.source !== 'fallback' && new URL(other.origin).host === configured)
              .map((other) => other.channel.code),
    };
  }

  /**
   * FR-065 as ruled on 2026-12-25. A mismatch is reported first, because traffic can be mixed: some
   * requests on the configured host and some on another. It clears once a match has been seen after
   * it and no mismatch for {@link HOST_CHECK_CLEAR_AFTER_MS}; with no later match it stands for the
   * whole window. A mismatch recorded while another host was configured is not reported: it says
   * nothing about the present setting. A row from before that host was kept (`null`) still counts.
   */
  private hostCheckState(state: AdminStateRow | undefined, configuredHost: string): SitemapHostCheckState {
    const age = (at: Date | string | null | undefined) => (at == null ? Number.POSITIVE_INFINITY : this.now() - new Date(at).getTime());
    const recordedAgainst = state?.mismatch_configured_host ?? null;
    const mismatchAge = recordedAgainst === null || bareHost(recordedAgainst) === bareHost(configuredHost) ? age(state?.mismatch_at) : Number.POSITIVE_INFINITY;
    const matchAge = age(state?.match_at);
    if (mismatchAge < HOST_CHECK_WINDOW_MS && (mismatchAge < HOST_CHECK_CLEAR_AFTER_MS || matchAge >= mismatchAge)) return 'mismatch';
    return matchAge < HOST_CHECK_WINDOW_MS ? 'ok' : 'unchecked';
  }

  /**
   * Compare the host the storefront was asked on with the configured one, and remember it for the
   * operator at most once a minute per process. The header is only compared: it never chooses the
   * channel and never reaches a stamped address.
   */
  private async checkHost(context: SitemapChannelContext, header: string | undefined): Promise<SitemapHostCheck> {
    if (header === undefined || header.trim() === '') return 'unchecked';
    const seen = header.trim().toLowerCase();
    const configured = new URL(context.origin).host;
    const matches = bareHost(seen) === bareHost(configured);
    const id = context.channel.id;
    const key = `${id}:${matches ? 'match' : 'mismatch'}`;
    if (this.now() - (this.hostWrittenAt.get(key) ?? Number.NEGATIVE_INFINITY) < HOST_CHECK_WRITE_EVERY_MS) return matches ? 'ok' : 'mismatch';
    this.hostWrittenAt.set(key, this.now());
    const em = this.deps.emFactory();
    await em.execute(`insert into sitemap_channel_state (sales_channel_id) values (?) on conflict do nothing`, [id]);
    if (matches) {
      await em.execute(
        `insert into sitemap_channel_host_check (sales_channel_id, match_at) values (?, now())
         on conflict (sales_channel_id) do update set match_at = now()`,
        [id],
      );
      return 'ok';
    }
    const host = HOST_RE.test(seen) ? seen : 'invalid';
    await em.execute(
      `insert into sitemap_channel_host_check (sales_channel_id, mismatch_host, mismatch_at, mismatch_configured_host) values (?, ?, now(), ?)
       on conflict (sales_channel_id) do update
         set mismatch_host = excluded.mismatch_host, mismatch_at = now(), mismatch_configured_host = excluded.mismatch_configured_host`,
      [id, host, configured],
    );
    this.deps.log.warn(
      { module: 'seo', event: 'seo.sitemap.host_mismatch', salesChannelId: id, salesChannelCode: context.channel.code, seenHost: host, configuredHost: configured },
      'seo: a sitemap was requested on a host other than the channel’s storefront address',
    );
    return 'mismatch';
  }
}

/** A host as compared: lower case, without a default port or a trailing dot. */
function bareHost(host: string): string {
  return host.toLowerCase().replace(/:(?:80|443)$/, '').replace(/\.$/, '');
}

/** The type and part a stored file's name gives; `null` for any other name. */
function fileAddress(name: string): RegExpExecArray | null {
  return SITEMAP_FILE_NAME_RE.test(name) ? /^sitemap-([a-z0-9]+)-([0-9]+)\.xml$/.exec(name) : null;
}

function fileName(file: Pick<FileRow, 'type' | 'part'>): string {
  return `sitemap-${file.type}-${file.part}.xml`;
}

function iso(at: Date | string | null | undefined): string | null {
  return at == null ? null : new Date(at).toISOString();
}
