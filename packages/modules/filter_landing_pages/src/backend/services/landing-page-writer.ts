import {
  ERROR_CODES,
  FILTER_LANDING_PAGES_PER_CHANNEL_MAX,
  PAGE_BUILDER_CONTENT_MAX_BYTES,
  canonicalLandingFilters,
  contentAssetIds,
  isLandingSlug,
  landingFilterSignature,
  normalizeLandingSlug,
  unlinkableAssetIds,
  type AssetReadPort,
  type CanonicalLandingFilter,
  type CatalogAttributeView,
  type CreateFilterLandingPageRequest,
  type ErrorCode,
  type FilterLandingPageRefusal,
  type UpdateFilterLandingPageRequest,
} from '@endora-commerce/contracts';
import { findBlockCssRefusalInTrees } from '@endora-commerce/page-builder-core/block-css';
import { HttpError } from '@endora-commerce/platform/http';
import { landingFilterProblems } from './landing-page-validity.js';

/**
 * What a landing page create or update must hold before its Command writes
 * (`specs/218-filter-landing-pages/` FR-001 – FR-005; rulings OQ-1, OQ-4; `contracts/admin-api.md` §2).
 *
 * `check` collects **every** refusal with the field it concerns — what `validate` answers — and
 * `prepareCreate` / `prepareUpdate` throw the first of them as the save's answer. The database
 * indexes of the migration hold the same uniqueness under concurrency; this is what names the holder.
 */

/** The page another save would collide with. */
export interface LandingPageHolder {
  readonly id: string;
  readonly code: string;
}

/** The persisted half of the checks — the module's own tables. */
export interface LandingPageStore {
  holderOfCode(channelId: string, code: string, exceptId: string | null): Promise<LandingPageHolder | null>;
  holderOfSignature(channelId: string, categoryId: string, signature: string, exceptId: string | null): Promise<LandingPageHolder | null>;
  /** Languages in the channel's spelling, slugs normalised; compares the language case-insensitively. */
  holdersOfSlugs(
    channelId: string,
    categoryId: string,
    slugs: ReadonlyArray<{ languageCode: string; slug: string }>,
    exceptId: string | null,
  ): Promise<Array<{ languageCode: string; slug: string } & LandingPageHolder>>;
  countInChannel(channelId: string): Promise<number>;
  /** Every Page Builder document the page's versions store. */
  storedDocuments(pageId: string): Promise<unknown[]>;
}

/** The channel as the writer needs it, from `salesChannelResolutionPort`. */
export interface LandingWriterChannel {
  readonly id: string;
  readonly code: string;
  readonly languages: readonly string[];
  readonly defaultLanguage: string;
}

export interface LandingPageWriterDeps {
  readonly store: LandingPageStore;
  readonly channel: (id: string) => Promise<LandingWriterChannel | null>;
  /** True for a category that exists and is not deleted. */
  readonly categoryExists: (id: string) => Promise<boolean>;
  /** Every catalogue attribute — `catalogAttributeReadPort.listAll()`, so a missing and a non-filterable one are told apart. */
  readonly attributes: () => Promise<readonly CatalogAttributeView[]>;
  /** `assetReadPort`: which library files the caller may see, so may link from a document. */
  readonly assets: Pick<AssetReadPort, 'visibleToCaller'>;
}

/** The page an update concerns: its channel and category are fixed once created. */
export interface ExistingLandingPage {
  readonly id: string;
  readonly salesChannelId: string;
  readonly categoryId: string;
}

export interface PreparedLandingPageLanguage {
  /** In the channel's spelling. */
  readonly languageCode: string;
  /** Normalised: NFC, lower case. */
  readonly slug: string;
  readonly title: string;
  readonly metaDescription: string | null;
  readonly heading: string;
  readonly introContent: Record<string, unknown> | null;
  readonly footerContent: Record<string, unknown> | null;
}

export interface PreparedLandingPage {
  readonly salesChannelId: string;
  readonly categoryId: string;
  readonly code: string;
  readonly filters: CanonicalLandingFilter[];
  readonly filterSignature: string;
  readonly isActive: boolean;
  readonly position: number;
  readonly languages: PreparedLandingPageLanguage[];
}

type LandingInput = Omit<CreateFilterLandingPageRequest, 'salesChannelId' | 'categoryId'> &
  Partial<Pick<CreateFilterLandingPageRequest, 'salesChannelId' | 'categoryId'>>;

/** A refusal with the status the save answers it with. */
interface StatusedRefusal extends FilterLandingPageRefusal {
  readonly status: number;
  readonly message: string;
}

export interface LandingCheckResult {
  readonly refusals: FilterLandingPageRefusal[];
  /** Null when anything was refused. */
  readonly prepared: PreparedLandingPage | null;
}

/** The UTF-8 size of a stored Page Builder document, as category content is measured. */
export function pageBuilderDocumentBytes(document: unknown): number {
  return document === null || document === undefined ? 0 : Buffer.byteLength(JSON.stringify(document), 'utf8');
}

/**
 * How an update's `languages` — the complete set — meets the stored versions: a language matched
 * case-insensitively is updated, a new one created, one left out removed.
 */
export function planVersions(
  existing: ReadonlyArray<{ id: string; languageCode: string }>,
  requested: ReadonlyArray<{ languageCode: string }>,
): { update: Array<{ id: string; index: number }>; create: Array<{ index: number }>; remove: string[] } {
  const byLanguage = new Map(existing.map((version) => [version.languageCode.toLowerCase(), version.id]));
  const update: Array<{ id: string; index: number }> = [];
  const create: Array<{ index: number }> = [];
  const kept = new Set<string>();
  requested.forEach((version, index) => {
    const id = byLanguage.get(version.languageCode.toLowerCase());
    if (id === undefined) create.push({ index });
    else {
      update.push({ id, index });
      kept.add(id);
    }
  });
  return { update, create, remove: existing.filter((version) => !kept.has(version.id)).map((version) => version.id) };
}

export class LandingPageWriter {
  constructor(private readonly deps: LandingPageWriterDeps) {}

  /** Every refusal of a create (`existing` null) or an update, and the prepared page when there is none. */
  async check(input: LandingInput, existing: ExistingLandingPage | null): Promise<LandingCheckResult> {
    const { refusals, prepared } = await this.collect(input, existing);
    return { refusals: refusals.map(({ code, field, details }) => ({ code, field, details })), prepared };
  }

  async prepareCreate(input: CreateFilterLandingPageRequest): Promise<PreparedLandingPage> {
    return this.prepare(input, null);
  }

  async prepareUpdate(existing: ExistingLandingPage, input: UpdateFilterLandingPageRequest): Promise<PreparedLandingPage> {
    return this.prepare(input, existing);
  }

  private async prepare(input: LandingInput, existing: ExistingLandingPage | null): Promise<PreparedLandingPage> {
    const { refusals, prepared } = await this.collect(input, existing);
    const first = refusals[0];
    // The save answers the field too, as `validate` does, so the editor shows the refusal under the
    // input it concerns — the language version and the document slot of a Page Builder refusal.
    if (first !== undefined) throw new HttpError(first.status, first.code as ErrorCode, first.message, { ...first.details, field: first.field });
    return prepared!;
  }

  private async collect(
    input: LandingInput,
    existing: ExistingLandingPage | null,
  ): Promise<{ refusals: StatusedRefusal[]; prepared: PreparedLandingPage | null }> {
    const refusals: StatusedRefusal[] = [];
    const refuse = (status: number, code: ErrorCode, field: string, message: string, details: Record<string, unknown> = {}): void => {
      refusals.push({ status, code, field, message, details });
    };
    const salesChannelId = existing?.salesChannelId ?? input.salesChannelId ?? '';
    const categoryId = existing?.categoryId ?? input.categoryId ?? '';
    const exceptId = existing?.id ?? null;

    const channel = await this.deps.channel(salesChannelId);
    if (channel === null) {
      refuse(422, ERROR_CODES.UNKNOWN_SALES_CHANNEL, 'salesChannelId', 'The sales channel does not exist.', { salesChannelId });
    }

    // A page whose category was deleted afterwards stays editable (it is shown as needing
    // attention), so the category is checked when the page is created.
    if (existing === null && !(await this.deps.categoryExists(categoryId))) {
      refuse(422, ERROR_CODES.FILTER_LANDING_PAGE_CATEGORY_UNKNOWN, 'categoryId', 'The category does not exist.', { categoryId });
    }

    // Languages: offered by the channel, stored in its spelling; slugs normalised and in the grammar.
    const languages: PreparedLandingPageLanguage[] = [];
    const slugsToCheck: Array<{ languageCode: string; slug: string; index: number }> = [];
    input.languages.forEach((version, index) => {
      const languageCode = channel?.languages.find((offered) => offered.toLowerCase() === version.languageCode.toLowerCase());
      if (channel !== null && languageCode === undefined) {
        refuse(422, ERROR_CODES.FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED, `languages.${index}.languageCode`, 'The sales channel does not offer this language.', {
          languageCode: version.languageCode,
        });
      }
      const spelled = languageCode ?? version.languageCode;
      const slug = normalizeLandingSlug(version.slug);
      if (!isLandingSlug(slug)) {
        refuse(422, ERROR_CODES.FILTER_LANDING_PAGE_SLUG_INVALID, `languages.${index}.slug`, 'The address is not in the slug grammar.', {
          languageCode: spelled,
          slug: version.slug,
        });
      } else if (languageCode !== undefined) {
        slugsToCheck.push({ languageCode, slug, index });
      }
      for (const key of ['introContent', 'footerContent'] as const) {
        if (pageBuilderDocumentBytes(version[key]) > PAGE_BUILDER_CONTENT_MAX_BYTES) {
          refuse(400, ERROR_CODES.VALIDATION_FAILED, `languages.${index}.${key}`, `Landing page content must not exceed ${PAGE_BUILDER_CONTENT_MAX_BYTES} bytes.`, {
            languageCode: spelled,
            limit: PAGE_BUILDER_CONTENT_MAX_BYTES,
          });
          continue;
        }
        // As every other Page Builder content (spec 195 FR-005): CSS the render would drop, or that
        // would leave its block, is never stored.
        const css = findBlockCssRefusalInTrees({ [spelled]: version[key] });
        if (css !== null) {
          refuse(
            422,
            ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID,
            `languages.${index}.${key}`,
            `The custom CSS of a ${css.blockType} block cannot be saved (${css.reason}: ${css.construct}).`,
            { languageCode: spelled, blockType: css.blockType, reason: css.reason, construct: css.construct, line: css.line ?? 1, column: css.column ?? 1 },
          );
        }
      }
      languages.push({
        languageCode: spelled,
        slug,
        title: version.title,
        metaDescription: version.metaDescription ?? null,
        heading: version.heading,
        introContent: version.introContent ?? null,
        footerContent: version.footerContent ?? null,
      });
    });

    await this.refuseUnlinkableAssets(input, exceptId, refuse);

    for (const problem of landingFilterProblems(input.filters, await this.deps.attributes())) {
      refuse(422, ERROR_CODES.FILTER_LANDING_PAGE_FILTER_INVALID, problem.field, 'A filter value cannot be used.', {
        attributeKey: problem.attributeKey,
        ...(problem.value === undefined ? {} : { value: problem.value }),
        reason: problem.reason,
      });
    }
    const filters = canonicalLandingFilters(input.filters);
    const filterSignature = landingFilterSignature(filters);

    if (channel !== null) {
      const { store } = this.deps;
      const codeHolder = await store.holderOfCode(channel.id, input.code, exceptId);
      if (codeHolder !== null) {
        refuse(409, ERROR_CODES.FILTER_LANDING_PAGE_CODE_TAKEN, 'code', 'Another landing page of this sales channel already has this code.', {
          holderId: codeHolder.id,
          holderCode: codeHolder.code,
        });
      }
      const signatureHolder = await store.holderOfSignature(channel.id, categoryId, filterSignature, exceptId);
      if (signatureHolder !== null) {
        refuse(409, ERROR_CODES.FILTER_LANDING_PAGE_DUPLICATE_FILTERS, 'filters', 'Another landing page already has this category and these filter values.', {
          holderId: signatureHolder.id,
          holderCode: signatureHolder.code,
        });
      }
      if (slugsToCheck.length > 0) {
        const holders = await store.holdersOfSlugs(
          channel.id,
          categoryId,
          slugsToCheck.map(({ languageCode, slug }) => ({ languageCode, slug })),
          exceptId,
        );
        for (const holder of holders) {
          const at = slugsToCheck.find((entry) => entry.languageCode.toLowerCase() === holder.languageCode.toLowerCase() && entry.slug === holder.slug);
          refuse(409, ERROR_CODES.FILTER_LANDING_PAGE_SLUG_TAKEN, `languages.${at?.index ?? 0}.slug`, 'Another landing page of this category already uses this address.', {
            languageCode: at?.languageCode ?? holder.languageCode,
            slug: holder.slug,
            holderId: holder.id,
            holderCode: holder.code,
          });
        }
      }
      if (existing === null && (await store.countInChannel(channel.id)) >= FILTER_LANDING_PAGES_PER_CHANNEL_MAX) {
        refuse(409, ERROR_CODES.FILTER_LANDING_PAGE_LIMIT_REACHED, 'salesChannelId', 'This sales channel already has the most landing pages it may have.', {
          limit: FILTER_LANDING_PAGES_PER_CHANNEL_MAX,
        });
      }
    }

    if (refusals.length > 0) return { refusals, prepared: null };
    return {
      refusals,
      prepared: {
        salesChannelId: channel!.id,
        categoryId,
        code: input.code,
        filters,
        filterSignature,
        isActive: input.isActive,
        position: input.position,
        languages,
      },
    };
  }

  /**
   * Refuses a library file a document newly embeds and the caller may not see — a hidden one and a
   * missing one alike (issue #544; `specs/166-asset-reference-visibility/` FR-006): a landing page is
   * an unrestricted reference, so the file would be shown to everyone. A file the page already stores,
   * in any version, is its own reference and is not asked about.
   */
  private async refuseUnlinkableAssets(
    input: LandingInput,
    pageId: string | null,
    refuse: (status: number, code: ErrorCode, field: string, message: string, details?: Record<string, unknown>) => void,
  ): Promise<void> {
    const embedded = input.languages.flatMap((version, index) =>
      (['introContent', 'footerContent'] as const).map((key) => ({ field: `languages.${index}.${key}`, ids: contentAssetIds(version[key]) })),
    );
    const proposed = new Set(embedded.flatMap(({ ids }) => [...ids]));
    if (proposed.size === 0) return;
    const stored = pageId === null ? [] : await this.deps.store.storedDocuments(pageId);
    for (const assetId of await unlinkableAssetIds(this.deps.assets, proposed, contentAssetIds(stored))) {
      const at = embedded.find(({ ids }) => [...ids].some((id) => id.trim().toLowerCase() === assetId))!;
      refuse(404, ERROR_CODES.ASSET_NOT_FOUND, at.field, `Asset ${assetId} not found.`, { assetId });
    }
  }
}
