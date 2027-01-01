import { z, type ZodType } from 'zod';
import {
  CATEGORY_CHANNEL_URL_KEYS_MAX,
  createCategoryRequestSchema,
  ERROR_CODES,
  thresholdTripleSchema,
  updateCategoryRequestSchema,
  uuidSchema,
  type AggregateCommandOptions,
  type CatalogCategoryCommandPort,
  type CatalogCategoryRecord,
  type CategoryInventoryThresholdPatch,
  type CategoryMoveInput,
  type CreateCategoryRequest,
  type CustomFieldMerge,
  type CategoryUrlKeyWrite,
  type CategoryUrlKeyWriteOutcome,
  type UpdateCategoryInput,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { assertCallerSource, type CallerOptions } from '@endora-commerce/platform/commands';
import { assertExpectedVersionShape } from '../commands/expected-version.js';
import { toCatalogCategoryRecord } from './catalog-category-read.service.js';
import type { CategoryAdminService } from './category-admin.service.js';

/**
 * `catalogCategoryCommandPort` (`specs/186-aggregate-ports/` US8, issue #1826)
 * — the Category aggregate's write port. The contract, the refusals and the
 * options are `CatalogCategoryCommandPort` in `@endora-commerce/contracts`.
 *
 * **It checks no permission.** The caller is the gate. Each method validates
 * `source` before it reads anything (issue #1922), parses its input with the
 * admin route's schema (a refusal is `422 VALIDATION_FAILED`), and runs the
 * Command factory the route runs, through the route's own runner,
 * `CategoryAdminService`, which adds the caller's `source` and `extensions`
 * (`withCallerOptions`) and performs what the route does beside the write —
 * the default-channel bind after a create. `expectedVersion` is ignored: a
 * category has no version (research R-5). Its shape is still checked as the
 * Product port checks it, so a negative or non-integer value is refused
 * `422 VALIDATION_FAILED` on both (issue #1999).
 *
 * The service arrives as a getter so it is resolved from the container per
 * call — the module's own gated port, which a singleton may not hold.
 */

/** `move`'s input, as the admin `PATCH` would carry it: a parent (or none) and an optional sort order. */
const moveInputSchema = z
  .object({ parentId: uuidSchema.nullable(), position: z.number().int().optional() })
  .strict();

/**
 * Feature 214 — `setUrlKeys`' writes: `channelId` `null` = the Global key, `key` `null` = inherit.
 * The grammar, the scopes and the Global inherit are the writer's refusals.
 */
const urlKeyWritesSchema = z
  .array(
    z
      .object({
        channelId: uuidSchema.nullable(),
        languageCode: z.string().min(1).max(16).nullable(),
        key: z.string().max(1000).nullable(),
      })
      .strict(),
  )
  .max(CATEGORY_CHANNEL_URL_KEYS_MAX);

/** An integer written as a string, as Postgres casts one into an `integer` column. */
const INTEGER_STRING = /^\s*[+-]?\d+\s*$/;

/**
 * One threshold: an integer, `null`, or an integer written as a string
 * (`"5"`), which the threshold write took before the port, the column casting
 * it (issue #1999, research R-20.4). A non-integer is refused.
 */
const thresholdValueSchema = z.preprocess(
  (value) => (typeof value === 'string' && INTEGER_STRING.test(value) ? Number(value) : value),
  thresholdTripleSchema.shape.high,
);

/**
 * `setInventoryThresholds`' patch. Not strict: a key other than the three is
 * ignored, as the threshold write before the port ignored it, so callers that
 * moved onto this port get the answers they had (research R-16.5, R-20.4).
 */
const thresholdPatchSchema = z.object({
  high: thresholdValueSchema.optional(),
  medium: thresholdValueSchema.optional(),
  low: thresholdValueSchema.optional(),
});

/**
 * Parses a port input with the admin route's schema; a refusal is the
 * platform's `422 VALIDATION_FAILED` with a field error per issue.
 */
function parseOrRefuse<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new HttpError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    'The category write is invalid.',
    parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), issue: issue.message })),
  );
}

/** Drops the keys a parse answered as `undefined`: an absent key is left alone, never written. */
function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * {@link definedOnly}, and inside the custom-field patch too: a value given as
 * `undefined` is an absent key, so the field is left alone rather than
 * cleared (issue #1999). `null` still clears.
 */
function definedPatch(patch: UpdateCategoryInput): UpdateCategoryInput {
  const defined = definedOnly(patch);
  return defined.customFieldValues ? { ...defined, customFieldValues: definedOnly(defined.customFieldValues) } : defined;
}

/**
 * The caller's options as the Commands take them. A malformed `source` or
 * `expectedVersion` is refused here, first, so nothing is read or written for
 * it (issues #1922, #1999).
 */
function callerOf(options: AggregateCommandOptions): CallerOptions {
  assertCallerSource(options);
  assertExpectedVersionShape(options);
  return { source: options.source, extensions: options.extensions };
}

export class CatalogCategoryCommandService implements CatalogCategoryCommandPort {
  constructor(private readonly getService: () => CategoryAdminService) {}

  async create(input: CreateCategoryRequest, options: AggregateCommandOptions = {}): Promise<CatalogCategoryRecord> {
    const caller = callerOf(options);
    const body = definedOnly(parseOrRefuse(createCategoryRequestSchema, input));
    return toCatalogCategoryRecord(await this.getService().create(body, caller));
  }

  async update(
    id: string,
    input: UpdateCategoryInput,
    options: AggregateCommandOptions = {},
  ): Promise<CatalogCategoryRecord> {
    const caller = callerOf(options);
    const patch = definedPatch(parseOrRefuse(updateCategoryRequestSchema, input ?? {}) as UpdateCategoryInput);
    return toCatalogCategoryRecord(await this.getService().update(id, patch, caller));
  }

  async move(id: string, input: CategoryMoveInput, options: AggregateCommandOptions = {}): Promise<CatalogCategoryRecord> {
    const caller = callerOf(options);
    const { parentId, position } = parseOrRefuse(moveInputSchema, input);
    // Research R-20.1 — the admin tree editor moves a category with the same
    // `PATCH` that edits it, so a move is `category.update` with the parent
    // (and the sort order, when given) and nothing else.
    const cat = await this.getService().update(
      id,
      { parentCategoryId: parentId, ...(position !== undefined ? { sortOrder: position } : {}) },
      caller,
    );
    return toCatalogCategoryRecord(cat);
  }

  async delete(id: string, options: AggregateCommandOptions = {}): Promise<void> {
    const caller = callerOf(options);
    await this.getService().softDelete(id, caller);
  }

  async setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options: AggregateCommandOptions = {},
  ): Promise<CatalogCategoryRecord> {
    const caller = callerOf(options);
    if (typeof merge !== 'function') {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The category write is invalid.', [
        { path: 'merge', issue: 'Expected a function.' },
      ]);
    }
    return toCatalogCategoryRecord(await this.getService().setCustomFieldValues(id, merge, caller));
  }

  async setInventoryThresholds(
    id: string,
    patch: CategoryInventoryThresholdPatch,
    options: AggregateCommandOptions = {},
  ): Promise<CatalogCategoryRecord> {
    const caller = callerOf(options);
    const body = definedOnly(parseOrRefuse(thresholdPatchSchema, patch ?? {})) as CategoryInventoryThresholdPatch;
    return toCatalogCategoryRecord(await this.getService().setInventoryThresholds(id, body, caller));
  }

  async setUrlKeys(
    id: string,
    writes: readonly CategoryUrlKeyWrite[],
    options: AggregateCommandOptions = {},
  ): Promise<{ outcomes: CategoryUrlKeyWriteOutcome[] }> {
    const caller = callerOf(options);
    const parsed = parseOrRefuse(urlKeyWritesSchema, writes);
    const { outcomes } = await this.getService().setUrlKeys(id, parsed, caller);
    return { outcomes };
  }
}
