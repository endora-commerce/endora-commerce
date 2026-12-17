// FoldersService — feature 013 / US2. Create, rename, move (with cycle
// detection), delete (with `ifNonEmpty` strategies). Folders are pure
// metadata; moving an asset between folders is a metadata-only update,
// never a physical file move.
//
// Every write runs as a Command (issue #2474,
// `../commands/asset-folder.commands.ts`); the Command Bus records the
// write's one audit entry.

import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type AssetFolder as AssetFolderDto, isUuidShape } from '@endora-commerce/contracts';

import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AssetFolder } from '../entities/asset-folder.entity.js';
import { Asset } from '../entities/asset.entity.js';
import type { AssetReferenceRegistry } from './reference-registry.js';
import type { AssetVisibility } from './asset-visibility.js';
import { assetIdsAmong, idNotAmong } from './asset-id-sets.js';
import {
  collectSubtreeFolderIds,
  makeCreateFolderCommand,
  makeDeleteFolderCommand,
  makePatchFolderCommand,
  type DeleteFolderStrategy,
} from '../commands/asset-folder.commands.js';

export class FoldersService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly referenceRegistry: AssetReferenceRegistry,
    /**
     * Which assets the ambient caller may see
     * (`specs/166-asset-reference-visibility/` R-10): a folder's counts leave
     * out what the caller may not see, and a deleted folder moves those assets
     * to its parent rather than refusing over them or deleting them. An
     * unrestricted caller is hidden nothing, without a read.
     */
    private readonly visibility: Pick<AssetVisibility, 'hiddenAmong' | 'exclusionFor'>,
    /** Issue #2474 — runs the `asset_folder.*` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly loadRetentionDays: () => Promise<number> = async () => 30,
  ) {}

  async listFolderTree(): Promise<AssetFolderDto[]> {
    const em = this.emFactory();
    const all = await em.find(AssetFolder, {}, { orderBy: { position: 'asc', id: 'asc' } });
    const childrenByParent = new Map<string | null, string[]>();
    for (const f of all) {
      const key = f.parentId ?? null;
      const list = childrenByParent.get(key) ?? [];
      list.push(f.id);
      childrenByParent.set(key, list);
    }
    return all.map((f) => ({
      id: f.id,
      parentId: f.parentId ?? null,
      name: f.name,
      position: f.position,
      childIds: childrenByParent.get(f.id) ?? [],
      createdAt: f.createdAt.toISOString(),
      updatedAt: f.updatedAt.toISOString(),
    }));
  }

  /** Runs `asset_folder.create`. */
  async createFolder(input: { parentId: string | null; name: string }): Promise<AssetFolderDto> {
    const f = await this.commandBus.run(makeCreateFolderCommand(input));
    return this.toDto(f, []);
  }

  /** Runs `asset_folder.update`. A move into the folder's own subtree is refused. */
  async patchFolder(
    id: string,
    patch: { name?: string; parentId?: string | null; position?: number },
  ): Promise<AssetFolderDto> {
    const { folder, childIds } = await this.commandBus.run(makePatchFolderCommand(id, patch));
    return this.toDto(folder, childIds);
  }

  /**
   * Delete a folder (`contracts/admin-api.md` §1.1) — runs
   * `asset_folder.delete`. The assets the caller may not see — of the folder
   * for `cancel` and `moveContentsToParent`, of the subtree for
   * `deleteRecursively` — are answered as if they were not there and
   * **re-homed** to the deleted folder's parent (the root when it has none),
   * in the same transaction as the delete and its audit entry, which names
   * them in `stateBefore.rehomedAssetIds`
   * (`specs/166-asset-reference-visibility/` R-10).
   */
  async deleteFolder(
    id: string,
    strategy: DeleteFolderStrategy,
  ): Promise<{ deletedFolderId: string; softDeletedAssetIds?: string[] }> {
    const retentionDays = strategy === 'deleteRecursively' ? await this.loadRetentionDays() : 0;
    return this.commandBus.run(
      makeDeleteFolderCommand(
        { referenceRegistry: this.referenceRegistry, visibility: this.visibility },
        id,
        strategy,
        retentionDays,
      ),
    );
  }

  /**
   * How many live assets in the folder's subtree, at any depth, have a
   * permalink — named by the folder delete confirmation (owner ruling S4,
   * specs/156-asset-stable-url/).
   */
  async countPermalinkedAssets(id: string): Promise<number> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.ASSET_FOLDER_NOT_FOUND, `Folder ${id} not found.`);
    const f = await em.findOne(AssetFolder, { id });
    if (!f) throw new HttpError(404, ERROR_CODES.ASSET_FOLDER_NOT_FOUND, `Folder ${id} not found.`);
    const folderIds = await collectSubtreeFolderIds(em, id);
    const where = { folderId: { $in: folderIds }, deletedAt: null, permalink: { $ne: null } };
    // A file the caller may not see is not counted
    // (`specs/166-asset-reference-visibility/` R-10): the list's exclusion,
    // scoped to the files this count could include.
    const hidden = await this.visibility.exclusionFor((candidates) => assetIdsAmong(em.fork(), where, candidates));
    return em.count(Asset, hidden.length > 0 ? { $and: [where, idNotAmong(hidden)] } : where);
  }

  private toDto(f: AssetFolder, childIds: string[]): AssetFolderDto {
    return {
      id: f.id,
      parentId: f.parentId ?? null,
      name: f.name,
      position: f.position,
      childIds,
      createdAt: f.createdAt.toISOString(),
      updatedAt: f.updatedAt.toISOString(),
    };
  }
}
