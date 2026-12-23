import { createHash } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { SitemapEntity, SitemapEntry } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SitemapRedirectFilter } from './sitemap-redirect-filter.js';
import { sitemapLoc } from './sitemap-renderer.js';

/**
 * Steps 3 – 5 of the sitemap pipeline (`specs/217-sitemap-index/research.md` R-6): redirects,
 * indexability, duplicates. They run over **every** source's entries and over the storefront's fixed
 * pages, with no branch on a type, so a source cannot forget one and cannot opt out (FR-028).
 */

/** May a search engine list each address? The one seam per-page robots values plug into (issue #2689). */
export type SitemapIndexability = (salesChannelId: string, entries: readonly SitemapEntry[]) => Promise<readonly boolean[]>;

/** Today no page carries a robots value of its own: every address is listed. */
export const everyPageIndexable: SitemapIndexability = async (_salesChannelId, entries) => entries.map(() => true);

/**
 * The addresses one pass has listed, as 64-bit hashes in an open-addressed table, each with the type
 * that listed it: 18 bytes or so per address, where a `Set` of strings would hold the sitemap itself.
 */
export class ListedAddresses {
  private hashes = new BigUint64Array(1 << 12);
  private owners = new Uint8Array(1 << 12);
  private readonly types: string[] = [];
  private size = 0;

  /** Record `loc` for `type`, or answer the type that listed it first. */
  add(loc: string, type: string): string | null {
    if ((this.size + 1) * 2 > this.hashes.length) this.grow();
    // Zero marks a free slot.
    const hash = createHash('sha256').update(loc).digest().readBigUInt64LE(0) || 1n;
    const slot = this.slotOf(hash);
    if (this.hashes[slot] !== 0n) return this.types[this.owners[slot]!]!;
    let owner = this.types.indexOf(type);
    if (owner === -1) owner = this.types.push(type) - 1;
    this.hashes[slot] = hash;
    this.owners[slot] = owner;
    this.size += 1;
    return null;
  }

  private slotOf(hash: bigint): number {
    const mask = this.hashes.length - 1;
    let slot = Number(hash & BigInt(mask));
    while (this.hashes[slot] !== 0n && this.hashes[slot] !== hash) slot = (slot + 1) & mask;
    return slot;
  }

  private grow(): void {
    const { hashes, owners } = this;
    this.hashes = new BigUint64Array(hashes.length * 2);
    this.owners = new Uint8Array(hashes.length * 2);
    hashes.forEach((hash, index) => {
      if (hash === 0n) return;
      const slot = this.slotOf(hash);
      this.hashes[slot] = hash;
      this.owners[slot] = owners[index]!;
    });
  }
}

/**
 * The items, letting everything else in the process run after every so many: a file is ten thousand
 * addresses, and the process that builds it may be the one that answers requests.
 */
export async function* inTurns<T>(items: readonly T[], size = 500): AsyncGenerator<T> {
  for (let from = 0; from < items.length; from += size) {
    if (from > 0) await nextTurn();
    yield* items.slice(from, from + size);
  }
}

export interface SitemapPipelineDeps {
  readonly redirectFilter: SitemapRedirectFilter;
  readonly indexability: SitemapIndexability;
  readonly log: Pick<PlatformLogger, 'warn'>;
}

export interface SitemapPipelineInput {
  readonly salesChannelId: string;
  readonly origin: string;
  readonly defaultLanguage: string;
  readonly type: string;
  /** Every address listed so far in this pass, of every type. */
  readonly listed: ListedAddresses;
}

export class SitemapPipeline {
  constructor(private readonly deps: SitemapPipelineDeps) {}

  /** The entities of one file with what may be listed left in them. One redirect question per call. */
  async filter(input: SitemapPipelineInput, entities: readonly SitemapEntity[]): Promise<SitemapEntity[]> {
    const candidates = entities.flatMap((entity) =>
      entity.entries.map((entry) => ({
        entry,
        address: { languageCode: entry.languageCode, logicalPath: entry.logicalPath, rawPath: entry.path },
      })),
    );
    const live = (await this.deps.redirectFilter(input.salesChannelId, candidates)).map(({ entry }) => entry);
    const indexable = await this.deps.indexability(input.salesChannelId, live);
    const kept = new Set(live.filter((_entry, index) => indexable[index] === true));
    await this.dropDuplicates(input, entities, kept);
    return entities.flatMap((entity) => {
      const entries = entity.entries.filter((entry) => kept.has(entry));
      if (entries.length === 0) return [];
      if (entries.length === entity.entries.length) return [entity];
      return [{ ...entity, entries, xDefaultPath: this.xDefault(input, entity, kept) }];
    });
  }

  private async dropDuplicates(input: SitemapPipelineInput, entities: readonly SitemapEntity[], kept: Set<SitemapEntry>): Promise<void> {
    const duplicates = new Map<string, { count: number; loc: string }>();
    for await (const entry of inTurns(entities.flatMap((entity) => entity.entries))) {
      if (!kept.has(entry)) continue;
      const loc = sitemapLoc(input.origin, entry.path);
      const alsoIn = input.listed.add(loc, input.type);
      if (alsoIn === null) continue;
      kept.delete(entry);
      const seen = duplicates.get(alsoIn);
      duplicates.set(alsoIn, { count: (seen?.count ?? 0) + 1, loc: seen?.loc ?? loc });
    }
    for (const [alsoIn, { count, loc }] of duplicates) {
      this.deps.log.warn(
        { module: 'seo', event: 'seo.sitemap.duplicate_address', salesChannelId: input.salesChannelId, type: input.type, alsoIn, count, loc },
        'seo: addresses already listed in the sitemap were left out',
      );
    }
  }

  /** `x-default` goes with the default language's version: an alternate never names an omitted address. */
  private xDefault(input: SitemapPipelineInput, entity: SitemapEntity, kept: ReadonlySet<SitemapEntry>): string | null {
    const omitted = entity.entries.some(
      (entry) => !kept.has(entry) && (entry.languageCode === input.defaultLanguage || entry.path === entity.xDefaultPath),
    );
    return omitted ? null : entity.xDefaultPath;
  }
}
