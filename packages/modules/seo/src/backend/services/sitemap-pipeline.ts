import { createHash } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { sameLanguage, type SeoEntityType, type SitemapEntity, type SitemapEntry, type SitemapSourceChannel } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SitemapRedirectFilter, SitemapRedirectFilterEntry } from './sitemap-redirect-filter.js';
import { sitemapLoc } from './sitemap-renderer.js';

/**
 * Steps 3 – 5 of the sitemap pipeline (`specs/217-sitemap-index/research.md` R-6): redirects,
 * indexability, duplicates. They run over **every** source's entries and over the storefront's fixed
 * pages, with no branch on a type, so a source cannot forget one and cannot opt out (FR-028).
 */

/** One rendered part as step 4 sees it. */
export interface SitemapIndexabilityPart {
  readonly channel: SitemapSourceChannel;
  /** The source's `seoEntityType`; `undefined` for a source without one and for the storefront pages. */
  readonly seoEntityType: SeoEntityType | undefined;
  /** The part's entities, each with the entries the redirect step kept; none is left empty. */
  readonly entities: readonly SitemapEntity[];
}

/**
 * Step 4 — which of the part's entries a search engine must not be offered. The one seam per-page
 * robots values and canonical overrides plug into (issue #2689; `specs/220-page-robots-canonical/`,
 * `sitemap-indexability.ts`).
 */
export type SitemapIndexability = (part: SitemapIndexabilityPart) => Promise<ReadonlySet<SitemapEntry>>;

/** Every address is listed: the step where no page directive applies. */
export const everyPageIndexable: SitemapIndexability = async () => new Set();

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
  readonly channel: SitemapSourceChannel;
  readonly origin: string;
  readonly type: string;
  /** The source's `seoEntityType`, the type whose page directives apply to its entities. */
  readonly seoEntityType?: SeoEntityType;
  /** Every address listed so far in this pass, of every type. */
  readonly listed: ListedAddresses;
}

export class SitemapPipeline {
  constructor(private readonly deps: SitemapPipelineDeps) {}

  /** The entities of one file with what may be listed left in them. One redirect question per call. */
  async filter(input: SitemapPipelineInput, entities: readonly SitemapEntity[]): Promise<SitemapEntity[]> {
    const versions = entities.flatMap((entity) =>
      entity.entries.map((entry) => ({
        entry,
        address: { languageCode: entry.languageCode, logicalPath: entry.logicalPath, rawPath: entry.path },
      })),
    );
    // Issue #3095 — an `x-default` that is an address of its own (the default language carries a
    // prefix) is asked about in the same batch, in the default language, as the storefront asks it.
    const ownXDefaults = entities.flatMap((entity) => {
      const path = entity.xDefaultPath;
      if (path === null || entity.entries.some((entry) => entry.path === path)) return [];
      return [{ entity, address: { languageCode: input.channel.defaultLanguage, logicalPath: path, rawPath: path } }];
    });
    const answered = await this.deps.redirectFilter<SitemapRedirectFilterEntry & { entry?: SitemapEntry; entity?: SitemapEntity }>(
      input.channel.id,
      [...versions, ...ownXDefaults],
    );
    const kept = new Set(answered.flatMap(({ entry }) => (entry === undefined ? [] : [entry])));
    const keptXDefault = new Set(answered.flatMap(({ entity }) => (entity === undefined ? [] : [entity])));
    const redirectedXDefault = new Set(ownXDefaults.map(({ entity }) => entity).filter((entity) => !keptXDefault.has(entity)));
    const unlisted = await this.deps.indexability({
      channel: input.channel,
      seoEntityType: input.seoEntityType,
      entities: entities.flatMap((entity) => {
        const entries = entity.entries.filter((entry) => kept.has(entry));
        if (entries.length === 0) return [];
        return [entries.length === entity.entries.length ? entity : { ...entity, entries }];
      }),
    });
    for (const entry of unlisted) kept.delete(entry);
    await this.dropDuplicates(input, entities, kept);
    return entities.flatMap((entity) => {
      const entries = entity.entries.filter((entry) => kept.has(entry));
      if (entries.length === 0) return [];
      if (redirectedXDefault.has(entity)) return [{ ...entity, entries, xDefaultPath: null }];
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
        { module: 'seo', event: 'seo.sitemap.duplicate_address', salesChannelId: input.channel.id, type: input.type, alsoIn, count, loc },
        'seo: addresses already listed in the sitemap were left out',
      );
    }
  }

  /** `x-default` goes with the default language's version: an alternate never names an omitted address. */
  private xDefault(input: SitemapPipelineInput, entity: SitemapEntity, kept: ReadonlySet<SitemapEntry>): string | null {
    const omitted = entity.entries.some(
      (entry) => !kept.has(entry) && (sameLanguage(entry.languageCode, input.channel.defaultLanguage) || entry.path === entity.xDefaultPath),
    );
    return omitted ? null : entity.xDefaultPath;
  }
}
