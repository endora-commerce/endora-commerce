import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isCustomFieldValidationFailure,
  type CategoryContentEnvelope,
  type CategoryCreatedEvent,
  type CategoryDeletedEvent,
  type CategoryInventoryThresholdPatch,
  type CategoryUrlKeysResponse,
  type CategoryUrlKeysUpdatedEvent,
  type CategoryUrlKeyWrite,
  type CreateCategoryRequest,
  type CustomFieldMerge,
  type CustomFieldValuePort,
  type UpdateCategoryInput,
  type UpdateCategoryRequest,
  isUuidShape,
  normaliseCategoryUrlKey,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import { withCallerOptions, type CallerOptions, type Command, type CommandBus, type UndoResult } from '@endora-commerce/platform/commands';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Category } from '../entities/category.entity.js';
import {
  makeCreateCategoryCommand,
  makeDeleteCategoryCommand,
  makeDisableFormerSpellingCommand,
  makeSetCategoryContentCommand,
  makeSetCategoryInventoryThresholdsCommand,
  makeSetCategoryUrlKeysCommand,
  makeUndoDisableFormerSpellingCommand,
  makeUpdateCategoryCommand,
  type CategoryCustomFieldPatchMerge,
  type DisableFormerSpellingResult,
  type CategoryEventEmitter,
  type CategoryKeyWriteOptions,
  type SetCategoryUrlKeysResult,
  channelUrlKeyWrites,
} from '../commands/category.commands.js';
import { CategoryUrlKeyService } from './category-url-key.service.js';
import {
  confirmedShadowsRecord,
  findRedirectShadows,
  newlyLiveCategoryAddresses,
  withShadowWarnings,
  type CategoryRedirectShadow,
  type RedirectShadowSource,
} from './category-redirect-shadows.js';
import { withDeferredCategoryRevalidation, type CategoryRevalidator } from './category-revalidation-batch.js';
import { formerCategorySlugs } from './category-former-slugs.js';
import type { LinkableAssetReader } from './linkable-asset.js';

/**
 * Feature 068 — events this service publishes.
 *
 * `category.updated.v1` carries the changed category id. The search module
 * subscribes to it and re-indexes every product in the affected subtree,
 * because a category's slug and its activation state are both projected onto
 * the product documents (`categorySlugs`) that back the storefront PLP.
 */
export interface CategoryEvents extends Record<string, EventBase> {
  'category.updated.v1': EventBase & { categoryId: string };
  /**
   * A category was created (issue #1971). The storefront's category cache is
   * flushed on it; no product is in a new category yet, so search ignores it.
   * Payload: `categoryCreatedEventSchema` in `@endora-commerce/contracts`.
   */
  'category.created.v1': EventBase & CategoryCreatedEvent;
  /**
   * A category was soft-deleted (issue #1971). The storefront's category cache
   * is flushed on it, and search re-indexes the category's products, whose
   * documents carry its slug. Payload: `categoryDeletedEventSchema`.
   */
  'category.deleted.v1': EventBase & CategoryDeletedEvent;
  /**
   * The category's page content changed and nothing else did.
   *
   * A separate event rather than a second cause of `category.updated.v1`,
   * because that one is what `search` re-projects a whole subtree of products
   * on — the slug and the activation state are on the product documents, and
   * the page content is on none of them. Saving a paragraph should flush the
   * storefront's category cache and should not re-index a branch.
   */
  'category.content.updated.v1': EventBase & { categoryId: string };
  /**
   * Feature 214 — a key write changed one of the category's URL keys (its Global key, or a Channel
   * or Channel × language key). A Global key change also announces `category.updated.v1`; a change
   * of the scoped keys alone announces only this one, which re-indexes no product. Payload:
   * `categoryUrlKeysUpdatedEventSchema`.
   */
  'category.url_keys.updated.v1': EventBase & CategoryUrlKeysUpdatedEvent;
}

export type CategoryEventBus = EventBus<CategoryEvents>;

/**
 * CategoryAdminService (T090). Backs the admin Categories tree editor.
 *
 * Two invariants:
 *   - parent must exist (or be null for a root)
 *   - moving a category MUST NOT create a cycle — when reparenting, walk
 *     up the new parent's chain and refuse if the moved id appears.
 *
 * Both are enforced by the Commands in `../commands/category.commands.ts`,
 * which this service runs for the admin routes and for
 * `catalogCategoryCommandPort` alike (`specs/186-aggregate-ports/` US8).
 *
 * Soft delete (`deletedAt`) is used so categorised products keep their
 * historical reference; the public catalog filters them out.
 */

/**
 * The patch this service's `update` accepts.
 *
 * Published in `@endora-commerce/contracts` in feature 075's Phase P — the category write
 * port takes it — and aliased back here so the two cannot drift.
 */
export type { UpdateCategoryInput };

/**
 * Feature 214 — {@link UpdateCategoryInput} with the admin request's key fields: `channelUrlKeys`
 * (the Channel and Channel × language keys) and `confirmRedirectShadows` (ruling OQ-4a).
 */
export type UpdateCategoryWrite = UpdateCategoryInput & Pick<UpdateCategoryRequest, 'channelUrlKeys' | 'confirmRedirectShadows'>;

/**
 * The admin routes' options for a create or update: the Command's key options, and — ruling OQ-4a —
 * the interactive redirect-shadow check with the keys the operator confirmed. Absent (the command
 * port's `create` and `update`), no shadow is asked about.
 */
export interface CategoryAdminWriteOptions extends CategoryKeyWriteOptions {
  readonly redirectShadows?: { readonly confirmed: readonly string[] } | undefined;
}

export class CategoryAdminService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * Feature 005 / T027b — when injected, every newly-created Category
     * that does not declare explicit channel membership lands in the
     * system-default Sales Channel automatically (FR-011). Optional so
     * existing tests that construct this service without sales-channels
     * keep compiling; production composition.ts always provides it.
     */
    private readonly salesChannelMembership?: SalesChannelMembershipPort,
    /** Feature 054 — audits category writes co-transactionally when provided. */
    private readonly commandBus?: CommandBus,
    /** Feature 055 — validates + merges custom-field values on category write. */
    private readonly customFieldValues?: CustomFieldValuePort,
    /**
     * Feature 068 — publishes `category.updated.v1`. Only consulted on the
     * bus-less fallback path: when a Command Bus is injected it dispatches the
     * command's event itself, on commit.
     */
    private readonly events?: CategoryEventBus,
    /**
     * Feature 166 (FR-006) — `assets_library`'s read port, asked before a main
     * image is linked. A write that names a new image without it fails closed.
     */
    private readonly assets?: LinkableAssetReader,
    /**
     * Feature 214 — the storefront's category revalidator: every write runs in a deferred
     * revalidation scope, so the `catalog:categories` posts its events' subscribers request are
     * posted once (a Global key change announces two events). Absent, each subscriber posts at once.
     */
    private readonly categoryRevalidator?: CategoryRevalidator,
    /**
     * Feature 214, ruling OQ-4a — `url_redirects`' rule read behind the redirect-shadow check, asked
     * only while that module is present. Absent, no key write asks or warns.
     */
    private readonly redirectShadows?: RedirectShadowSource,
  ) {}

  /**
   * Ruling OQ-4a (research R-19) — the pre-flight before a key write's Command: the URL redirects
   * rules at the addresses the write makes newly live, `[]` while `url_redirects` is absent (the
   * port then is not resolved and nothing is read). A write the Command refuses (an unknown
   * category, a key outside the grammar) asks nothing: the Command answers it.
   */
  async #shadowsOf(categoryId: string | null, writes: readonly CategoryUrlKeyWrite[], slug?: string): Promise<CategoryRedirectShadow[]> {
    const source = this.redirectShadows;
    if (source === undefined || !source.isPresent()) return [];
    const preview = await this.#urlKeys.preview(this.emFactory(), categoryId, writes, slug);
    if (preview === null) return [];
    return findRedirectShadows(source, categoryId, newlyLiveCategoryAddresses(preview.before, preview.after, preview.channels));
  }

  /**
   * The admin routes' interactive check (ruling OQ-4a): `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`
   * naming every shadow whose key is not in the confirmed list; otherwise the Command's options with
   * the confirmed shadows its audit entry records. Without `redirectShadows` it asks nothing.
   */
  async #confirmShadows(
    categoryId: string | null,
    writes: readonly CategoryUrlKeyWrite[],
    slug: string | undefined,
    options: CategoryAdminWriteOptions | undefined,
  ): Promise<CategoryKeyWriteOptions | undefined> {
    if (options?.redirectShadows === undefined) return options;
    const { redirectShadows, ...keyOptions } = options;
    const shadows = await this.#shadowsOf(categoryId, writes, slug);
    if (shadows.length === 0) return keyOptions;
    const confirmed = new Set(redirectShadows.confirmed.map((key) => normaliseCategoryUrlKey(key)));
    const unconfirmed = shadows.filter((shadow) => !confirmed.has(shadow.key));
    if (unconfirmed.length > 0) {
      throw new HttpError(
        409,
        ERROR_CODES.CATEGORY_URL_KEY_SHADOWS_REDIRECT,
        'A URL redirects rule starts at an address this save gives the category. Check the addresses and confirm to save.',
        { shadows: unconfirmed },
      );
    }
    return { ...keyOptions, confirmedRedirectShadows: confirmedShadowsRecord(shadows) };
  }

  /** Feature 214 — the one category URL-key writer (stateless). */
  readonly #urlKeys = new CategoryUrlKeyService();

  /**
   * Feature 214 — a Command's second event (`category.url_keys.updated.v1` beside
   * `category.updated.v1` or `category.created.v1`). Emitted inside the Command's `run`, so the
   * Command Bus's scope buffers it to the commit and drops it on rollback.
   */
  readonly #emit: CategoryEventEmitter = (event) => {
    this.events?.emit(event.eventName as keyof CategoryEvents & string, event.payload as CategoryEvents[keyof CategoryEvents & string]);
  };

  #requireAssets(): LinkableAssetReader {
    if (!this.assets) {
      throw new Error('CategoryAdminService: the asset read port is not wired — a main image cannot be linked.');
    }
    return this.assets;
  }

  /** Validate + merge a custom-field patch, mapping validation errors to HTTP 422. */
  readonly #mergeCustomFields: CategoryCustomFieldPatchMerge = async (current, patch) => {
    if (!this.customFieldValues) return current;
    try {
      return await this.customFieldValues.validateAndMerge('category', current ?? {}, patch);
    } catch (err) {
      // Feature 075 — narrowed structurally, not by `instanceof` on
      // `custom_fields`' class. The guard tests `name` and the `errors`
      // array, which is what still works once each module is its own npm
      // package; and the re-throw below stays unconditional, so a
      // `ModuleDisabledError` from the port leaves through it.
      if (isCustomFieldValidationFailure(err)) {
        throw new HttpError(
          422,
          ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
          'One or more custom fields are invalid.',
          err.errors.map((e) => ({ path: e.field, issue: e.message })),
        );
      }
      throw err;
    }
  };

  /**
   * Runs one of the Category Commands (`../commands/category.commands.ts`)
   * through the Command Bus — co-transactional audit, the event on commit —
   * with the port caller's `source` and `extensions` added when there are any
   * (`specs/186-aggregate-ports/` US8). Without a bus (narrow unit tests) the
   * Command's `run` executes on a plain forked em and its event is emitted
   * directly; nothing is audited then.
   */
  async #run<T>(command: Command<T>, caller: CallerOptions = {}): Promise<T> {
    if (!this.categoryRevalidator) return this.#runCommand(command, caller);
    return withDeferredCategoryRevalidation(this.categoryRevalidator, () => this.#runCommand(command, caller));
  }

  async #runCommand<T>(command: Command<T>, caller: CallerOptions): Promise<T> {
    if (this.commandBus) return this.commandBus.run(withCallerOptions(command, caller));
    const em = this.emFactory();
    const outcome = await command.run({ em, actor: NO_BUS_ACTOR });
    await em.flush(); // no-op when the Command already flushed
    const event = command.event?.(outcome.result);
    if (event) {
      this.events?.emit(
        event.eventName as keyof CategoryEvents & string,
        event.payload as CategoryEvents[keyof CategoryEvents & string],
      );
    }
    return outcome.result;
  }

  async listAll(): Promise<Category[]> {
    const em = this.emFactory();
    return em.find(
      Category,
      { deletedAt: null },
      { orderBy: { sortOrder: 'asc', slug: 'asc' } },
    );
  }

  /** Issues #3087, #3088 — the slugs a category had before, by category id. */
  async formerSlugs(): Promise<Map<string, string[]>> {
    return formerCategorySlugs(this.emFactory());
  }

  /**
   * `category.create` (`POST …/categories`, `catalogCategoryCommandPort.create`).
   * Feature 005 / FR-011 — the Command binds the category to Default inside its
   * own transaction (issue #1970).
   */
  async create(input: CreateCategoryRequest, caller?: CallerOptions, options?: CategoryAdminWriteOptions): Promise<Category> {
    const keyOptions = await this.#confirmShadows(null, channelUrlKeyWrites(input.channelUrlKeys), input.slug, options);
    return this.#run(
      makeCreateCategoryCommand(
        {
          mergeCustomFields: this.#mergeCustomFields,
          salesChannelMembership: this.salesChannelMembership,
          urlKeys: this.#urlKeys,
          emit: this.#emit,
        },
        input,
        keyOptions,
      ),
      caller,
    );
  }

  /**
   * `category.update` (`PATCH …/categories/:id`, and the port's `update` and
   * `move`). `customFieldValues` is a patch validated with the administrator's
   * rules.
   */
  async update(id: string, input: UpdateCategoryWrite, caller?: CallerOptions, options?: CategoryAdminWriteOptions): Promise<Category> {
    const { customFieldValues, ...patch } = input;
    const keyed = patch.slug !== undefined || patch.channelUrlKeys !== undefined;
    const keyWrites: CategoryUrlKeyWrite[] = [
      ...(patch.slug !== undefined ? [{ channelId: null, languageCode: null, key: patch.slug }] : []),
      ...channelUrlKeyWrites(patch.channelUrlKeys),
    ];
    const keyOptions = keyed ? await this.#confirmShadows(id, keyWrites, undefined, options) : withoutShadowCheck(options);
    return this.#run(
      makeUpdateCategoryCommand(
        { linkableAssets: () => this.#requireAssets(), urlKeys: this.#urlKeys, emit: this.#emit },
        {
          categoryId: id,
          patch,
          ...(customFieldValues !== undefined
            ? { customFields: (current: Record<string, unknown>) => this.#mergeCustomFields(current, customFieldValues) }
            : {}),
        },
        keyOptions,
      ),
      caller,
    );
  }

  /**
   * Feature 214 — `category.url_keys.set` (`catalogCategoryCommandPort.setUrlKeys`): the keys at the
   * scopes named, in the writer's integration mode; one outcome per write. Ruling OQ-4a — never a
   * refusal for a URL redirects rule at a new address: the written key's outcome carries a
   * `shadows_redirect` warning per rule, found before the Command.
   */
  async setUrlKeys(id: string, writes: readonly CategoryUrlKeyWrite[], caller?: CallerOptions): Promise<SetCategoryUrlKeysResult> {
    const shadows = await this.#shadowsOf(id, writes);
    const result = await this.#run(makeSetCategoryUrlKeysCommand({ urlKeys: this.#urlKeys, emit: this.#emit }, { categoryId: id, writes }), caller);
    return shadows.length === 0 ? result : { ...result, outcomes: withShadowWarnings(result.outcomes, shadows) };
  }

  /**
   * Feature 214 — `category.former_spelling.disable` (`POST …/:id/former-spellings/:renameId/disable`,
   * `contracts/admin-api.md` §3a). The result carries the revert record its undo takes.
   */
  async disableFormerSpelling(id: string, renameId: string): Promise<DisableFormerSpellingResult> {
    return this.#run(makeDisableFormerSpellingCommand({ categoryId: id, renameId }));
  }

  /** Feature 214 — the undo of {@link disableFormerSpelling}, from the revert record it kept in the row. */
  async undoDisableFormerSpelling(id: string, renameId: string): Promise<UndoResult> {
    return this.#run(makeUndoDisableFormerSpellingCommand({ categoryId: id, renameId }));
  }

  /** Feature 214 — `GET …/categories/:id/url-keys` (`contracts/admin-api.md` §2). */
  async readUrlKeys(id: string): Promise<CategoryUrlKeysResponse['data']> {
    return this.#urlKeys.read(this.emFactory(), id);
  }

  /**
   * `category.update` with the custom-field bag only, the caller's merge in
   * place of the admin's validated patch (`catalogCategoryCommandPort.setCustomFieldValues`,
   * research R-20.2). The caller validates inside `merge`.
   */
  async setCustomFieldValues(id: string, merge: CustomFieldMerge, caller?: CallerOptions): Promise<Category> {
    return this.#run(
      makeUpdateCategoryCommand(
        { linkableAssets: () => this.#requireAssets(), urlKeys: this.#urlKeys, emit: this.#emit },
        { categoryId: id, patch: {}, customFields: merge },
      ),
      caller,
    );
  }

  /** `category.delete` (`DELETE …/categories/:id`, `catalogCategoryCommandPort.delete`). */
  async softDelete(id: string, caller?: CallerOptions): Promise<void> {
    await this.#run(makeDeleteCategoryCommand({ categoryId: id }, { urlKeys: this.#urlKeys }), caller);
  }

  /**
   * The category's page content — the whole per-language envelope, or `null`
   * when none was authored. 404 for an unknown or soft-deleted category.
   *
   * `populate: ['content']` is what loads it: the property is lazy, so every
   * other read of this entity leaves the document in the database.
   */
  async getContent(id: string): Promise<CategoryContentEnvelope> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Category not found.');
    const cat = await this.emFactory().findOne(
      Category,
      { id, deletedAt: null },
      { populate: ['content'] },
    );
    if (!cat) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Category not found.');
    return cat.content ?? null;
  }

  /**
   * Replace the category's page content. `null` clears it.
   *
   * Its own Command (`category.content.update`) and its own event, rather
   * than one more key on {@link update}: the document is authored on its own
   * screen, saved on its own button, and may weigh a megabyte — so the audit
   * row records **which languages** the envelope carried before and after,
   * never the documents, and the event is the one that does not re-index the
   * category's products (see {@link CategoryEvents}).
   */
  async setContent(
    id: string,
    content: CategoryContentEnvelope,
  ): Promise<CategoryContentEnvelope> {
    const cat = await this.#run(makeSetCategoryContentCommand({ contentAssets: this.assets }, { categoryId: id, content }));
    return cat.content ?? null;
  }

  /**
   * Set the inventory display-band thresholds on a category — the Command
   * `category.inventory_thresholds.set` (`specs/186-aggregate-ports/` US8,
   * research R-20.3), run by `catalogCategoryCommandPort.setInventoryThresholds`
   * for `inventory`'s threshold admin.
   *
   * `inventory` owns the meaning of these three columns and stored them here
   * because the storefront resolver reads them alongside the category row.
   * Deliberately not {@link update}: no `category.updated.v1` (nothing on a
   * product document changes) and no `category.update` entry, whose state
   * would read as a rename. The entry is this action's own, with the three
   * columns before and after; `inventory`'s `low_stock_threshold.update`
   * summary no longer counts the category half.
   */
  async setInventoryThresholds(
    id: string,
    patch: CategoryInventoryThresholdPatch,
    caller?: CallerOptions,
  ): Promise<Category> {
    return this.#run(makeSetCategoryInventoryThresholdsCommand({ categoryId: id, patch }), caller);
  }
}

/** The Command's key options without the admin's shadow check: a write that names no key asks nothing. */
function withoutShadowCheck(options: CategoryAdminWriteOptions | undefined): CategoryKeyWriteOptions | undefined {
  if (options === undefined) return undefined;
  const { redirectShadows: _ignored, ...keyOptions } = options;
  return keyOptions;
}

/** The actor a no-bus run hands its Command; nothing is audited on that path. */
const NO_BUS_ACTOR = {
  actorAdminUserId: null,
  impersonatedCustomerAccountId: null,
  kind: 'system',
} as const;
