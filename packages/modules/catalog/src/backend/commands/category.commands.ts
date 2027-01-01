import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  type CategoryChannelUrlKeyWrite,
  type CategoryContentEnvelope,
  type CategoryInventoryThresholdPatch,
  type CategoryUrlKeyWrite,
  type CategoryUrlKeyWriteOutcome,
  type CreateCategoryRequest,
  type CustomFieldMerge,
  type UpdateCategoryInput,
  type UpdateCategoryRequest,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { applyUndo, type Command, type CommandEvent, type RevertRecord, type UndoResult } from '@endora-commerce/platform/commands';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Category } from '../entities/category.entity.js';
import { CategoryUpgradeSlugRename } from '../entities/category-upgrade-slug-rename.entity.js';
import type { CategoryEvents } from '../services/category-admin.service.js';
import { lockNotAvailable } from '../services/lock-wait.js';
import { CategoryUrlKeyService, type CategoryUrlKeyEffects } from '../services/category-url-key.service.js';
import { boundedCategoryCommand, categoryTreeBusy } from '../services/category-write-wait.js';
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

function categoryUrlKeysUpdatedEvent(categoryId: string): CommandEvent<CategoryEvents['category.url_keys.updated.v1']> {
  return {
    eventName: 'category.url_keys.updated.v1',
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), categoryId },
  };
}

/**
 * Feature 214 — what the Commands need of the one key writer (`CategoryUrlKeyService`). A
 * dependency so the narrow tests can stand in for it; every composition passes none and gets the
 * service, which is stateless.
 */
export type CategoryUrlKeyWriter = Pick<CategoryUrlKeyService, 'createCategory' | 'lockAndCheck' | 'releaseAll'>;

/**
 * Feature 214 — a second event of one Command (a Command declares one): emitted inside `run`, so
 * the Command Bus's `EventBus.run` scope buffers it and dispatches it on commit with the Command's
 * own, and drops it on rollback.
 */
export type CategoryEventEmitter = (event: CommandEvent) => void;

/** The key-writing options a route adds: the language a refusal names the holder in. */
export interface CategoryKeyWriteOptions {
  readonly language?: string | undefined;
  /**
   * Ruling OQ-4a — the redirect shadows the operator confirmed with `confirmRedirectShadows`, as the
   * audit entry records them (`after.confirmedRedirectShadows`, data-model §6). Found by the admin
   * route's pre-flight before the Command; absent or empty, nothing is recorded.
   */
  readonly confirmedRedirectShadows?: ReadonlyArray<{ key: string; ruleIds: string[] }> | undefined;
}

/** `after.confirmedRedirectShadows` when the operator confirmed any (ruling OQ-4a), else nothing. */
const confirmedShadowsOf = (options: CategoryKeyWriteOptions | undefined) =>
  options?.confirmedRedirectShadows !== undefined && options.confirmedRedirectShadows.length > 0
    ? { confirmedRedirectShadows: options.confirmedRedirectShadows.map((entry) => ({ key: entry.key, ruleIds: [...entry.ruleIds] })) }
    : {};

/** `channelUrlKeys` (the admin encoding, `{ inherit: true }` = remove) as the writer's writes. */
export function channelUrlKeyWrites(list: readonly CategoryChannelUrlKeyWrite[] | undefined): CategoryUrlKeyWrite[] {
  return (list ?? []).map((entry) => ({
    channelId: entry.channelId,
    languageCode: entry.languageCode ?? null,
    key: typeof entry.key === 'string' ? entry.key : null,
  }));
}

const interactive = (options: CategoryKeyWriteOptions | undefined) =>
  ({ mode: 'interactive', ...(options?.language !== undefined ? { language: options.language } : {}) }) as const;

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

/** How long a move or a categories file waits for the tree: as long as a whole file may take (feature 214, SC-006). */
const TREE_LOCK_TIMEOUT = '30s';

/**
 * Takes {@link CATEGORY_TREE_LOCK_KEY}; must run inside the write's transaction. A wait longer than
 * `timeout` throws `refusal()` (issue #2811) — before it had a bound, a move hung for as long as a
 * categories file ran. The transaction's own `lock_timeout` is put back afterwards, so its later row
 * locks wait as they did.
 */
export async function lockCategoryTree(
  em: EntityManager,
  refusal: () => HttpError = categoryTreeBusy,
  timeout: string = TREE_LOCK_TIMEOUT,
): Promise<void> {
  const [before] = await em.execute<Array<{ value: string }>>(`select current_setting('lock_timeout') as "value"`);
  await em.execute(`select set_config('lock_timeout', ?, true)`, [timeout]);
  try {
    await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [CATEGORY_TREE_LOCK_KEY]);
  } catch (err) {
    throw lockNotAvailable(err) ? refusal() : err;
  }
  await em.execute(`select set_config('lock_timeout', ?, true)`, [before?.value ?? '0']);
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
 * `create`. A child copies its parent's channels (issue #2680); then a category in
 * no channel is bound to the system-default sales channel inside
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
    salesChannelMembership?: Pick<SalesChannelMembershipPort, 'bindToDefaultIfEmpty' | 'copyMemberships'> | undefined;
    /** Feature 214 — the one key writer; the service when absent. */
    urlKeys?: CategoryUrlKeyWriter | undefined;
    /** Feature 214 — emits `category.url_keys.updated.v1` beside `category.created.v1`. */
    emit?: CategoryEventEmitter | undefined;
  },
  input: CreateCategoryRequest,
  options?: CategoryKeyWriteOptions,
): Command<Category> {
  const id = randomUUID();
  const writer = deps.urlKeys ?? new CategoryUrlKeyService();
  return boundedCategoryCommand({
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
      // Feature 214 — the row, its Global key and its scoped keys are written by the one key
      // writer, under its locks and checks; a taken key refuses the whole create.
      const writes = channelUrlKeyWrites(input.channelUrlKeys);
      const { category: created, effects } = await writer.createCategory(
        em,
        {
          id,
          ...(input.parentCategoryId !== undefined ? { parentCategoryId: input.parentCategoryId } : {}),
          name: input.name,
          sortOrder: input.sortOrder ?? 0,
          // Feature 068 — omitted means active (the column default).
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          customFieldValues,
        },
        input.slug,
        writes,
        interactive(options),
      );
      if (effects.after.urlKeys.length > 0) deps.emit?.(categoryUrlKeysUpdatedEvent(id));
      // After the row is written, on this `em`: the writer enlists in the open
      // transaction, so the bridge rows and their audit entries commit or roll back
      // with the category. Issue #2680 (ruling (a)): a child first takes its
      // parent's channels, so it is shown wherever the parent is; the default bind
      // then binds only a category the copy left in no channel, as for a root.
      const membershipOptions = { em, actorAdminUserId: actor.actorAdminUserId };
      if (input.parentCategoryId) {
        await deps.salesChannelMembership?.copyMemberships('category', input.parentCategoryId, created.id, membershipOptions);
      }
      await deps.salesChannelMembership?.bindToDefaultIfEmpty('category', created.id, membershipOptions);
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
          ...(effects.after.urlKeys.length > 0 ? { urlKeys: effects.after.urlKeys } : {}),
          ...confirmedShadowsOf(options),
        },
      };
    },
    event: (cat) => categoryCreatedEvent(cat.id),
  });
}

/** The sorted custom-field keys whose value differs between two bags; `null` and absent are one. */
function changedCustomFieldKeys(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => !isDeepStrictEqual(before[key] ?? null, after[key] ?? null)).sort();
}

/**
 * Every column `category.update` can write, for its entry's two states: one function, so a column
 * cannot be recorded on one side only, or be written and left out.
 */
const updatableColumns = (cat: Category) => ({
  name: cat.name,
  slug: cat.slug,
  parentCategoryId: cat.parentCategoryId ?? null,
  sortOrder: cat.sortOrder,
  isActive: cat.isActive,
  mainImageAssetId: cat.mainImageAssetId ?? null,
});

/** {@link makeUpdateCategoryCommand}'s input. */
export interface UpdateCategoryCommandInput {
  readonly categoryId: string;
  /**
   * The columns; an absent key is left alone. The custom-field bag is {@link customFields}.
   * Feature 214 — `slug` (the Global key) and `channelUrlKeys` are written by the one key writer.
   */
  readonly patch: Omit<UpdateCategoryInput, 'customFieldValues'> & Pick<UpdateCategoryRequest, 'channelUrlKeys' | 'confirmRedirectShadows'>;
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
  deps: {
    linkableAssets: () => LinkableAssetReader;
    /** Feature 214 — the one key writer; the service when absent. */
    urlKeys?: CategoryUrlKeyWriter | undefined;
    /** Feature 214 — emits `category.url_keys.updated.v1` beside `category.updated.v1`. */
    emit?: CategoryEventEmitter | undefined;
  },
  input: UpdateCategoryCommandInput,
  options?: CategoryKeyWriteOptions,
): Command<Category> {
  const { categoryId: id, patch } = input;
  // Feature 214 — which event the write announces, decided in `run` (ports-and-events §5):
  // `category.updated.v1` for any other field or a Global key change (and, as before, for a patch
  // that names nothing); `category.url_keys.updated.v1` alone for a Channel or Channel × language
  // key change; nothing for a key-only patch that changed nothing.
  let announce: 'updated' | 'url_keys' | 'none' = 'updated';
  return boundedCategoryCommand({
    action: 'category.update',
    objectType: 'category',
    objectId: id,
    run: async ({ em }) => {
      // Before anything is read: the walk below must see the tree as the last
      // move committed it.
      if (patch.parentCategoryId) await lockCategoryTree(em);
      const cat = await loadLiveCategory(em, id);
      const before = updatableColumns(cat);
      // Feature 214 — the keys first, through the one writer: it locks the category row, then
      // re-reads it and its key rows, then locks the key texts (nothing else of this patch is
      // pending yet, so the re-read loses nothing): the Global key and the scoped keys.
      const keyWrites: CategoryUrlKeyWrite[] = [
        ...(patch.slug !== undefined ? [{ channelId: null, languageCode: null, key: patch.slug }] : []),
        ...channelUrlKeyWrites(patch.channelUrlKeys),
      ];
      const keyed = patch.slug !== undefined || patch.channelUrlKeys !== undefined;
      const effects: CategoryUrlKeyEffects | null = keyed
        ? await (deps.urlKeys ?? new CategoryUrlKeyService()).lockAndCheck(em, id, keyWrites, interactive(options))
        : null;
      const otherFields =
        patch.parentCategoryId !== undefined ||
        patch.name !== undefined ||
        patch.sortOrder !== undefined ||
        patch.isActive !== undefined ||
        patch.mainImageAssetId !== undefined ||
        input.customFields !== undefined;
      if (effects && !otherFields && !effects.changed) {
        announce = 'none';
        return { result: cat, skipAudit: true };
      }
      announce = effects && !otherFields && !effects.slugChanged ? 'url_keys' : 'updated';
      if (effects?.changed && announce === 'updated') deps.emit?.(categoryUrlKeysUpdatedEvent(id));
      if (patch.parentCategoryId !== undefined) {
        if (patch.parentCategoryId !== null) {
          await assertParentExists(em, patch.parentCategoryId);
          await assertNoCycle(em, id, patch.parentCategoryId);
        }
        cat.parentCategoryId = patch.parentCategoryId;
      }
      if (patch.name !== undefined) cat.name = patch.name;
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
      let changedCustomFields: string[] = [];
      if (input.customFields !== undefined) {
        // Copies, so a merge that mutates its argument can rewrite neither the stored bag in place
        // nor, at any depth, the values its answer is compared with.
        const stored = structuredClone(cat.customFieldValues ?? {});
        cat.customFieldValues = await input.customFields({ ...(cat.customFieldValues ?? {}) });
        changedCustomFields = changedCustomFieldKeys(stored, cat.customFieldValues ?? {});
      }
      await em.flush();
      const after = updatableColumns(cat);
      // Issue #1972 — a write of custom-field values alone leaves the columns equal, so the entry
      // names the fields that changed (`specs/conventions/audit-state.md`: names, never values).
      const named = changedCustomFields.length > 0 ? { changedCustomFields } : {};
      if (!effects) return { result: cat, before, after: { ...after, ...named } };
      // Feature 214 (data-model §6) — a key write records the key lists and names what changed.
      const changedFields = (Object.keys(after) as Array<keyof typeof after>).filter(
        (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
      ) as string[];
      if (effects.changed) changedFields.push('urlKeys');
      return {
        result: cat,
        before: { ...before, urlKeys: effects.before.urlKeys },
        after: { ...after, urlKeys: effects.after.urlKeys, changedFields: changedFields.sort(), ...named, ...confirmedShadowsOf(options) },
      };
    },
    // Feature 068 — the subtree's products carry this category's slug and
    // (through the activation flag) their reachability, so every update has to
    // reach the search index. Feature 214 — a write of the scoped keys alone
    // changes no product document and announces only the key event.
    event: (cat) =>
      announce === 'updated' ? categoryUpdatedEvent(cat.id) : announce === 'url_keys' ? categoryUrlKeysUpdatedEvent(cat.id) : undefined,
  });
}

/** {@link makeSetCategoryUrlKeysCommand}'s result: one outcome per write, in the order given. */
export interface SetCategoryUrlKeysResult {
  readonly outcomes: CategoryUrlKeyWriteOutcome[];
}

/**
 * Feature 214 — `category.url_keys.set`, the command port's `setUrlKeys`: the category's keys at the
 * scopes named, in the writer's **integration** mode — a key another category holds is skipped and
 * reported, at most the run's limit of new keys is written. One audit entry, `{ slug, urlKeys }`
 * before and after, plus the skipped keys as `after.issues`; nothing recorded when nothing changed.
 * Emits `category.url_keys.updated.v1`, and `category.updated.v1` too when the Global key changed.
 */
export function makeSetCategoryUrlKeysCommand(
  deps: { urlKeys?: CategoryUrlKeyWriter | undefined; emit?: CategoryEventEmitter | undefined },
  input: { categoryId: string; writes: readonly CategoryUrlKeyWrite[]; limit?: number },
): Command<SetCategoryUrlKeysResult> {
  const id = input.categoryId;
  let changed = false;
  return boundedCategoryCommand({
    action: 'category.url_keys.set',
    objectType: 'category',
    objectId: id,
    run: async ({ em }) => {
      await loadLiveCategory(em, id);
      const effects = await (deps.urlKeys ?? new CategoryUrlKeyService()).lockAndCheck(em, id, input.writes, {
        mode: 'integration',
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      const result = { outcomes: effects.outcomes };
      changed = effects.changed;
      if (!changed) return { result, skipAudit: true };
      if (effects.slugChanged) deps.emit?.(categoryUpdatedEvent(id));
      const issues = effects.outcomes.flatMap((outcome) =>
        outcome.written ? [] : [{ channelId: outcome.channelId, languageCode: outcome.languageCode, key: outcome.key, issue: outcome.issue }],
      );
      return {
        result,
        before: { slug: effects.before.slug, urlKeys: effects.before.urlKeys },
        after: { slug: effects.after.slug, urlKeys: effects.after.urlKeys, issues },
      };
    },
    event: () => (changed ? categoryUrlKeysUpdatedEvent(id) : undefined),
  });
}

/**
 * `category.delete` — the admin soft delete (`DELETE …/categories/:id`), and
 * the port's `delete`. Emits `category.deleted.v1` on commit: the storefront's
 * category cache is flushed, and search re-indexes the category's products so
 * their documents drop its slug. A category with live children is refused, so
 * the deleted subtree is the category itself.
 */
export function makeDeleteCategoryCommand(
  input: { categoryId: string },
  deps: { urlKeys?: CategoryUrlKeyWriter | undefined } = {},
): Command<Category> {
  const id = input.categoryId;
  return boundedCategoryCommand({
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
      // Feature 214 — the delete releases the category's key rows (the exclusion constraint does not
      // see `deleted_at`), listed in the entry's before-state.
      const released = await (deps.urlKeys ?? new CategoryUrlKeyService()).releaseAll(em, id);
      cat.deletedAt = new Date();
      await em.flush();
      return {
        result: cat,
        before: { name: cat.name, slug: cat.slug, ...(released.length > 0 ? { urlKeys: released } : {}) },
        after: { deletedAt: cat.deletedAt },
      };
    },
    event: (cat) => categoryDeletedEvent(cat.id),
  });
}

/** {@link makeDisableFormerSpellingCommand}'s result: the row, and the revert record it kept in the row. */
export interface DisableFormerSpellingResult {
  readonly categoryId: string;
  readonly renameId: string;
  /**
   * The pre-state, kept in the row's `legacyRedirectRevert` (`audit-state.md` §4: the Command's own
   * operation row, never the audit entry) — the route answers 204 and returns nothing.
   */
  readonly revert: RevertRecord;
}

/** The live category a former-spelling write names: `404 CATEGORY_NOT_FOUND` otherwise (`admin-api.md` §3a). */
async function loadCategoryForFormerSpelling(em: EntityManager, categoryId: string): Promise<Category> {
  const cat = isUuidShape(categoryId) ? await em.findOne(Category, { id: categoryId, deletedAt: null }) : null;
  if (!cat) throw new HttpError(404, ERROR_CODES.CATEGORY_NOT_FOUND, 'Category not found.');
  return cat;
}

const formerSpellingState = (row: CategoryUpgradeSlugRename) => ({
  legacyRedirect: row.legacyRedirect,
  legacyRedirectDisabledAt: row.legacyRedirectDisabledAt ? new Date(row.legacyRedirectDisabledAt).toISOString() : null,
});

/**
 * Feature 214 (ruling OQ-5, research R-21 point 3, `contracts/admin-api.md` §3a) —
 * `category.former_spelling.disable`: switches off the 308 an upgrade-renamed category's old
 * spelling answers. Sets `legacy_redirect = false` and `legacy_redirect_disabled_at`; the row is
 * never deleted — it is the migration's audit substitute. `404 CATEGORY_NOT_FOUND` for an unknown
 * category, `404 NOT_FOUND` for a row that is not this category's or no longer redirects. The
 * revert record {@link makeUndoDisableFormerSpellingCommand} takes is kept in the row itself
 * (`legacyRedirectRevert`, audit-state §4), in the same transaction, and returned too. Emits
 * `category.url_keys.updated.v1`, so the storefront drops its cached answer for that spelling.
 */
export function makeDisableFormerSpellingCommand(input: { categoryId: string; renameId: string }): Command<DisableFormerSpellingResult> {
  const { categoryId, renameId } = input;
  return boundedCategoryCommand({
    action: 'category.former_spelling.disable',
    objectType: 'category',
    objectId: categoryId,
    run: async ({ em }) => {
      await loadCategoryForFormerSpelling(em, categoryId);
      const row = isUuidShape(renameId) ? await em.findOne(CategoryUpgradeSlugRename, { id: renameId, categoryId }) : null;
      if (!row || !row.legacyRedirect) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This former spelling of the category does not redirect.');
      }
      const before = formerSpellingState(row);
      row.legacyRedirect = false;
      row.legacyRedirectDisabledAt = new Date();
      const after = formerSpellingState(row);
      const revert: RevertRecord = { recordId: renameId, before, after };
      row.legacyRedirectRevert = revert;
      await em.flush();
      const identity = { renameId, categoryId, oldSlug: row.oldSlug };
      return {
        result: { categoryId, renameId, revert },
        before: { ...identity, legacyRedirect: true },
        after: { ...identity, legacyRedirect: false, disabledAt: after.legacyRedirectDisabledAt },
      };
    },
    event: () => categoryUrlKeysUpdatedEvent(categoryId),
  });
}

/**
 * Feature 214 — the undo of {@link makeDisableFormerSpellingCommand}, from the revert record that
 * Command kept in the row (never from its audit entry): sets the flag back, clears the timestamp
 * and spends the record when the row still carries what the disable wrote; a row changed since is
 * a conflict and is left alone. A row with no kept record (never disabled, or already undone) is
 * `404 NOT_FOUND`. Safe for the partial unique index: an old spelling has no other holder and can
 * never be a key. Emits `category.url_keys.updated.v1` when it restored the row.
 */
export function makeUndoDisableFormerSpellingCommand(input: { categoryId: string; renameId: string }): Command<UndoResult> {
  const { categoryId, renameId } = input;
  let restored = false;
  return boundedCategoryCommand({
    action: 'category.former_spelling.disable.undo',
    objectType: 'category',
    objectId: categoryId,
    run: async ({ em }) => {
      // Both ids are checked before the read, so a malformed one answers the same 404 as an unknown one.
      const kept =
        isUuidShape(renameId) && isUuidShape(categoryId)
          ? await em.findOne(CategoryUpgradeSlugRename, { id: renameId, categoryId })
          : null;
      const revert = kept?.legacyRedirectRevert ?? null;
      if (!kept || !revert) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This former spelling of the category has no disable to undo.');
      }
      const rowOf = (rec: RevertRecord) => em.findOne(CategoryUpgradeSlugRename, { id: rec.recordId, categoryId });
      const result = await applyUndo(em, [revert], {
        readCurrent: async (_em, rec) => {
          const row = await rowOf(rec);
          return row ? formerSpellingState(row) : null;
        },
        restore: async (_em, rec) => {
          const row = (await rowOf(rec))!;
          row.legacyRedirect = rec.before['legacyRedirect'] === true;
          row.legacyRedirectDisabledAt = null;
          row.legacyRedirectRevert = null;
          restored = true;
        },
      });
      if (!restored) return { result, skipAudit: true };
      await em.flush();
      return {
        result,
        before: { renameId: revert.recordId, categoryId, legacyRedirect: false, disabledAt: revert.after['legacyRedirectDisabledAt'] ?? null },
        after: { renameId: revert.recordId, categoryId, legacyRedirect: true },
      };
    },
    event: () => (restored ? categoryUrlKeysUpdatedEvent(categoryId) : undefined),
  });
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
  return boundedCategoryCommand({
    action: 'category.content.update',
    objectType: 'category',
    objectId: input.categoryId,
    run: async ({ em }) => {
      const found = isUuidShape(input.categoryId)
        ? await em.findOne(Category, { id: input.categoryId, deletedAt: null }, { populate: ['content'] })
        : null;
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
  });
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
  return boundedCategoryCommand({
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
  });
}
