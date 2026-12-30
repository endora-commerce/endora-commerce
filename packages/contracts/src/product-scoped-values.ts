/**
 * Feature 174 (`specs/174-product-editor-scope-switcher/contracts/scoped-values-api.md`; research
 * R4–R8, R21) — the product editor's one read, one save, copy to channels and the editor scope
 * preference. Owner: `catalog`.
 *
 * Every scoped value is written in the one write encoding (`scoped-write-encoding.ts`): absent or
 * `""` = no change, `null` = empty override, `{ inherit: true }` = inherit, else the value. Field
 * paths and scope sets: `product-scope-model.ts`. Bounds (R21): every object is strict, record
 * keys are validated (and `__proto__` / `constructor` / `prototype` refused), lengths and the
 * changed-cell count are capped; the service reads the records into a `Map`.
 */

import { z } from 'zod';
import { ERROR_CODES } from './errors.js';
import { isoDateTimeSchema, productVisibilitySchema, UUID_SHAPE_PATTERN, uuidSchema } from './common.js';
import { PRODUCT_DESCRIPTION_MAX, PRODUCT_NAME_MAX, productStatusSchema, productTypeSchema } from './catalog.js';
import { customFieldAdminAccessSchema } from './custom-fields.js';
import { ORDER_MINIMUM_MAX } from './order-minimums.js';
import { SCOPED_SOURCES, type ScopeRef, type ScopedSource } from './product-scope-model.js';
import { fieldPathSchema, scopeMissingValueSchema, scopeRequestSchema, scopeWarningSchema } from './product-scopes.js';
import { PRODUCT_URL_KEY_MAX, productSlugSchema, URL_KEY_TAKEOVER_MAX } from './product-url-keys.js';
import { scopeVersionTokenSchema, scopedWrite } from './scoped-write-encoding.js';
import { HTTP_URL_PATTERN } from './http-url-pattern.js';
import { ogImageUrlSchema, SEO_PRODUCT_META_MAX, seoPageRobotsTokenSchema } from './seo.js';
import { SEO_CANONICAL_OVERRIDE_MAX_LENGTH } from './seo-page-directives.js';

// --- Bounds (R21) -----------------------------------------------------------------------------

/** The longest text attribute value at any scope. */
export const SCOPED_TEXT_ATTRIBUTE_MAX = 4000;
/** The most organisations one audience value names. */
export const SCOPED_AUDIENCE_ORGANIZATIONS_MAX = 500;
/** The most changed cells one save carries. */
export const SCOPED_SAVE_CELLS_MAX = 500;
/** Route body limits, in bytes. */
export const SCOPED_VALUES_BODY_LIMIT = 1024 * 1024;
export const SCOPED_VALUES_COPY_BODY_LIMIT = 64 * 1024;
/** A before / after audit cell longer than this is stored `{ truncated, length, sha256 }`. */
export const SCOPED_AUDIT_CELL_MAX_BYTES = 4096;
/** The most target channels one copy names. */
export const SCOPED_COPY_TARGETS_MAX = 64;

export { SEO_PRODUCT_META_MAX };

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A gallery, attachment or packaging-unit key: the shared uuid shape, lowercase only, as the rows store it. */
const uuidKeySchema = z.string().regex(new RegExp(`^${UUID_SHAPE_PATTERN.replaceAll('a-fA-F', 'a-f')}$`), 'uuid key');
const attributeKeySchema = z
  .string()
  .regex(/^[a-z0-9_]{1,64}$/, 'attribute key')
  .refine((key) => !FORBIDDEN_RECORD_KEYS.has(key), 'reserved key');

/** An absolute `http:` / `https:` URL — the only image URLs product SEO accepts (R21). */
/**
 * A record of at most `max` keys, every key matching `keySchema` and none reserved — checked on
 * the raw object **before** any entry is parsed (R21, C1 review), so an oversized body is refused
 * without parsing it and a `__proto__` own key (as `JSON.parse` produces it) is refused rather
 * than silently dropped when the parsed record is assembled.
 */
function boundedRecord<K extends z.ZodType<string>, V extends z.ZodType>(keySchema: K, valueSchema: V, max: number) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return;
      const keys = Object.keys(raw);
      if (keys.length > max) {
        ctx.addIssue({ code: 'custom', message: `At most ${max} keys.` });
        return;
      }
      for (const key of keys) {
        if (FORBIDDEN_RECORD_KEYS.has(key)) ctx.addIssue({ code: 'custom', path: [key], message: 'reserved key' });
      }
    })
    .pipe(z.record(keySchema, valueSchema));
}

export const httpUrlSchema = z
  .string()
  .max(SEO_PRODUCT_META_MAX.ogImageUrl)
  .regex(HTTP_URL_PATTERN, 'http(s) URL');

// --- §1 Scope ---------------------------------------------------------------------------------

export const scopeRefSchema: z.ZodType<ScopeRef> = z.discriminatedUnion('level', [
  z.object({ level: z.literal('global') }),
  z.object({ level: z.literal('channel'), channelId: uuidSchema }),
  z.object({ level: z.literal('channel_language'), channelId: uuidSchema, languageCode: z.string().min(1).max(16) }),
]);

export { scopeRequestSchema };

// --- §2 Read ----------------------------------------------------------------------------------

export const scopedSourceSchema = z.enum(SCOPED_SOURCES as unknown as [ScopedSource, ...ScopedSource[]]);
export const scopeLevelShortSchema = z.enum(['G', 'C', 'CL']);

/** The level an inherited value comes from: the channel (`C`) or Global (`G`). */
export const INHERITED_LEVELS = ['G', 'C'] as const;
export type InheritedLevel = (typeof INHERITED_LEVELS)[number];

/** One field at the read's scope (FR-109). */
export function scopedFieldViewSchema<S extends z.ZodType>(valueSchema: S) {
  return z.object({
    /** The effective value; `null` when the source is `set_empty` or `absent`. */
    value: valueSchema.nullable(),
    source: scopedSourceSchema,
    /** Present when the source is `set` / `set_empty`: the value stored at this scope. */
    ownValue: valueSchema.nullable().optional(),
    /**
     * Present at Channel and Channel × language, absent at Global (owner decision 2026-11-03):
     * what the field would read if it inherited at this scope — the parent's effective value
     * (`null` for a deliberately empty parent, or for no value at Global) and the level it comes
     * from.
     */
    inheritedValue: z
      .object({ value: valueSchema.nullable(), level: z.enum(INHERITED_LEVELS) })
      .strict()
      .optional(),
    levels: z.array(scopeLevelShortSchema),
    /** The scope's level is in `levels` (FR-082). */
    supportedHere: z.boolean(),
    /** Refuses an empty override (FR-062). */
    required: z.boolean(),
  });
}
export type ScopedFieldView<T> = {
  value: T | null;
  source: ScopedSource;
  ownValue?: T | null;
  inheritedValue?: { value: T | null; level: InheritedLevel } | undefined;
  levels: Array<'G' | 'C' | 'CL'>;
  supportedHere: boolean;
  required: boolean;
};

const windowValueSchema = z.object({ from: isoDateTimeSchema.nullable(), until: isoDateTimeSchema.nullable() }).strict();
const audienceValueSchema = z
  .object({
    visibility: productVisibilitySchema,
    allowedOrganizationIds: z.array(uuidSchema).max(SCOPED_AUDIENCE_ORGANIZATIONS_MAX),
  })
  .strict();
/**
 * The roles keyed by the camelCase name of the gallery label (`baseImage` = `base_image`,
 * Principle VI: API keys are camelCase; the label spelling stays a value).
 */
const galleryRolesView = z.object({
  baseImage: scopedFieldViewSchema(uuidSchema),
  smallImage: scopedFieldViewSchema(uuidSchema),
  thumbnail: scopedFieldViewSchema(uuidSchema),
});
const seoView = z.object({
  title: scopedFieldViewSchema(z.string()),
  description: scopedFieldViewSchema(z.string()),
  ogTitle: scopedFieldViewSchema(z.string()),
  ogDescription: scopedFieldViewSchema(z.string()),
  ogImageUrl: scopedFieldViewSchema(z.string()),
});

/** §2.1 — what the completeness gate reports at the read's scope (FR-097). */
export const completenessSummarySchema = z.discriminatedUnion('level', [
  z.object({ level: z.literal('channel_language'), missing: z.array(scopeMissingValueSchema) }),
  z.object({
    level: z.literal('channel'),
    missing: z.array(z.object({ field: scopeMissingValueSchema, languages: z.array(z.string()) })),
  }),
  z.object({ level: z.literal('global'), incompleteScopes: z.number().int().nonnegative() }),
]);
export type CompletenessSummary = z.infer<typeof completenessSummarySchema>;

export const scopedValuesDataSchema = z.object({
  scope: scopeRefSchema,
  /** `products.scope_version`, opaque (R7). */
  version: z.string(),
  validScopes: z.object({
    channels: z.array(
      z.object({
        channelId: uuidSchema,
        name: z.string(),
        languages: z.array(z.object({ code: z.string(), name: z.string() })),
      }),
    ),
  }),
  /** Global-only fields, always the Global value (FR-081). */
  product: z.object({
    sku: z.string(),
    type: productTypeSchema,
    attributeSetId: uuidSchema,
    categoryIds: z.array(uuidSchema),
    archivedAt: isoDateTimeSchema.nullable(),
    slugGlobal: z.string(),
    manageStock: z.boolean(),
    backorderEnabled: z.boolean(),
    lowStockThreshold: z.number().int().nullable(),
    lowStockThresholdMode: z.enum(['cumulative', 'per_warehouse']),
    fulfilmentStrategy: z.string().nullable(),
    fulfilmentStrategyWarehouseOrder: z.array(uuidSchema).nullable(),
    downloadAssetId: uuidSchema.nullable(),
    downloadUrl: z.string().nullable(),
    allowedOrganizationIds: z.array(uuidSchema),
  }),
  fields: z.object({
    name: scopedFieldViewSchema(z.string()),
    description: scopedFieldViewSchema(z.string()),
    status: scopedFieldViewSchema(productStatusSchema),
    window: scopedFieldViewSchema(windowValueSchema),
    audience: scopedFieldViewSchema(audienceValueSchema),
    minOrderQuantity: scopedFieldViewSchema(z.number().int()),
    returnable: scopedFieldViewSchema(z.boolean()),
    urlKey: scopedFieldViewSchema(z.string()),
  }),
  attributes: z.array(
    z.object({
      key: z.string(),
      label: z.record(z.string(), z.string()),
      valueType: z.string(),
      isRequired: z.boolean(),
      /**
       * Issue #1336 (feature 175 FR-036) — the attribute's admin access level: the editor shows a
       * `read` value with no input and leaves a `hidden` one out. Absent from an older read (`edit`).
       * The panel's convenience only: no write path reads it (FR-007).
       */
      adminAccess: customFieldAdminAccessSchema.optional(),
      view: scopedFieldViewSchema(z.unknown()),
    }),
  ),
  gallery: z.object({
    items: z.array(
      z.object({
        id: uuidSchema,
        assetId: uuidSchema,
        url: z.string(),
        position: z.number().int().nonnegative(),
        altText: scopedFieldViewSchema(z.string()),
        hidden: scopedFieldViewSchema(z.boolean()),
        /** The asset's own alt text in the scope's language — the derived fallback. */
        assetAltText: z.string().nullable(),
      }),
    ),
    roles: galleryRolesView,
  }),
  attachments: z.array(
    z.object({
      id: uuidSchema,
      assetId: uuidSchema,
      typeId: uuidSchema,
      position: z.number().int().nonnegative(),
      fileName: z.string(),
      name: scopedFieldViewSchema(z.string()),
      description: scopedFieldViewSchema(z.string()),
      hidden: scopedFieldViewSchema(z.boolean()),
    }),
  ),
  packagingUnits: z.array(
    z.object({
      id: uuidSchema,
      baseQuantity: z.number().int().positive(),
      position: z.number().int().nonnegative(),
      isDefault: z.boolean(),
      minOrderUnits: z.number().int().positive().nullable(),
      name: scopedFieldViewSchema(z.string()),
    }),
  ),
  /** `null` when `seo` is not effectively present (FR-092). */
  seo: seoView.nullable(),
  completeness: completenessSummarySchema,
  /** Names for audience lists (163 U1). */
  organizations: z.array(z.object({ id: uuidSchema, name: z.string() })),
});
export type ScopedValuesData = z.infer<typeof scopedValuesDataSchema>;

export const scopedValuesResponseSchema = z.object({ data: scopedValuesDataSchema });
export type ScopedValuesResponse = z.infer<typeof scopedValuesResponseSchema>;

/** `GET …/scoped-values` query: the scope (§1). */
export const scopedValuesQuerySchema = scopeRequestSchema;

// --- §3 Save ----------------------------------------------------------------------------------

const nameValue = z.string().min(1).max(PRODUCT_NAME_MAX);
const descriptionValue = z.string().max(PRODUCT_DESCRIPTION_MAX);
const textValue = (max: number) => z.string().max(max);

/**
 * The longest canonical cell the save parses: twice the §1 limit, so an over-long cell still
 * reaches the write port and is refused there as `too_long` rather than as a malformed body.
 */
const SEO_CANONICAL_CELL_WIRE_MAX = SEO_CANONICAL_OVERRIDE_MAX_LENGTH * 2;

/** The Global-only product fields a save writes at Global (FR-081); elsewhere `GLOBAL_ONLY_FIELD`. */
export const globalOnlyProductFieldsSchema = z
  .object({
    sku: z.string().min(1).max(255),
    attributeSetId: uuidSchema,
    categoryIds: z.array(uuidSchema).max(500),
    manageStock: z.boolean(),
    backorderEnabled: z.boolean(),
    lowStockThreshold: z.number().int().nonnegative().nullable(),
    lowStockThresholdMode: z.enum(['cumulative', 'per_warehouse']),
    fulfilmentStrategy: z
      .enum(['any', 'default_first', 'lowest_stock_first', 'highest_stock_first', 'defined_order'])
      .nullable(),
    fulfilmentStrategyWarehouseOrder: z.array(uuidSchema).max(500).nullable(),
    downloadAssetId: uuidSchema.nullable(),
    downloadUrl: z.string().url().max(2048).nullable(),
  })
  .partial()
  .strict();
export type GlobalOnlyProductFields = z.infer<typeof globalOnlyProductFieldsSchema>;

/**
 * An attribute value: its schema is the attribute's value type, checked by the service against
 * the definition (scope set, type, options, the 4 000-character text cap).
 */
const attributeValue = z.union([
  z.string().max(SCOPED_TEXT_ATTRIBUTE_MAX),
  z.number(),
  z.boolean(),
  z.array(z.string().max(255)).max(500),
]);

export const scopedValueChangesSchema = z
  .object({
    product: globalOnlyProductFieldsSchema.optional(),
    name: scopedWrite(nameValue),
    description: scopedWrite(descriptionValue),
    status: scopedWrite(productStatusSchema),
    window: scopedWrite(windowValueSchema),
    audience: scopedWrite(audienceValueSchema),
    minOrderQuantity: scopedWrite(z.number().int().min(1).max(ORDER_MINIMUM_MAX)),
    returnable: scopedWrite(z.boolean()),
    urlKey: scopedWrite(
      z
        .string()
        .max(PRODUCT_URL_KEY_MAX)
        .transform((raw) => raw.normalize('NFC').toLowerCase())
        .pipe(productSlugSchema),
    ),
    /** Honoured only by interactive `catalog:write` routes (163 FR-072). */
    confirmTakeover: z.array(productSlugSchema).max(URL_KEY_TAKEOVER_MAX).optional(),
    attributes: boundedRecord(attributeKeySchema, scopedWrite(attributeValue), SCOPED_SAVE_CELLS_MAX)
      .describe('Attribute key to the value written at this scope, or to `{ "inherit": true }`.')
      .optional(),
    gallery: z
      .object({
        items: boundedRecord(
          uuidKeySchema,
          z.object({ altText: scopedWrite(textValue(255)), hidden: scopedWrite(z.boolean()) }).strict(),
          SCOPED_SAVE_CELLS_MAX,
        )
          .describe('Gallery item id to its `altText` and `hidden` at this scope.')
          .optional(),
        roles: z
          .object({
            baseImage: scopedWrite(uuidSchema),
            smallImage: scopedWrite(uuidSchema),
            thumbnail: scopedWrite(uuidSchema),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    attachments: boundedRecord(
      uuidKeySchema,
      z
        .object({
          name: scopedWrite(z.string().min(1).max(160)),
          description: scopedWrite(textValue(4000)),
          hidden: scopedWrite(z.boolean()),
        })
        .strict(),
      SCOPED_SAVE_CELLS_MAX,
    )
      .describe('Attachment id to its `name`, `description` and `hidden` at this scope.')
      .optional(),
    packagingUnits: boundedRecord(
      uuidKeySchema,
      z.object({ name: scopedWrite(z.string().min(1).max(160)) }).strict(),
      SCOPED_SAVE_CELLS_MAX,
    )
      .describe('Packaging unit id to its `name` at this scope.')
      .optional(),
    seo: z
      .object({
        title: scopedWrite(textValue(SEO_PRODUCT_META_MAX.title)),
        description: scopedWrite(textValue(SEO_PRODUCT_META_MAX.description)),
        ogTitle: scopedWrite(textValue(SEO_PRODUCT_META_MAX.ogTitle)),
        ogDescription: scopedWrite(textValue(SEO_PRODUCT_META_MAX.ogDescription)),
        // Spec 216, ruling OQ-4 — the shared rule of the editor, the products file and the SEO
        // screen: an http(s) address without credentials, or a path starting with a single `/`.
        ogImageUrl: scopedWrite(ogImageUrlSchema),
        // Spec 220 (`directives-api.md` §3) — the page directives. A canonical cell is taken as
        // written: its §1 problems, a target that is the product itself and a missing target are
        // `seo`'s write port's to refuse (`422 SCOPED_VALUE_INVALID`, naming the reason).
        robots: scopedWrite(seoPageRobotsTokenSchema),
        canonical: scopedWrite(z.string().max(SEO_CANONICAL_CELL_WIRE_MAX)),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ScopedValueChanges = z.infer<typeof scopedValueChangesSchema>;

/** The number of changed cells in a `changes` body — the 500-cell cap counts these. */
export function countChangedCells(changes: ScopedValueChanges): number {
  let count = 0;
  const countObject = (value: object | undefined) => {
    if (value === undefined) return;
    for (const entry of Object.values(value)) if (entry !== undefined) count += 1;
  };
  for (const key of ['name', 'description', 'status', 'window', 'audience', 'minOrderQuantity', 'returnable', 'urlKey'] as const) {
    if (changes[key] !== undefined) count += 1;
  }
  countObject(changes.product);
  countObject(changes.attributes);
  for (const item of Object.values(changes.gallery?.items ?? {})) countObject(item);
  countObject(changes.gallery?.roles);
  for (const attachment of Object.values(changes.attachments ?? {})) countObject(attachment);
  for (const unit of Object.values(changes.packagingUnits ?? {})) countObject(unit);
  countObject(changes.seo);
  return count;
}

export const saveScopedValuesRequestSchema = z
  .object({
    scope: scopeRequestSchema,
    version: scopeVersionTokenSchema,
    changes: scopedValueChangesSchema,
  })
  .strict()
  .refine((body) => countChangedCells(body.changes) <= SCOPED_SAVE_CELLS_MAX, {
    message: `At most ${SCOPED_SAVE_CELLS_MAX} changed cells.`,
    path: ['changes'],
  });
export type SaveScopedValuesRequest = z.infer<typeof saveScopedValuesRequestSchema>;

export const saveScopedValuesResponseSchema = z.object({
  data: scopedValuesDataSchema,
  warnings: z.array(scopeWarningSchema),
});
export type SaveScopedValuesResponse = z.infer<typeof saveScopedValuesResponseSchema>;

// --- §4 Copy to channels ----------------------------------------------------------------------

export const copyScopedValueRequestSchema = z
  .object({
    field: fieldPathSchema,
    from: z.object({ channelId: uuidSchema, languageCode: z.string().min(1).max(16) }).strict(),
    toChannelIds: z.array(uuidSchema).min(1).max(SCOPED_COPY_TARGETS_MAX),
    version: scopeVersionTokenSchema,
    dryRun: z.boolean().optional(),
  })
  .strict();
export type CopyScopedValueRequest = z.infer<typeof copyScopedValueRequestSchema>;

export const copyScopedValueResponseSchema = z.object({
  data: z.object({
    /** Targets that hold an own value the copy overwrites. */
    overwrites: z.array(
      z.object({
        channelId: uuidSchema,
        /**
         * The target's own value: the stored value (a text — copy is limited to {G,C,CL} text
         * fields, R21) or the empty-override marker. Typed as the union so a client narrows on
         * `typeof currentValue === 'string'`.
         */
        currentValue: z.union([z.string(), z.object({ empty: z.literal(true) }).strict()]),
      }),
    ),
    /** Cells written; 0 on a dry run. */
    applied: z.number().int().nonnegative(),
    version: z.string(),
  }),
});
export type CopyScopedValueResponse = z.infer<typeof copyScopedValueResponseSchema>;

// --- §5 Editor preference ---------------------------------------------------------------------
//
// `PUT` / `GET …/products/:id/editor-preference` keep the body of feature 022
// (`productEditorPreferenceRequestSchema` in `product-scope-overrides.ts`): `lastChannelId` `null`
// = Global, a channel without a language = Channel, both = Channel × language; a language without
// a channel is refused `422 VALIDATION_FAILED` by the route (data-model §10).

// --- Error details ----------------------------------------------------------------------------

/** `422 FIELD_NOT_AT_SCOPE` details. */
export const fieldNotAtScopeDetailsSchema = z.object({
  fields: z.array(z.object({ field: z.string(), levels: z.array(scopeLevelShortSchema) })),
});

/** `422 SCOPED_VALUE_INVALID` details. */
export const scopedValueInvalidDetailsSchema = z.object({
  fields: z.array(
    z.object({
      field: z.string(),
      scope: scopeRefSchema,
      reason: z.enum([
        'required_empty',
        'not_emptyable',
        'inherit_at_global',
        'source_inherits',
        'subject_not_found',
        'not_supported',
        'invalid',
      ]),
    }),
  ),
});
export type ScopedValueInvalidDetails = z.infer<typeof scopedValueInvalidDetailsSchema>;

/** `422 GLOBAL_ONLY_FIELD` details. */
export const globalOnlyFieldDetailsSchema = z.object({ fields: z.array(z.string()) });

/**
 * The `details` each scoped-values refusal carries (`contracts/error-codes.md`): the one table a
 * client reads a refusal's shape from.
 */
export const scopedValuesErrorDetailsSchemas = {
  [ERROR_CODES.FIELD_NOT_AT_SCOPE]: fieldNotAtScopeDetailsSchema,
  [ERROR_CODES.SCOPED_VALUE_INVALID]: scopedValueInvalidDetailsSchema,
  [ERROR_CODES.GLOBAL_ONLY_FIELD]: globalOnlyFieldDetailsSchema,
} as const;
