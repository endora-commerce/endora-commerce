import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import {
  ERROR_CODES,
  isUuidShape,
  type CategoryContentEnvelope,
  type CategoryInventoryThresholdPatch,
  type CreateCategoryRequest,
  type CustomFieldMerge,
  type UpdateCategoryInput,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { Command, CommandEvent } from '@endora-commerce/platform/commands';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Category } from '../entities/category.entity.js';
import type { CategoryEvents } from '../services/category-admin.service.js';
import {
  requireLinkableAsset,
  requireLinkableContentAssets,
  type LinkableAssetReader,
} from '../services/linkable-asset.js';
import { assertContentBlockCss } from '../services/block-css-guard.js';

/**
 * The Category aggregate's Commands (`specs/186-aggregate-ports/` US8, issue
 * #1826; research R-3). One factory per operation, run by the admin routes
 * (through `CategoryAdminService`) and by `catalogCategoryCommandPort` alike, so
 * the two cannot write, audit or emit differently.
 *
 * Every factory keeps the audit action and state the admin path recorded
 * before it moved here (FR-003): `category.create`, `category.update`,
 * `category.delete`, `category.content.update`. The one new action is
 * `category.inventory_thresholds.set` (research R-20.3), the threshold patch
 * that wrote unaudited until now.
 */

/**
 * Validates and merges a custom-field **patch** with the administrator's rules
 * (`CustomFieldValuePort.validateAndMerge`), a refusal mapped to
 * `422 CUSTOM_FIELD_VALUE_INVALID` — the admin editor's path. A port caller's
 * own merge ({@link CustomFieldMerge}) does not go through it.
 */
export type CategoryCustomFieldPatchMerge = (
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

function categoryUpdatedEvent(categoryId: string): CommandEvent<CategoryEvents['category.updated.v1']> {
  return {
    eventName: 'category.updated.v1',
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), categoryId },
  };
}

function categoryCreatedEvent(categoryId: string): CommandEvent<CategoryEvents['category.created.v1']> {
  return {
    eventName: 'category.created.v1',
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), categoryId },
  };
}

function categoryDeletedEvent(categoryId: string): CommandEvent<CategoryEvents['category.deleted.v1']> {
  return {
    eventName: 'category.deleted.v1',
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), categoryId },
  };
}

function categoryContentUpdatedEvent(
  categoryId: string,
): CommandEvent<CategoryEvents['category.content.updated.v1']> {
  return {
    eventName: 'category.content.updated.v1',
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), categoryId },
  };
}

/** The languages an envelope carries — what the audit row records of it. */
function contentLanguagesOf(content: CategoryContentEnvelope): string[] {
  return Object.keys(content?.languages ?? {}).sort();
}

/** The live category a write targets: `404 NOT_FOUND` for a malformed, unknown or soft-deleted id. */
async function loadLiveCategory(em: EntityManager, id: string, message = 'Category not found.'): Promise<Category> {
  if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, message);
  const cat = await em.findOne(Category, { id, deletedAt: null });
  if (!cat) throw new HttpError(404, ERROR_CODES.NOT_FOUND, message);
  return cat;
}

async function assertParentExists(em: EntityManager, parentId: string): Promise<void> {
  const exists = await em.count(Category, { id: parentId, deletedAt: null });
  if (exists === 0) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Parent category not found.');
  }
}

/**
 * The advisory lock every write that moves an existing category under a parent
 * takes first (issue #1999): `category.update` with a parent, and the
 * categories import. One key for the whole tree, so two moves cannot each pass
 * {@link assertNoCycle} against a tree the other is changing — A under B and B
 * under A at once. The second waits for the first to commit, then walks the
 * committed tree and is refused `409 CATEGORY_MOVE_CYCLE`. Held to the end of
 * the transaction. A create needs none: a new category has no descendants, so
 * its parent cannot be one.
 *
 * There is no depth limit on a write; the reads cap the depth they walk
 * (`ancestorsOf`).
 */
export const CATEGORY_TREE_LOCK_KEY = 'catalog.category-tree';

/** Takes {@link CATEGORY_TREE_LOCK_KEY}; must run inside the write's transaction. */
export async function lockCategoryTree(em: EntityManager): Promise<void> {
  await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [CATEGORY_TREE_LOCK_KEY]);
}

/**
 * Whether putting `movedId` under `newParentId` closes a cycle: walks up the
 * new parent's chain through `parentOf` and answers `true` on meeting
 * `movedId` (the parent itself included, so a category named as its own
 * parent is one). A loop the walk meets that does not pass `movedId` — one
 * already in the tree — ends the walk rather than spinning on it.
 *
 * The one walk behind `CATEGORY_MOVE_CYCLE`: a move reads each parent from the
 * database ({@link assertNoCycle}); the categories import reads them from the
 * tree as its whole file leaves it (issue #2657).
 */
export async function closesCategoryCycle(
  movedId: string,
  newParentId: string,
  parentOf: (id: string) => string | null | Promise<string | null>,
): Promise<boolean> {
  let cursor: string | null = newParentId;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor === movedId) return true;
    if (seen.has(cursor)) return false; // defensive guard against pre-existing cycles
    seen.add(cursor);
    cursor = await parentOf(cursor);
  }
  return false;
}

/**
 * Moving a category MUST NOT create a cycle: walk up the new parent's chain.
 * The caller holds {@link lockCategoryTree}, so no other move changes the chain
 * during the walk.
 */
async function assertNoCycle(em: EntityManager, movedId: string, newParentId: string): Promise<void> {
  const parentOf = async (id: string): Promise<string | null> =>
    (await em.findOne(Category, { id }))?.parentCategoryId ?? null;
  if (await closesCategoryCycle(movedId, newParentId, parentOf)) {
    throw new HttpError(409, ERROR_CODES.CATEGORY_MOVE_CYCLE, 'Cannot move category beneath one of its descendants.', {
      categoryId: movedId,
      parentCategoryId: newParentId,
    });
  }
}

/**
 * `category.create` — the admin create (`POST …/categories`), and the port's
 * `create`. Binds the new category to the system-default sales channel inside
 * the Command's transaction (feature 005 / FR-011, issue #1970), so a create
 * that fails after the bind leaves neither the category nor its membership,
 * and the membership's own audit entry goes with them. Emits
 * `category.created.v1` on commit: the storefront's category cache is flushed.
 */
export function makeCreateCategoryCommand(
  deps: {
    mergeCustomFields: CategoryCustomFieldPatchMerge;
    /**
     * The kernel's membership writer. Optional so narrow tests can construct
     * the Command without sales channels; every composition provides it.
     */
    salesChannelMembership?: Pick<SalesChannelMembershipPort, 'bindToDefaultIfEmpty'> | undefined;
  },
  input: CreateCategoryRequest,
): Command<Category> {
  const id = randomUUID();
  return {
    action: 'category.create',
    objectType: 'category',
    objectId: id,
    run: async ({ em, actor }) => {
      if (input.parentCategoryId) await assertParentExists(em, input.parentCategoryId);
      // Feature 175 (FR-015, FR-016) — validated as a merge onto an empty bag,
      // inside this Command: a refusal rolls the create back, a `required`
      // definition is refused even when no value is sent, and the audit row
      // below carries what was stored.
      const customFieldValues = await deps.mergeCustomFields({}, input.customFieldValues ?? {});
      const created = em.create(Category, {
        id,
        ...(input.parentCategoryId !== undefined ? { parentCategoryId: input.parentCategoryId } : {}),
        name: input.name,
        slug: input.slug,
        sortOrder: input.sortOrder ?? 0,
        // Feature 068 — omitted means active (the column default).
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        customFieldValues,
      });
      try {
        await em.flush();
      } catch (err) {
        if (err instanceof UniqueConstraintViolationException) {
          throw new HttpError(409, ERROR_CODES.CATEGORY_SLUG_TAKEN, `Slug "${input.slug}" already exists under this parent.`, {
            slug: input.slug,
            parentCategoryId: input.parentCategoryId ?? null,
          });
        }
        throw err;
      }
      // After the row is written, on this `em`: the writer enlists in the open
      // transaction, so the bridge row and its audit entry commit or roll back
      // with the category.
      await deps.salesChannelMembership?.bindToDefaultIfEmpty('category', created.id, {
        em,
        actorAdminUserId: actor.actorAdminUserId,
      });
      return {
        result: created,
        before: null,
        after: {
          name: created.name,
          slug: created.slug,
          parentCategoryId: created.parentCategoryId ?? null,
          sortOrder: created.sortOrder,
          isActive: created.isActive,
          customFieldValues: created.customFieldValues,
        },
      };
    },
    event: (cat) => categoryCreatedEvent(cat.id),
  };
}

/** {@link makeUpdateCategoryCommand}'s input. */
export interface UpdateCategoryCommandInput {
  readonly categoryId: string;
  /** The columns; an absent key is left alone. The custom-field bag is {@link customFields}. */
  readonly patch: Omit<UpdateCategoryInput, 'customFieldValues'>;
  /**
   * The custom-field write, when there is one: the caller's merge over a copy
   * of the stored bag, its answer stored. The admin path's merge validates a
   * patch ({@link CategoryCustomFieldPatchMerge}); a port caller's is its own.
   */
  readonly customFields?: CustomFieldMerge;
}

/**
 * `category.update` — the admin `PATCH …/categories/:id`, and through it the
 * port's `update`, `move` and `setCustomFieldValues` (research R-20.1, R-20.2).
 * Emits `category.updated.v1` on commit: search re-indexes the subtree and the
 * storefront's category cache is flushed.
 */
export function makeUpdateCategoryCommand(
  deps: { linkableAssets: () => LinkableAssetReader },
  input: UpdateCategoryCommandInput,
): Command<Category> {
  const { categoryId: id, patch } = input;
  return {
    action: 'category.update',
    objectType: 'category',
    objectId: id,
    run: async ({ em }) => {
      // Before anything is read: the walk below must see the tree as the last
      // move committed it.
      if (patch.parentCategoryId) await lockCategoryTree(em);
      const cat = await loadLiveCategory(em, id);
      const before = {
        name: cat.name,
        slug: cat.slug,
        parentCategoryId: cat.parentCategoryId ?? null,
        sortOrder: cat.sortOrder,
        isActive: cat.isActive,
      };
      if (patch.parentCategoryId !== undefined) {
        if (patch.parentCategoryId !== null) {
          await assertParentExists(em, patch.parentCategoryId);
          await assertNoCycle(em, id, patch.parentCategoryId);
        }
        cat.parentCategoryId = patch.parentCategoryId;
      }
      if (patch.name !== undefined) cat.name = patch.name;
      if (patch.slug !== undefined) cat.slug = patch.slug;
      if (patch.sortOrder !== undefined) cat.sortOrder = patch.sortOrder;
      if (patch.isActive !== undefined) cat.isActive = patch.isActive;
      if (patch.mainImageAssetId !== undefined) {
        // Feature 166 (FR-006) — a new image the caller may not see answers as
        // a missing one. The one already linked is this category's own
        // unrestricted reference, so it is visible and needs no question.
        if (patch.mainImageAssetId !== null && patch.mainImageAssetId !== (cat.mainImageAssetId ?? null)) {
          await requireLinkableAsset(deps.linkableAssets(), patch.mainImageAssetId);
        }
        cat.mainImageAssetId = patch.mainImageAssetId;
      }
      if (input.customFields !== undefined) {
        // A copy, so a merge that mutates its argument cannot rewrite the stored bag in place.
        cat.customFieldValues = await input.customFields({ ...(cat.customFieldValues ?? {}) });
      }
      try {
        await em.flush();
      } catch (err) {
        if (err instanceof UniqueConstraintViolationException) {
          throw new HttpError(409, ERROR_CODES.CATEGORY_SLUG_TAKEN, 'Another category already uses this slug under that parent.', {
            slug: cat.slug,
            parentCategoryId: cat.parentCategoryId ?? null,
          });
        }
        throw err;
      }
      return {
        result: cat,
        before,
        after: {
          name: cat.name,
          slug: cat.slug,
          parentCategoryId: cat.parentCategoryId ?? null,
          sortOrder: cat.sortOrder,
          isActive: cat.isActive,
        },
      };
    },
    // Feature 068 — the subtree's products carry this category's slug and
    // (through the activation flag) their reachability, so every update has to
    // reach the search index.
    event: (cat) => categoryUpdatedEvent(cat.id),
  };
}

/**
 * `category.delete` — the admin soft delete (`DELETE …/categories/:id`), and
 * the port's `delete`. Emits `category.deleted.v1` on commit: the storefront's
 * category cache is flushed, and search re-indexes the category's products so
 * their documents drop its slug. A category with live children is refused, so
 * the deleted subtree is the category itself.
 */
export function makeDeleteCategoryCommand(input: { categoryId: string }): Command<Category> {
  const id = input.categoryId;
  return {
    action: 'category.delete',
    objectType: 'category',
    objectId: id,
    run: async ({ em }) => {
      const cat = await loadLiveCategory(em, id);
      const childCount = await em.count(Category, { parentCategoryId: id, deletedAt: null });
      if (childCount > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.CATEGORY_HAS_CHILDREN,
          `Cannot delete: ${childCount} child category(ies) still attached. Move or delete them first.`,
          { categoryId: id, childCount },
        );
      }
      cat.deletedAt = new Date();
      await em.flush();
      return { result: cat, before: { name: cat.name, slug: cat.slug }, after: { deletedAt: cat.deletedAt } };
    },
    event: (cat) => categoryDeletedEvent(cat.id),
  };
}

/**
 * `category.content.update` — the category page content (`PUT …/:id/content`).
 * Not on the port: the content editor's own write. Its own event, which does
 * not re-index the category's products (see `CategoryEvents`).
 */
export function makeSetCategoryContentCommand(
  deps: { contentAssets: LinkableAssetReader | undefined },
  input: { categoryId: string; content: CategoryContentEnvelope },
): Command<Category> {
  return {
    action: 'category.content.update',
    objectType: 'category',
    objectId: input.categoryId,
    run: async ({ em }) => {
      const found = await em.findOne(
        Category,
        { id: input.categoryId, deletedAt: null },
        { populate: ['content'] },
      );
      if (!found) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Category not found.');
      // Issue #544 — an asset id the content newly embeds must be one the
      // caller may see, as for the main image.
      await requireLinkableContentAssets(deps.contentAssets, input.content, found.content ?? null);
      // Feature 195 (R-05) — every block's custom CSS parses and loads nothing.
      assertContentBlockCss(input.content);
      const before = { contentLanguages: contentLanguagesOf(found.content ?? null) };
      found.content = input.content;
      await em.flush();
      return { result: found, before, after: { contentLanguages: contentLanguagesOf(input.content) } };
    },
    event: (cat) => categoryContentUpdatedEvent(cat.id),
  };
}

type ThresholdState = {
  inventoryThresholdHigh: number | null;
  inventoryThresholdMedium: number | null;
  inventoryThresholdLow: number | null;
};

function thresholdsOf(cat: Category): ThresholdState {
  return {
    inventoryThresholdHigh: cat.inventoryThresholdHigh ?? null,
    inventoryThresholdMedium: cat.inventoryThresholdMedium ?? null,
    inventoryThresholdLow: cat.inventoryThresholdLow ?? null,
  };
}

/**
 * `category.inventory_thresholds.set` (research R-20.3) — the category's three
 * inventory display-band thresholds, which `inventory`'s threshold admin
 * patches. Audited here, by the columns' owner; `inventory`'s summary entry
 * records its own settings only. A patch that changes nothing records nothing.
 * Emits no event: no product document and no storefront category read carries
 * the thresholds through a cache this module flushes.
 */
export function makeSetCategoryInventoryThresholdsCommand(input: {
  categoryId: string;
  patch: CategoryInventoryThresholdPatch;
}): Command<Category> {
  const { categoryId: id, patch } = input;
  return {
    action: 'category.inventory_thresholds.set',
    objectType: 'category',
    objectId: id,
    run: async ({ em }) => {
      const cat = await loadLiveCategory(em, id, `Category ${id} not found`);
      const before = thresholdsOf(cat);
      if (patch.high !== undefined) cat.inventoryThresholdHigh = patch.high;
      if (patch.medium !== undefined) cat.inventoryThresholdMedium = patch.medium;
      if (patch.low !== undefined) cat.inventoryThresholdLow = patch.low;
      const after = thresholdsOf(cat);
      const changed = (Object.keys(before) as Array<keyof ThresholdState>).some((k) => before[k] !== after[k]);
      if (!changed) return { result: cat, skipAudit: true };
      await em.flush();
      return { result: cat, before, after };
    },
  };
}
