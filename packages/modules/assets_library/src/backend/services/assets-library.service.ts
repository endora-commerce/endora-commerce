// AssetsLibraryService — public facade. US1 fills upload / get / list /
// patch / setVisibility / resolveUrl. US2 will fill softDelete / restore /
// move. US3 brings cloud adapters online.

import { Readable } from 'node:stream';
import { LockMode, UniqueConstraintViolationException } from '@mikro-orm/core';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  validateAssetPermalink,
  type AdminUserReadPort,
  type AssetDetail,
  type AssetReplaceInput,
  type AssetPreviousVersion,
  type AssetSummary,
  type TranslationLanguage,
  isUuidShape,
} from '@endora-commerce/contracts';
import { escapeLikePattern } from '@endora-commerce/contracts';
import { Asset } from '../entities/asset.entity.js';
import {
  AssetPermalinkRelease,
  type AssetPermalinkReleaseReason,
} from '../entities/asset-permalink-release.entity.js';
import { HttpError } from '@endora-commerce/platform/http';
import { assetNotFound, type AssetVisibility } from './asset-visibility.js';
import { assetIdsAmong, idNotAmong } from './asset-id-sets.js';
import type { AdapterRegistry } from './storage/adapter-registry.js';
import type { AssetReferenceRegistry } from './reference-registry.js';
import { UploadPipeline, type UploadInput, type UploadPolicy } from './upload-pipeline.js';
import { permalinkUrl, signedResponseHeaders, versionedAssetUrl } from './asset-urls.js';
import {
  isReplaceableInPlace,
  replaceAssetFile,
  restorePreviousVersion,
  type AssetReplaceDeps,
  type ReplaceAssetFileInput,
  type RestorePreviousVersionInput,
} from './asset-replace.js';
import { ObjectCleanupLedger } from './object-cleanup-ledger.js';
import {
  makeMoveAssetCommand,
  makeMoveManyAssetsCommand,
  makePatchAssetCommand,
  makeRestoreAssetCommand,
  makeSoftDeleteAssetCommand,
} from '../commands/asset.commands.js';

export class NotImplementedYet extends Error {
  override readonly name = 'NotImplementedYet';
  constructor(method: string) {
    super(
      `AssetsLibraryService.${method} is not implemented in this build (later phase / user story).`,
    );
  }
}

export interface AssetsLibraryServiceDeps {
  emFactory: () => EntityManager;
  adapters: AdapterRegistry;
  referenceRegistry: AssetReferenceRegistry;
  /**
   * Which assets the ambient caller may see (`specs/166-asset-reference-visibility/`
   * R-5, R-9, R-11): the list leaves hidden assets out, move-many skips them
   * and a permalink conflict does not name them. An unrestricted caller (the
   * system, the platform wildcard) is answered without a read. Every detail
   * names only the references the caller may see (FR-007, R-8).
   */
  visibility: Pick<AssetVisibility, 'exclusionFor' | 'hiddenAmong' | 'visibleReferences'>;
  /** Upload-policy provider — reads `assets.allowed_file_types` + max-size. */
  loadUploadPolicy: () => Promise<UploadPolicy>;
  /** Live retention setting; omitted by standalone consumers to keep the 30-day default. */
  loadRetentionDays?: () => Promise<number>;
  /**
   * Runs every write of an asset as a Command, which records its one audit
   * entry: an upload, an edit, a soft delete, a restore, a move and a move of
   * many (issue #2474), a replace and a permalink change (feature 156).
   */
  commandBus: Pick<CommandBus, 'run'>;
  /** Where a failed replace compensation is reported. */
  logError?: (message: string, context: Record<string, unknown>) => void;
  /**
   * Names who replaced the previous version. Optional: without it the detail
   * answers `replacedBy: null` (specs/156-asset-stable-url/ research R-14).
   */
  adminUsers?: Pick<AdminUserReadPort, 'findById'>;
  /**
   * Issue #363 — told, after a write has committed, which assets now render
   * differently wherever they are embedded: new bytes (and with them a new
   * `?v=` marker), a new URL, new rendered details, or a change of being live.
   * `registerModule` binds it to `ASSET_CHANGED_EVENT` on the bus and awaits
   * the dispatch, so the write answers once every cache embedding the asset has
   * dropped it. Optional: a composition that caches no embed needs none.
   */
  announceAssetsChanged?: (assetIds: readonly string[]) => Promise<void>;
  /** The language the records using an asset are named in; {@link AssetsLibraryService.inLanguage} sets it. */
  language?: TranslationLanguage;
}

export interface ListAssetsQuery {
  folderId?: string | null | undefined;
  q?: string | undefined;
  mime?: string | undefined;
  visibility?: 'public' | 'private' | undefined;
  includeDeleted?: boolean | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export class AssetsLibraryService {
  private readonly pipeline: UploadPipeline;

  constructor(private readonly deps: AssetsLibraryServiceDeps) {
    this.pipeline = new UploadPipeline({
      adapters: deps.adapters,
      loadPolicy: deps.loadUploadPolicy,
      commandBus: deps.commandBus,
    });
  }

  /**
   * This service answering one reader: every detail and every refusal names the records using an
   * asset in `language` (issue #2730). A module calling through the port has no reader and reads
   * the English names.
   */
  inLanguage(language: TranslationLanguage): AssetsLibraryService {
    return new AssetsLibraryService({ ...this.deps, language });
  }

  /**
   * Replace the asset's file in place — same id, same storage key, same URLs
   * (specs/156-asset-stable-url/ FR-001 – FR-010). Runs Command `asset.replace`.
   *
   * Published as `AssetsLibraryPort.replace` (issue #694): a module hands the
   * contract's `AssetUploadStream`, any async iterable of bytes, and it is read
   * as a Node stream from here on; a Node stream passes through unchanged. Only
   * the contract's members are forwarded, so nothing a caller adds to the input
   * — the route's `afterStaged` hook included — reaches the replace sequence.
   */
  async replace(input: AssetReplaceInput): Promise<AssetDetail> {
    return this.#replace({
      assetId: input.assetId,
      filename: input.filename,
      declaredMime: input.declaredMime,
      stream: input.stream instanceof Readable ? input.stream : Readable.from(input.stream),
      declaredSize: input.declaredSize,
      ...(input.expectedContentVersion !== undefined
        ? { expectedContentVersion: input.expectedContentVersion }
        : {}),
    });
  }

  /**
   * The admin route's replace: the multipart part as a Node stream, and the
   * `afterStaged` hook through which the route reads the rest of the request,
   * so a guard field sent after the file refuses the replace. Not on the port.
   */
  async replaceFromRoute(input: ReplaceAssetFileInput): Promise<AssetDetail> {
    return this.#replace(input);
  }

  async #replace(input: ReplaceAssetFileInput): Promise<AssetDetail> {
    const row = await replaceAssetFile(this.#swapDeps(), input);
    await this.#announce(row.id);
    return this.detail(row);
  }

  /**
   * Bring back the kept previous version — a swap with the current file
   * (FR-023). Runs Command `asset.restore_previous_version`.
   */
  async restorePreviousVersion(input: RestorePreviousVersionInput): Promise<AssetDetail> {
    const row = await restorePreviousVersion(this.#swapDeps(), input);
    await this.#announce(row.id);
    return this.detail(row);
  }

  /**
   * Set the asset's permalink (specs/156-asset-stable-url/ FR-014 – FR-019,
   * research R-22). Runs Command `asset.permalink_set`; the same value again is
   * a no-op without an audit row. A name another asset holds is refused; a name
   * a **different** asset held last needs `confirmReuse`, and the audit row
   * records which asset that was.
   */
  async setPermalink(
    assetId: string,
    input: { permalink: string; confirmReuse?: boolean },
  ): Promise<AssetDetail> {
    const verdict = validateAssetPermalink(input.permalink);
    if (!verdict.ok) {
      throw new HttpError(400, ERROR_CODES.ASSET_PERMALINK_INVALID, 'The permalink is not valid.', {
        code: verdict.reason,
      });
    }
    const permalink = input.permalink;
    const lower = permalink.toLowerCase();
    const commandBus = this.deps.commandBus;
    let row: Asset;
    try {
      row = await commandBus.run<Asset>({
        action: 'asset.permalink_set',
        objectType: 'asset',
        objectId: assetId,
        run: async ({ em }) => {
          if (!isUuidShape(assetId)) throw assetNotFound(assetId);
          const a = await em.findOne(Asset, { id: assetId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
          if (!a) throw assetNotFound(assetId);
          refuseSoftDeleted(a);
          const old = a.permalink ?? null;
          if (old === permalink) {
            return { result: a, before: null, after: null, skipAudit: true };
          }
          await this.#refuseTaken(em, assetId, permalink, lower);

          const release = await em.findOne(AssetPermalinkRelease, { permalinkLower: lower });
          let reusedPermalink:
            | { previousAssetId: string; releasedAt: string; reason: AssetPermalinkReleaseReason }
            | null = null;
          if (release && release.assetId !== assetId) {
            if (!input.confirmReuse) {
              throw new HttpError(
                409,
                ERROR_CODES.ASSET_PERMALINK_PREVIOUSLY_USED,
                `The permalink "${permalink}" was used by another file before.`,
                { permalink, releasedAt: release.releasedAt.toISOString() },
              );
            }
            reusedPermalink = {
              previousAssetId: release.assetId,
              releasedAt: release.releasedAt.toISOString(),
              reason: release.reason,
            };
          }
          // The name is held again: it is no longer a previously used one.
          if (release) em.remove(release);
          if (old !== null && old.toLowerCase() !== lower) {
            await this.#release(em, old, assetId, 'changed');
          }
          a.permalink = permalink;
          await em.flush();
          return {
            result: a,
            before: { permalink: old },
            after: { permalink, ...(reusedPermalink ? { reusedPermalink } : {}) },
          };
        },
      });
    } catch (err) {
      // Two requests passed the pre-check together: the unique index decides.
      if (err instanceof UniqueConstraintViolationException) {
        const holders = await this.deps.emFactory().fork().execute<Array<{ id: string }>>(
          'select id::text as id from assets where lower(permalink) = ? and id <> ? limit 1',
          [lower, assetId],
        );
        throw new HttpError(
          409,
          ERROR_CODES.ASSET_PERMALINK_TAKEN,
          `The permalink "${permalink}" is already used by another asset.`,
          { permalink, assetId: await this.#nameableHolder(holders[0]?.id ?? null) },
        );
      }
      throw err;
    }
    await this.#announce(row.id);
    return this.detail(row);
  }

  /** Remove the asset's permalink — Command `asset.permalink_remove`; none set is a no-op. */
  async removePermalink(assetId: string): Promise<AssetDetail> {
    const row = await this.deps.commandBus.run<Asset>({
      action: 'asset.permalink_remove',
      objectType: 'asset',
      objectId: assetId,
      run: async ({ em }) => {
        if (!isUuidShape(assetId)) throw assetNotFound(assetId);
        const a = await em.findOne(Asset, { id: assetId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!a) throw assetNotFound(assetId);
        refuseSoftDeleted(a);
        const old = a.permalink ?? null;
        if (old === null) return { result: a, before: null, after: null, skipAudit: true };
        await this.#release(em, old, assetId, 'removed');
        a.permalink = null;
        await em.flush();
        return { result: a, before: { permalink: old }, after: { permalink: null } };
      },
    });
    await this.#announce(row.id);
    return this.detail(row);
  }

  /** Refuses a name another asset holds, compared case-insensitively. */
  async #refuseTaken(em: EntityManager, assetId: string, permalink: string, lower: string): Promise<void> {
    const rows = await em.execute<Array<{ id: string }>>(
      'select id::text as id from assets where lower(permalink) = ? and id <> ? limit 1',
      [lower, assetId],
    );
    const holder = rows[0];
    if (holder) {
      throw new HttpError(
        409,
        ERROR_CODES.ASSET_PERMALINK_TAKEN,
        `The permalink "${permalink}" is already used by another asset.`,
        { permalink, assetId: await this.#nameableHolder(holder.id) },
      );
    }
  }

  /**
   * The asset holding a permalink, as the conflict may name it: `null` when the
   * caller may not see it (`specs/166-asset-reference-visibility/` R-11). The
   * name lives in one shared namespace, so *taken* cannot be hidden without
   * letting two assets share it — *by which asset* can.
   */
  async #nameableHolder(holderId: string | null): Promise<string | null> {
    if (holderId === null) return null;
    return (await this.deps.visibility.hiddenAmong([holderId])).has(holderId) ? null : holderId;
  }

  /** Records a name that stopped being held, naming its last holder (research R-22). */
  async #release(
    em: EntityManager,
    permalink: string,
    assetId: string,
    reason: AssetPermalinkReleaseReason,
  ): Promise<void> {
    await em.upsert(AssetPermalinkRelease, {
      permalinkLower: permalink.toLowerCase(),
      permalink,
      assetId,
      releasedAt: new Date(),
      reason,
    });
  }

  /** Issue #363 — after the commit, never inside it: a subscriber re-reads the asset. */
  async #announce(assetId: string): Promise<void> {
    await this.deps.announceAssetsChanged?.([assetId]);
  }

  #swapDeps(): AssetReplaceDeps {
    return {
      emFactory: this.deps.emFactory,
      adapters: this.deps.adapters,
      stage: (stageInput) => this.pipeline.stage(stageInput),
      ledger: new ObjectCleanupLedger(this.deps.emFactory),
      commandBus: this.deps.commandBus,
      ...(this.deps.logError ? { logError: this.deps.logError } : {}),
      ...(this.deps.loadRetentionDays ? { loadRetentionDays: this.deps.loadRetentionDays } : {}),
    };
  }

  /**
   * Upload entry point — runs the atomic put + insert + compensating-delete
   * pipeline; the insert is Command `asset.upload` (issue #2474).
   */
  async upload(input: UploadInput): Promise<AssetDetail> {
    const asset = await this.pipeline.run(input);
    return this.detail(asset);
  }

  /** Resolve the serving URL for an asset by id (public or private). */
  /**
   * The embed form of an asset's URL — the stable URL plus `?v=<contentVersion>`
   * for a public asset, the signed URL for a private one (specs/156-asset-stable-url/
   * research R-8). What anything that *embeds* the asset should use; `resolveUrl`
   * stays the stable form.
   */
  async resolveEmbedUrl(assetId: string): Promise<string> {
    const em = this.deps.emFactory();
    if (!isUuidShape(assetId)) throw assetNotFound(assetId);
    const a = await em.findOne(Asset, { id: assetId });
    if (!a) throw assetNotFound(assetId);
    const resolved = await this.resolveUrl(assetId);
    return versionedAssetUrl(resolved.url, a.contentVersion, a.storageBackend);
  }

  async resolveUrl(
    assetId: string,
    opts: { ttlSec?: number; download?: boolean } = {},
  ): Promise<{ url: string; expiresAt: Date | null }> {
    const em = this.deps.emFactory();
    if (!isUuidShape(assetId)) throw assetNotFound(assetId);
    const a = await em.findOne(Asset, { id: assetId });
    if (!a) throw assetNotFound(assetId);
    const adapter = await this.deps.adapters.getForBackend(
      a.storageBackend as 'local' | 's3' | 'gcs' | 'legacy',
    );
    return adapter.resolveUrl({
      locator: a.storageLocator || a.storageUrl,
      visibility: a.visibility,
      ...(opts.ttlSec !== undefined ? { ttlSec: opts.ttlSec } : {}),
      responseHeaders: signedResponseHeaders(a, opts.download === true),
    });
  }

  async getAsset(assetId: string): Promise<AssetDetail> {
    const em = this.deps.emFactory();
    if (!isUuidShape(assetId)) throw assetNotFound(assetId);
    const a = await em.findOne(Asset, { id: assetId });
    if (!a) throw assetNotFound(assetId);
    return this.detail(a);
  }

  async listAssets(query: ListAssetsQuery): Promise<{ data: AssetSummary[]; nextCursor: string | null }> {
    const em = this.deps.emFactory();
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    // Build the predicate as an $and of independent clauses so the search OR
    // (filename/label) does not collide with any other clause on a single
    // top-level `$or` key.
    const clauses: Record<string, unknown>[] = [];
    if (query.folderId !== undefined) clauses.push({ folderId: query.folderId });
    if (query.visibility) clauses.push({ visibility: query.visibility });
    if (query.mime) clauses.push({ mimeType: { $like: `${escapeLikePattern(query.mime)}%` } });
    if (query.q) {
      clauses.push({
        $or: [
          { filename: { $ilike: `%${escapeLikePattern(query.q)}%` } },
          { label: { $ilike: `%${escapeLikePattern(query.q)}%` } },
          { permalink: { $ilike: `%${escapeLikePattern(query.q)}%` } },
        ],
      });
    }
    if (!query.includeDeleted) clauses.push({ deletedAt: null });

    // Assets the caller may not see are left out in SQL, before paging
    // (`specs/166-asset-reference-visibility/` R-5), so every page is full and
    // the cursor never lands on a hidden row. The candidates are scoped by this
    // list's own clauses first: only rows this list could return are evaluated.
    // An unrestricted caller gets an empty set without a read.
    // Both sets travel as one uuid-array parameter each (T049).
    const hidden = await this.deps.visibility.exclusionFor((candidates) =>
      assetIdsAmong(em.fork(), clauses.length > 0 ? { $and: clauses } : {}, candidates),
    );
    if (hidden.length > 0) clauses.push(idNotAmong(hidden));

    const where: Record<string, unknown> = clauses.length > 0 ? { $and: clauses } : {};

    // Offset-based pagination. The opaque cursor carries the next offset.
    // Keyset pagination is not usable here: `createdAt` is stored with
    // microsecond precision but a JS Date (and the ISO cursor) only carries
    // milliseconds, so a keyset boundary on (createdAt, id) silently drops the
    // rows that share a truncated instant. Offset over a total order
    // (createdAt DESC, id DESC) is precision-independent and correct.
    const offset = query.cursor ? (decodeCursor(query.cursor) ?? 0) : 0;

    const rows = await em.find(Asset, where, {
      orderBy: { createdAt: 'desc', id: 'desc' },
      offset,
      limit: limit + 1,
    });
    const overflow = rows.length > limit;
    const page = overflow ? rows.slice(0, limit) : rows;
    const nextCursor = overflow ? encodeCursor(offset + limit) : null;
    // The permalink base is two settings reads: once per call, not once per row.
    const permalinkBase = this.#permalinkBase();
    const summaries = await Promise.all(page.map((a) => this.summary(a, permalinkBase)));
    return { data: summaries, nextCursor };
  }

  async patchAsset(
    assetId: string,
    patch: {
      filename?: string;
      label?: string | null;
      mimeType?: string;
      visibility?: 'public' | 'private';
      folderId?: string | null;
      /**
       * Per-language alternate text. `AssetDetail` has always reported it and
       * nothing could write it; feature 068 needs it, because an imported image
       * must keep the alternate text the source supplied, per language
       * (FR-047). Not on `patchAssetRequestSchema`, so the HTTP surface is
       * unchanged — this is a service-level field for module callers.
       */
      altText?: Record<string, string> | null;
    },
  ): Promise<AssetDetail> {
    // Command `asset.update` (issue #2474). A visibility change takes the row
    // lock a replace takes, so the ACL a replace copies with is never stale
    // (specs/156-asset-stable-url/ R-18).
    const a = await this.deps.commandBus.run(
      makePatchAssetCommand({ adapters: this.deps.adapters }, assetId, patch),
    );
    // A folder is not part of what an embed renders; every other field is.
    const rendered =
      patch.filename !== undefined ||
      patch.label !== undefined ||
      patch.altText !== undefined ||
      patch.mimeType !== undefined ||
      patch.visibility !== undefined;
    if (rendered) await this.#announce(a.id);
    return this.detail(a);
  }

  async setVisibility(assetId: string, visibility: 'public' | 'private'): Promise<AssetDetail> {
    return this.patchAsset(assetId, { visibility });
  }

  // — US2 — soft-delete / restore / move ------------------------------------

  /**
   * Command `asset.soft_delete` (issue #2474). An asset already deleted is
   * answered as it is and records nothing; one still in use is refused.
   */
  async softDelete(assetId: string): Promise<{ deletedAt: Date; purgeAfterAt: Date }> {
    const retentionDays = this.deps.loadRetentionDays ? await this.deps.loadRetentionDays() : 30;
    const out = await this.deps.commandBus.run(
      makeSoftDeleteAssetCommand(
        { referenceRegistry: this.deps.referenceRegistry, visibility: this.deps.visibility },
        assetId,
        retentionDays,
        this.deps.language,
      ),
    );
    if (out.deleted) await this.#announce(assetId);
    return { deletedAt: out.deletedAt, purgeAfterAt: out.purgeAfterAt };
  }

  /** Command `asset.restore` (issue #2474). */
  async restore(assetId: string): Promise<AssetDetail> {
    const a = await this.deps.commandBus.run(makeRestoreAssetCommand(assetId));
    await this.#announce(a.id);
    return this.detail(a);
  }

  /** Command `asset.move` (issue #2474). */
  async move(assetId: string, folderId: string | null): Promise<AssetDetail> {
    const a = await this.deps.commandBus.run(makeMoveAssetCommand(assetId, folderId));
    return this.detail(a);
  }

  /**
   * Move what exists and the caller may see — one Command, `asset.move_many`,
   * with one entry for the batch (issue #2474). An id the caller may not see is
   * skipped exactly as a missing one is — not moved, not counted, not in the
   * audit row (`specs/166-asset-reference-visibility/` R-9).
   */
  async moveMany(assetIds: string[], folderId: string | null): Promise<{ movedCount: number }> {
    return this.deps.commandBus.run(
      makeMoveManyAssetsCommand({ visibility: this.deps.visibility }, assetIds, folderId),
    );
  }

  // — Serialization helpers --------------------------------------------------

  /** The base permalink URLs are built on — read lazily, at most once. */
  #permalinkBase(): () => Promise<string> {
    let base: Promise<string> | undefined;
    return () => {
      base ??= this.deps.adapters.localPublicBase();
      return base;
    };
  }

  /** The address a page embeds the asset with: the current one, with its version (R-8). */
  async embedUrl(a: Asset): Promise<string> {
    const { url } = await this.resolveUrl(a.id);
    return versionedAssetUrl(url, a.contentVersion, a.storageBackend);
  }

  private async summary(a: Asset, permalinkBase = this.#permalinkBase()): Promise<AssetSummary> {
    const adapter = await this.deps.adapters.getForBackend(a.storageBackend);
    // The stable form: the unsigned URL of the stable key, whatever the visibility.
    const fileUrl = await adapter.resolveUrl({
      locator: a.storageLocator || a.storageUrl,
      visibility: 'public',
    });
    const permalink = a.permalink ?? null;
    return {
      id: a.id,
      folderId: a.folderId ?? null,
      filename: a.filename,
      label: a.label ?? null,
      mimeType: a.mimeType,
      sizeBytes: Number(a.sizeBytes),
      visibility: a.visibility,
      storageBackend: a.storageBackend,
      url: await this.embedUrl(a),
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
      deletedAt: a.deletedAt ? a.deletedAt.toISOString() : null,
      pendingCleanup: a.pendingCleanup,
      fileUrl: fileUrl.url,
      permalink,
      permalinkUrl:
        permalink === null
          ? null
          : permalinkUrl(await permalinkBase(), permalink),
      contentVersion: a.contentVersion,
    };
  }

  private async detail(a: Asset): Promise<AssetDetail> {
    const summary = await this.summary(a);
    // The caller's "used by" list, never the registry's full one: a record the
    // caller may not see is neither named nor counted, and `assetId` stays in
    // the library (`specs/166-asset-reference-visibility/` FR-007, R-8). Every
    // route that answers a detail — read, edit, move, replace, restore,
    // permalink — answers through here.
    const references = await this.deps.visibility.visibleReferences(a.id, this.deps.language);
    // Read once: it dates the previous version and is named by the replace
    // confirmation. Whole days, at least one, as the contract declares.
    const retentionDays = this.deps.loadRetentionDays ? await this.deps.loadRetentionDays() : 30;
    return {
      ...summary,
      altText: a.altText ?? null,
      references,
      previousVersion: await this.previousVersion(a, retentionDays),
      retentionDays: Math.max(1, Math.floor(retentionDays)),
      replaceable: isReplaceableInPlace(a),
    };
  }

  /** The kept previous version as the detail panel shows it (FR-022, FR-023). */
  private async previousVersion(a: Asset, retentionDays: number): Promise<AssetPreviousVersion | null> {
    if (
      !a.previousStorageLocator ||
      !a.previousFilename ||
      !a.previousMimeType ||
      !a.previousContentVersion ||
      !a.previousReplacedAt ||
      a.previousSizeBytes == null
    ) {
      return null;
    }
    let replacedBy: AssetPreviousVersion['replacedBy'] = null;
    if (a.previousReplacedBy && this.deps.adminUsers) {
      const admin = await this.deps.adminUsers.findById(a.previousReplacedBy);
      if (admin) {
        replacedBy = {
          id: admin.id,
          displayName: `${admin.firstName} ${admin.lastName}`.trim() || admin.email,
        };
      }
    }
    return {
      filename: a.previousFilename,
      mimeType: a.previousMimeType,
      sizeBytes: Number(a.previousSizeBytes),
      contentVersion: a.previousContentVersion,
      replacedAt: a.previousReplacedAt.toISOString(),
      replacedBy,
      restorableUntil: new Date(
        a.previousReplacedAt.getTime() + retentionDays * 24 * 60 * 60 * 1000,
      ).toISOString(),
    };
  }
}

/**
 * A soft-deleted asset's permalink is not changed: it is refused like a replace
 * or a restore of its file, and the asset keeps the permalink it had.
 */
function refuseSoftDeleted(a: Asset): void {
  if (a.deletedAt) {
    throw new HttpError(410, ERROR_CODES.ASSET_GONE, 'Restore the asset before changing its permalink.');
  }
}

/** Encode a pagination offset as an opaque base64url cursor. */
function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
}

/** Decode an opaque cursor back into a non-negative offset, or null if invalid. */
function decodeCursor(c: string): number | null {
  try {
    const raw = Buffer.from(c, 'base64url').toString('utf8');
    const m = raw.match(/^o:(\d+)$/);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}
