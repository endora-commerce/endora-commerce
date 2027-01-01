import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape, type TranslationLanguage } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Asset } from '../entities/asset.entity.js';
import { assetNotFound, type AssetVisibility as AssetVisibilityEvaluator } from '../services/asset-visibility.js';
import type { AdapterRegistry } from '../services/storage/adapter-registry.js';
import type { AssetReferenceRegistry } from '../services/reference-registry.js';
import { LegacyAssetCannotHardenError } from '../services/storage/errors.js';

/**
 * The asset Commands (issue #2474, Constitution XIII). The media library's
 * admin screen — and a module writing through `AssetsLibraryPort` — uploads,
 * edits, soft-deletes, restores and moves an asset through one of these, and
 * the Command Bus records the write's one audit entry, with the actor it
 * derives from the request, in the write's own transaction.
 *
 * The action names, the object (`asset`) and the recorded state are the ones
 * the services wrote by hand before. An `Asset` is `@GlobalEntity` and is
 * about no tenant-scoped record (`specs/conventions/audit-state.md` §5), so the
 * state may carry the file name.
 *
 * None of these touches a file's bytes: an upload's file is stored before its
 * Command opens the transaction, and removed again by the caller when the
 * transaction fails. The one storage call made inside is a visibility change's
 * ACL update, made under the row lock a replace takes, as before
 * (`specs/156-asset-stable-url/` R-18).
 */
export const ASSET_OBJECT_TYPE = 'asset';
export const ASSET_UPLOAD_ACTION = 'asset.upload';
export const ASSET_UPDATE_ACTION = 'asset.update';
export const ASSET_SOFT_DELETE_ACTION = 'asset.soft_delete';
export const ASSET_RESTORE_ACTION = 'asset.restore';
export const ASSET_MOVE_ACTION = 'asset.move';
export const ASSET_MOVE_MANY_ACTION = 'asset.move_many';

/** The row an upload inserts, its file already stored at `storageLocator`. */
export interface UploadedAssetRow {
  id: string;
  kind: Asset['kind'];
  filename: string;
  mimeType: string;
  sizeBytes: string;
  storageUrl: string;
  storageLocator: string;
  storageBackend: Asset['storageBackend'];
  visibility: Asset['visibility'];
  folderId: string | null;
  label: string | null;
}

/** `asset.upload` — inserts the row of a file already stored. */
export function makeUploadAssetCommand(row: UploadedAssetRow): Command<Asset> {
  return {
    action: ASSET_UPLOAD_ACTION,
    objectType: ASSET_OBJECT_TYPE,
    objectId: row.id,
    run: async ({ em }) => {
      const asset = em.create(Asset, {
        id: row.id,
        kind: row.kind,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        storageUrl: row.storageUrl,
        storageLocator: row.storageLocator,
        storageBackend: row.storageBackend,
        visibility: row.visibility,
        ...(row.folderId ? { folderId: row.folderId } : {}),
        ...(row.label ? { label: row.label } : {}),
      });
      em.persist(asset);
      await em.flush();
      return {
        result: asset,
        before: null,
        after: { filename: asset.filename, kind: asset.kind, visibility: asset.visibility },
      };
    },
  };
}

export interface AssetPatch {
  filename?: string;
  label?: string | null;
  mimeType?: string;
  visibility?: 'public' | 'private';
  folderId?: string | null;
  altText?: Record<string, string> | null;
}

/**
 * `asset.update` — edits an asset's details. A visibility change takes the row
 * lock a replace takes and updates the stored object's ACL under it, so the
 * ACL a replace copies with is never stale (`specs/156-asset-stable-url/`
 * R-18). The entry names the file name and the visibility after the edit,
 * whatever was edited, as before.
 */
export function makePatchAssetCommand(
  deps: { adapters: Pick<AdapterRegistry, 'getForBackend'> },
  assetId: string,
  patch: AssetPatch,
): Command<Asset> {
  const locking = patch.visibility !== undefined;
  return {
    action: ASSET_UPDATE_ACTION,
    objectType: ASSET_OBJECT_TYPE,
    objectId: assetId,
    run: async ({ em }) => {
      const a = await em.findOne(
        Asset,
        { id: assetId },
        locking ? { lockMode: LockMode.PESSIMISTIC_WRITE } : {},
      );
      if (!a) throw assetNotFound(assetId);

      if (patch.filename !== undefined) a.filename = patch.filename;
      if (patch.label !== undefined) a.label = patch.label;
      if (patch.altText !== undefined) a.altText = patch.altText;
      if (patch.mimeType !== undefined) {
        a.mimeType = patch.mimeType;
        a.mimeTypeOverridden = true;
      }
      if (patch.folderId !== undefined) a.folderId = patch.folderId;

      if (patch.visibility !== undefined && patch.visibility !== a.visibility) {
        // Refuse to flip a `legacy` asset to private — we cannot sign URLs we
        // didn't issue.
        if (a.storageBackend === 'legacy' && patch.visibility === 'private') {
          throw new HttpError(
            409,
            ERROR_CODES.ASSET_LEGACY_LOCATOR_CANNOT_HARDEN,
            'Cannot mark a `legacy` asset as private — re-upload it through the active adapter first.',
          );
        }
        const adapter = await deps.adapters.getForBackend(a.storageBackend);
        // Cloud adapters update object ACLs; local FS no-ops (visibility is
        // enforced by routes.public.ts on every request).
        if ('setVisibility' in adapter && typeof adapter.setVisibility === 'function') {
          try {
            await adapter.setVisibility({ locator: a.storageLocator || a.storageUrl, visibility: patch.visibility });
          } catch (err) {
            if (err instanceof LegacyAssetCannotHardenError) {
              throw new HttpError(409, ERROR_CODES.ASSET_LEGACY_LOCATOR_CANNOT_HARDEN, err.message);
            }
            throw err;
          }
        }
        a.visibility = patch.visibility;
      }

      await em.flush();
      return { result: a, before: null, after: { filename: a.filename, visibility: a.visibility } };
    },
  };
}

export interface SoftDeleteOutcome {
  deletedAt: Date;
  purgeAfterAt: Date;
  /** Whether this call deleted the asset; `false` when it already was. */
  deleted: boolean;
}

/**
 * `asset.soft_delete` — marks an asset deleted. An asset already deleted is
 * answered as it is, writing and recording nothing; one still in use is
 * refused (FR-030), whoever asks and whatever they may see
 * (`specs/166-asset-reference-visibility/` FR-008), naming only the
 * references the caller may see (R-8).
 */
export function makeSoftDeleteAssetCommand(
  deps: {
    referenceRegistry: Pick<AssetReferenceRegistry, 'findReferences'>;
    visibility: Pick<AssetVisibilityEvaluator, 'visibleReferences'>;
  },
  assetId: string,
  retentionDays: number,
  /** The language the refusal names the records in (issue #2730); English without one. */
  language?: TranslationLanguage,
): Command<SoftDeleteOutcome> {
  const purgeAfter = (deletedAt: Date) => new Date(deletedAt.getTime() + retentionDays * 24 * 60 * 60 * 1000);
  return {
    action: ASSET_SOFT_DELETE_ACTION,
    objectType: ASSET_OBJECT_TYPE,
    objectId: assetId,
    run: async ({ em }) => {
      if (!isUuidShape(assetId)) throw assetNotFound(assetId);
      const a = await em.findOne(Asset, { id: assetId });
      if (!a) throw assetNotFound(assetId);
      if (a.deletedAt) {
        // Idempotent. The date reported follows the setting as read now — what
        // the retention sweep uses (specs/156-asset-stable-url/ owner ruling P1);
        // the stored `purgeAfterAt` keeps the first value as a rollback snapshot.
        return {
          result: { deletedAt: a.deletedAt, purgeAfterAt: purgeAfter(a.deletedAt), deleted: false },
          skipAudit: true,
        };
      }
      // The asset is visible to the caller (the by-id guard ran), so by
      // invariant I-1 at least one reference is named — a hidden record is
      // neither named nor counted.
      const refs = await deps.referenceRegistry.findReferences(assetId);
      if (refs.length > 0) {
        const visible = await deps.visibility.visibleReferences(assetId, language);
        throw new HttpError(
          409,
          ERROR_CODES.ASSET_REFERENCED,
          `Asset is in use by ${visible.length} record(s); detach those first.`,
          visible.slice(0, 20).map((r) => ({
            path: r.kind,
            issue: r.label,
          })),
        );
      }
      const now = new Date();
      a.deletedAt = now;
      // Written at deletion for a rollback; no longer read (research R-13).
      a.purgeAfterAt = purgeAfter(now);
      await em.flush();
      return {
        result: { deletedAt: now, purgeAfterAt: a.purgeAfterAt, deleted: true },
        before: { filename: a.filename },
        after: null,
      };
    },
  };
}

/** `asset.restore` — clears an asset's deletion. Recorded whether or not it was deleted, as before. */
export function makeRestoreAssetCommand(assetId: string): Command<Asset> {
  return {
    action: ASSET_RESTORE_ACTION,
    objectType: ASSET_OBJECT_TYPE,
    objectId: assetId,
    run: async ({ em }) => {
      if (!isUuidShape(assetId)) throw assetNotFound(assetId);
      const a = await em.findOne(Asset, { id: assetId });
      if (!a) throw assetNotFound(assetId);
      a.deletedAt = null;
      a.purgeAfterAt = null;
      a.pendingCleanup = false;
      await em.flush();
      return { result: a, before: null, after: { filename: a.filename } };
    },
  };
}

/** `asset.move` — puts an asset in a folder, or at the root. */
export function makeMoveAssetCommand(assetId: string, folderId: string | null): Command<Asset> {
  return {
    action: ASSET_MOVE_ACTION,
    objectType: ASSET_OBJECT_TYPE,
    objectId: assetId,
    run: async ({ em }) => {
      if (!isUuidShape(assetId)) throw assetNotFound(assetId);
      const a = await em.findOne(Asset, { id: assetId });
      if (!a) throw assetNotFound(assetId);
      a.folderId = folderId;
      await em.flush();
      return { result: a, before: null, after: { folderId } };
    },
  };
}

/**
 * `asset.move_many` — moves what exists and the caller may see, as **one**
 * Command with one entry for the batch: about the target folder (`root` for
 * none), naming the assets moved. An id the caller may not see is skipped
 * exactly as a missing one is — not moved, not counted, not in the entry
 * (`specs/166-asset-reference-visibility/` R-9). A batch that moves nothing
 * writes and records nothing.
 */
export function makeMoveManyAssetsCommand(
  deps: { visibility: Pick<AssetVisibilityEvaluator, 'hiddenAmong'> },
  assetIds: readonly string[],
  folderId: string | null,
): Command<{ movedCount: number }> {
  return {
    action: ASSET_MOVE_MANY_ACTION,
    objectType: ASSET_OBJECT_TYPE,
    objectId: folderId ?? 'root',
    run: async ({ em }) => {
      const found = await em.find(Asset, { id: { $in: [...assetIds] } });
      const hidden = await deps.visibility.hiddenAmong(found.map((a) => a.id));
      const assets = found.filter((a) => !hidden.has(a.id));
      if (assets.length === 0) return { result: { movedCount: 0 }, skipAudit: true };
      for (const a of assets) a.folderId = folderId;
      await em.flush();
      return {
        result: { movedCount: assets.length },
        before: null,
        after: { folderId, assetIds: assets.map((a) => a.id) },
      };
    },
  };
}
