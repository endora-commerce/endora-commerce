import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { AssetFolder } from '../entities/asset-folder.entity.js';
import { Asset } from '../entities/asset.entity.js';
import type { AssetVisibility } from '../services/asset-visibility.js';
import type { AssetReferenceRegistry } from '../services/reference-registry.js';

/**
 * The folder Commands (issue #2474, Constitution XIII). The media library's
 * admin screen creates, edits and deletes a folder through
 * `POST`, `PATCH` and `DELETE /api/v1/admin/assets/folders…`; each runs one of
 * these, and the Command Bus records the write's one audit entry, with the
 * actor it derives from the request, in the write's own transaction.
 *
 * The action names, the object (`asset_folder`) and the recorded state are the
 * ones the service wrote by hand before. An `AssetFolder` is `@GlobalEntity`
 * and is about no tenant-scoped record (`specs/conventions/audit-state.md`
 * §5), so the state may carry the folder's name.
 */
export const ASSET_FOLDER_OBJECT_TYPE = 'asset_folder';
export const ASSET_FOLDER_CREATE_ACTION = 'asset_folder.create';
export const ASSET_FOLDER_UPDATE_ACTION = 'asset_folder.update';
export const ASSET_FOLDER_DELETE_ACTION = 'asset_folder.delete';

export type DeleteFolderStrategy = 'cancel' | 'moveContentsToParent' | 'deleteRecursively';

function folderNotFound(id: string): HttpError {
  return new HttpError(404, ERROR_CODES.ASSET_FOLDER_NOT_FOUND, `Folder ${id} not found.`);
}

function nameConflict(message: string, name: string): HttpError {
  // Issue #86 — the name both bundle sentences quote.
  return new HttpError(409, ERROR_CODES.ASSET_FOLDER_NAME_CONFLICT, message, { name });
}

/** Flushes, answering the sibling-name unique index as the 409 the screen names. */
async function flushOrNameConflict(em: EntityManager, message: string, name: string): Promise<void> {
  try {
    await em.flush();
  } catch (e) {
    if (isUniqueViolation(e)) throw nameConflict(message, name);
    throw e;
  }
}

/** `asset_folder.create` — a folder under `parentId` (the root for none), last among its siblings. */
export function makeCreateFolderCommand(
  input: { parentId: string | null; name: string },
  id: string = randomUUID(),
): Command<AssetFolder> {
  return {
    action: ASSET_FOLDER_CREATE_ACTION,
    objectType: ASSET_FOLDER_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      if (input.parentId) {
        const parent = isUuidShape(input.parentId) ? await em.findOne(AssetFolder, { id: input.parentId }) : null;
        if (!parent) {
          throw new HttpError(
            404,
            ERROR_CODES.ASSET_FOLDER_NOT_FOUND,
            `Parent folder ${input.parentId} not found.`,
          );
        }
      }
      // Compute next position among siblings.
      const siblings = await em.find(AssetFolder, { parentId: input.parentId ?? null });
      const position = siblings.reduce((m, s) => Math.max(m, s.position + 1), 0);
      const f = em.create(AssetFolder, {
        id,
        parentId: input.parentId,
        name: input.name,
        position,
      });
      em.persist(f);
      await flushOrNameConflict(em, `A folder named "${input.name}" already exists in this location.`, input.name);
      return { result: f, before: null, after: { name: f.name, parentId: f.parentId } };
    },
  };
}

/**
 * `asset_folder.update` — renames, re-parents or re-positions a folder. A move
 * into its own subtree is refused. Answers the folder and its child ids.
 */
export function makePatchFolderCommand(
  id: string,
  patch: { name?: string; parentId?: string | null; position?: number },
): Command<{ folder: AssetFolder; childIds: string[] }> {
  return {
    action: ASSET_FOLDER_UPDATE_ACTION,
    objectType: ASSET_FOLDER_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      if (!isUuidShape(id)) throw folderNotFound(id);
      const f = await em.findOne(AssetFolder, { id });
      if (!f) throw folderNotFound(id);

      if (patch.parentId !== undefined && patch.parentId !== f.parentId) {
        // Cycle prevention: walk ancestors of the proposed parent.
        if (patch.parentId !== null) {
          // The rows' own ids are compared: the two the request names may be
          // spelled in another letter case, which the database reads as the same.
          let cursor: string | null = patch.parentId.toLowerCase();
          if (cursor === f.id) {
            throw new HttpError(422, ERROR_CODES.ASSET_FOLDER_CYCLE, 'A folder cannot be its own parent.');
          }
          const seen = new Set<string>([f.id]);
          while (cursor) {
            if (seen.has(cursor)) {
              throw new HttpError(422, ERROR_CODES.ASSET_FOLDER_CYCLE, 'Cannot move a folder into its own subtree.');
            }
            seen.add(cursor);
            const next: AssetFolder | null = await em.findOne(AssetFolder, { id: cursor });
            if (!next) break;
            cursor = next.parentId ?? null;
          }
        }
        f.parentId = patch.parentId;
      }
      if (patch.name !== undefined) f.name = patch.name;
      if (patch.position !== undefined) f.position = patch.position;

      await flushOrNameConflict(em, `A folder named "${f.name}" already exists at the target location.`, f.name);
      const children = await em.find(AssetFolder, { parentId: f.id });
      return {
        result: { folder: f, childIds: children.map((c) => c.id) },
        before: null,
        after: { name: f.name, parentId: f.parentId },
      };
    },
  };
}

export interface DeleteFolderDeps {
  referenceRegistry: Pick<AssetReferenceRegistry, 'findReferencesMany'>;
  visibility: Pick<AssetVisibility, 'hiddenAmong'>;
}

/**
 * `asset_folder.delete` — deletes a folder (`contracts/admin-api.md` §1.1).
 * More than one row changes: the folder's sub-folders and assets are moved to
 * its parent, or soft-deleted with it, by strategy. The entry is about the
 * folder; of the assets it names only those **re-homed** because the caller
 * may not see them, in `stateBefore.rehomedAssetIds`
 * (`specs/166-asset-reference-visibility/` R-10), as before. The assets a
 * `deleteRecursively` soft-deletes are in the answer, not in the entry.
 *
 * For an unrestricted caller nothing is hidden, and every strategy behaves as
 * before — except that `deleteRecursively` really refuses over referenced
 * assets (R-6, #535). A refusal writes and records nothing.
 */
export function makeDeleteFolderCommand(
  deps: DeleteFolderDeps,
  id: string,
  strategy: DeleteFolderStrategy,
  retentionDays: number,
): Command<{ deletedFolderId: string; softDeletedAssetIds?: string[] }> {
  return {
    action: ASSET_FOLDER_DELETE_ACTION,
    objectType: ASSET_FOLDER_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      if (!isUuidShape(id)) throw folderNotFound(id);
      const f = await em.findOne(AssetFolder, { id });
      if (!f) throw folderNotFound(id);
      const parentId = f.parentId ?? null;
      const before = (rehomedAssetIds: readonly string[]) => ({
        name: f.name,
        strategy,
        rehomedAssetIds: [...rehomedAssetIds],
      });

      if (strategy === 'deleteRecursively') {
        // Every asset of the subtree, soft-deleted ones included: a hidden one is
        // re-homed whatever its state, so the folder's removal never leaves it
        // somewhere the caller chose without knowing it.
        const subtree = await collectSubtreeAssets(em, id);
        const hidden = await deps.visibility.hiddenAmong(subtree.map((a) => a.id));
        const rehomed = subtree.filter((a) => hidden.has(a.id));
        const toDelete = subtree.filter((a) => !hidden.has(a.id) && !a.deletedAt).map((a) => a.id);
        // References are checked for real, all-or-nothing, over what the caller
        // sees. A hidden asset is referenced by definition, and is re-homed.
        if (toDelete.length > 0) {
          const refs = await deps.referenceRegistry.findReferencesMany(toDelete);
          const blocking = toDelete.filter((aid) => (refs.get(aid) ?? []).length > 0);
          if (blocking.length > 0) {
            throw new HttpError(
              409,
              ERROR_CODES.ASSET_REFERENCED,
              `Cannot delete folder: ${blocking.length} asset(s) in this subtree are still referenced.`,
              blocking.slice(0, 20).map((aid) => ({ path: 'assetId', issue: aid })),
            );
          }
        }
        const now = new Date();
        const purgeAt = new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000);
        for (const aid of toDelete) {
          const a = await em.findOneOrFail(Asset, { id: aid });
          a.deletedAt = now;
          a.purgeAfterAt = purgeAt;
        }
        const folders = await collectSubtreeFolders(em, id);
        // In a tree that runs in a circle the parent is deleted too.
        const home = folders.some((sub) => sub.id === parentId) ? null : parentId;
        for (const a of rehomed) a.folderId = home;
        for (const sub of folders) {
          em.remove(sub);
        }
        em.remove(f);
        await em.flush();
        return {
          result: { deletedFolderId: id, softDeletedAssetIds: toDelete },
          before: before(rehomed.map((a) => a.id)),
          after: null,
        };
      }

      const childFolders = await em.find(AssetFolder, { parentId: id });
      const directAssets = await em.find(Asset, { folderId: id });
      const hidden = await deps.visibility.hiddenAmong(directAssets.map((a) => a.id));
      const rehomed = directAssets.filter((a) => hidden.has(a.id));

      if (strategy === 'moveContentsToParent') {
        // As before: every asset, hidden or not, goes to the parent.
        for (const cf of childFolders) cf.parentId = parentId;
        for (const a of directAssets) a.folderId = parentId;
        await em.flush();
        em.remove(f);
        await em.flush();
        return { result: { deletedFolderId: id }, before: before(rehomed.map((a) => a.id)), after: null };
      }

      // strategy === 'cancel': a folder whose only assets the caller may not see
      // is empty for them; the refusal counts what they see.
      const visibleCount = directAssets.length - rehomed.length;
      if (childFolders.length > 0 || visibleCount > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.ASSET_FOLDER_NOT_EMPTY,
          `Folder is not empty (${childFolders.length} sub-folder(s), ${visibleCount} asset(s)).`,
          // Issue #86 — the counts both bundle sentences name; visible-only,
          // like the message (`specs/166-asset-reference-visibility/` R-10).
          { subfolderCount: childFolders.length, assetCount: visibleCount },
        );
      }
      for (const a of rehomed) a.folderId = parentId;
      em.remove(f);
      await em.flush();
      return { result: { deletedFolderId: id }, before: before(rehomed.map((a) => a.id)), after: null };
    },
  };
}

/** The folder and every folder under it, at any depth, each once, even where the tree runs in a circle. */
export async function collectSubtreeFolderIds(em: EntityManager, rootId: string): Promise<string[]> {
  const root = rootId.toLowerCase();
  return [root, ...(await collectSubtreeFolders(em, root)).map((folder) => folder.id)];
}

/** Every asset of the subtree, soft-deleted ones included. */
async function collectSubtreeAssets(em: EntityManager, rootId: string): Promise<Asset[]> {
  const folderIds = await collectSubtreeFolderIds(em, rootId);
  return em.find(Asset, { folderId: { $in: folderIds } });
}

/** Every folder under the root, the root excluded, each once. */
async function collectSubtreeFolders(em: EntityManager, rootId: string): Promise<AssetFolder[]> {
  const root = rootId.toLowerCase();
  const seen = new Set<string>([root]);
  const acc: AssetFolder[] = [];
  const queue: string[] = [root];
  while (queue.length > 0) {
    const children = await em.find(AssetFolder, { parentId: queue.shift()! });
    for (const child of children) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      acc.push(child);
      queue.push(child.id);
    }
  }
  return acc;
}

function isUniqueViolation(e: unknown): boolean {
  return (
    e !== null &&
    typeof e === 'object' &&
    (e as { constructor?: { name?: string } }).constructor?.name ===
      'UniqueConstraintViolationException'
  );
}
