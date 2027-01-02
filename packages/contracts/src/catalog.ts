import { z } from 'zod';
import {
  canonicalUuidSchema,
  isoDateTimeSchema,
  moneySchema,
  multilingualStringSchema,
  productVisibilitySchema,
  uuidSchema,
  type ProductVisibility,
} from './common.js';
import type { FulfilmentStrategy } from './inventory.js';
import {
  customFieldAdminAccessSchema,
  customFieldValuesSchema,
  type CustomFieldAdminAccess,
} from './custom-fields.js';
import type { BulkImportReport } from './import-export.js';
import { ExtensionsQuerySchema } from './schema-extensions.js';
import type { AttributeScope } from './product-value-resolver.js';
import type { AdminProductVisibilityScope } from './product-visibility.js';
import { ORDER_MINIMUM_MAX } from './order-minimums.js';
import { lineQuantitySchema, REQUEST_LINE_ITEMS_MAX } from './line-bounds.js';
import { productPagePathsSchema } from './product-url-keys.js';
import {
  categoryChannelUrlKeysSchema,
  categoryConfirmRedirectShadowsSchema,
  type CategoryUrlKeyWrite,
  type CategoryUrlKeyWriteOutcome,
} from './category-url-keys.js';
import { canonicalId, lenient, lenientChoice, lenientChoices, lenientInteger, lenientSwitch, lenientText, lenientTrimmed } from './lenient-query.js';
import type { FieldPath, ScopeLevel } from './product-scope-model.js';
import type { SeoColumnFamily } from './seo.js';
import type { ProductScopeStatus, ProductScopedWriteCell, ProductScopedWriteInput, ProductScopedWriteResult } from './product-scopes.js';
import type { AggregateCommandOptions, CustomFieldMerge } from './aggregate-ports.js';
import type { EntityExtensionReadOptions, WithEntityExtensions } from './entity-extensions.js';
import { scopeVersionTokenSchema } from './scoped-write-encoding.js';
import { EntityExtensionsInputSchema } from './schema-extensions.js';
import { utf8ByteLength } from './utf8-length.js';

/**
 * Catalog module contracts — Source of truth per Principle V.
 * See specs/001-b2b-platform-foundation/contracts/catalog.contract.md.
 */

// --- Primitives --------------------------------------------------------------

/**
 * Product types. Foundation 001 used `simple | variant | grouped |
 * virtual`; feature 002 (data-model.md §1.1) renames `variant` →
 * `configurable` and adds `bundle`. The application enum is the only
 * source of truth — the DB column is `varchar(16)` with no CHECK
 * constraint (research.md R-1).
 */
export const productTypeSchema = z.enum([
  'simple',
  'configurable',
  'grouped',
  'bundle',
  'virtual',
]);
export type ProductType = z.infer<typeof productTypeSchema>;

/**
 * Feature 163, spec Session 2026-10-25 (FR-010, FR-112) — `active` | `inactive` at
 * every scope; `inactive` is plain off. `draft` is gone and the legacy `archived`
 * write alias is refused: archiving is the separate Archive / Restore action
 * (`archivedAt`), never a status.
 */
export const productStatusSchema = z.enum(['active', 'inactive']);
export type ProductStatus = z.infer<typeof productStatusSchema>;

/**
 * The most products one admin selection may carry: the cap of the admin product
 * browser (a session refuses to select a 201st row) and the `.max()` of every
 * request that submits such a selection in one call. One home for the number, so the
 * screen and the endpoint cannot disagree about it.
 */
export const ADMIN_PRODUCT_SELECTION_MAX = 200;

export const stockModeSchema = z.enum(['categorical', 'numeric']);
export type StockMode = z.infer<typeof stockModeSchema>;

export const stockIndicatorSchema = z.enum(['available', 'to_order', 'out_of_stock']);
export type StockIndicator = z.infer<typeof stockIndicatorSchema>;

/**
 * DB-level attribute value types. Foundation 001 introduced the original
 * 5-element enum (`string | number | boolean | enum | date`). Feature 002
 * adds `multiselect` and `price` per data-model.md §1.2.
 *
 * The API-facing presentation form (`apiAttributeTypeSchema` below)
 * surfaces additional affordances (`input`, `select`, `slider`) that
 * map to this DB enum + the sibling `displayAsSlider` flag — see
 * research.md R-4 / R-7.
 */
export const attributeValueTypeSchema = z.enum([
  'string',
  'number',
  'boolean',
  'enum',
  'date',
  'multiselect',
  'price',
  'select',
  // Feature 172 (research R-4) — a Page Builder document per language.
  'page_builder',
]);
export type AttributeValueType = z.infer<typeof attributeValueTypeSchema>;

/**
 * API-facing attribute type form for feature 002 contracts. Maps onto
 * `attributeValueTypeSchema` + `displayAsSlider` in the service layer.
 */
export const apiAttributeTypeSchema = z.enum([
  'input',
  'number',
  'select',
  'multiselect',
  'price',
  'slider',
  // Feature 172 (research R-4) — the same name in all three vocabularies.
  'page_builder',
]);
export type ApiAttributeType = z.infer<typeof apiAttributeTypeSchema>;

/**
 * The API-form type of a stored attribute, derived from the pair the catalogue
 * persists (`valueType`, `displayAsSlider`). This is the single definition:
 * the catalogue reports every attribute's `type` through it, and a connector
 * that binds a source attribute to an existing one compares against it — two
 * derivations of one rule drift, and a drift creates attributes the catalogue
 * then reports as another kind.
 *
 * A slider flag only means something on a numeric type (`number`, `price`);
 * elsewhere it is ignored. `string`, `boolean` and `date` have no richer API
 * form and surface as `input`; `enum` and `select` share one affordance.
 */
export function apiAttributeTypeOf(
  valueType: AttributeValueType,
  displayAsSlider: boolean,
): ApiAttributeType {
  if (displayAsSlider && (valueType === 'number' || valueType === 'price')) return 'slider';
  switch (valueType) {
    case 'number':
      return 'number';
    case 'price':
      return 'price';
    case 'enum':
    case 'select':
      return 'select';
    case 'multiselect':
      return 'multiselect';
    case 'string':
    case 'boolean':
    case 'date':
      return 'input';
    case 'page_builder':
      return 'page_builder';
  }
}

export const assetKindSchema = z.enum(['image', 'video', 'pdf', 'certificate', 'other']);
export type AssetKind = z.infer<typeof assetKindSchema>;

// --- Feature 012 — Attribute options (rich per-option metadata) -------------

const attributeOptionValueRegex = /^[a-z0-9_-]{1,200}$/;

export const attributeOptionSchema = z.object({
  id: uuidSchema,
  attributeId: uuidSchema,
  value: z.string().regex(attributeOptionValueRegex),
  label: z.record(z.string().min(2), z.string().min(1).max(200)),
  labelDefault: z.string().min(1).max(200),
  isDefault: z.boolean(),
  sortOrder: z.number().int().min(0),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type AttributeOption = z.infer<typeof attributeOptionSchema>;

/** `GET /api/v1/admin/catalog/attributes/:attributeId/options` — the attribute's options, in order (issue #599). */
export const attributeOptionListResponseSchema = z.object({
  data: z.object({ items: z.array(attributeOptionSchema) }),
});
export type AttributeOptionListResponse = z.infer<typeof attributeOptionListResponseSchema>;

export const createAttributeOptionRequestSchema = z.object({
  value: z.string().regex(attributeOptionValueRegex),
  label: z.record(z.string().min(2), z.string().min(1).max(200)).optional(),
  labelDefault: z.string().min(1).max(200),
  isDefault: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
});
export type CreateAttributeOptionRequest = z.infer<typeof createAttributeOptionRequestSchema>;

export const replaceAttributeOptionsRequestSchema = z.object({
  options: z.array(createAttributeOptionRequestSchema),
});
export type ReplaceAttributeOptionsRequest = z.infer<typeof replaceAttributeOptionsRequestSchema>;

export const patchAttributeOptionRequestSchema = z
  .object({
    label: z.record(z.string().min(2), z.string().min(1).max(200)).optional(),
    labelDefault: z.string().min(1).max(200).optional(),
    isDefault: z.boolean().optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .strict();
export type PatchAttributeOptionRequest = z.infer<typeof patchAttributeOptionRequestSchema>;

/** A JSON body that is no object names no field. */
const bodyFields = (body: unknown): unknown => (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {});

/** A yes or no, also as 1 and 0 and as the text of any of them; another value stays as it is. */
const yesOrNo = (value: unknown): unknown => {
  if (value === 1 || value === '1' || value === 'true') return true;
  return value === 0 || value === '0' || value === 'false' ? false : value;
};

/*
 * What the two routes that write one option read. They took the body as it came until they had a schema,
 * so they go on taking what the two schemas above refuse; issue #3987 decides when they become those.
 */
const optionLabelsAsSent = z.any().meta({
  type: 'object',
  additionalProperties: { type: 'string' },
  description: 'The label by language, such as `pl-PL`.',
});
const optionDefaultLabel = z
  .string()
  .refine((label) => [...label].length <= 200, 'At most 200 characters.')
  .meta({ maxLength: 200 });
/** A sort order is stored as an integer: a fraction is rounded, and a whole number may come as text. */
const optionSortOrder = z
  .preprocess((value) => {
    if (typeof value === 'number') return Math.sign(value) * Math.round(Math.abs(value));
    return typeof value === 'string' && value.trim() !== '' && Number.isInteger(Number(value)) ? Number(value) : value;
  }, z.number().int().min(-2_147_483_648).max(2_147_483_647));

/** Body of `POST /api/v1/admin/catalog/attributes/:attributeId/options`. */
export const lenientCreateAttributeOptionRequestSchema = z.object({
  value: z.string().describe('1 to 200 lower-case letters, digits, `_` and `-`. It cannot be changed later.'),
  label: optionLabelsAsSent.optional(),
  labelDefault: optionDefaultLabel,
  isDefault: lenient((value) => (value === undefined ? undefined : Boolean(yesOrNo(value))), z.boolean()),
  sortOrder: z.preprocess((value) => value ?? undefined, optionSortOrder.optional()).optional(),
});

/** Body of `PATCH /api/v1/admin/catalog/attributes/:attributeId/options/:optionId`. */
export const lenientPatchAttributeOptionRequestSchema = z.preprocess(
  (body) => (body === null || body === undefined ? body : bodyFields(body)),
  z.object({
    label: optionLabelsAsSent.refine((label) => label !== null, 'The labels are an object.').optional(),
    labelDefault: optionDefaultLabel.optional(),
    isDefault: lenient(yesOrNo, z.boolean()),
    sortOrder: optionSortOrder.optional(),
  }),
);

/** The query of `GET /api/v1/admin/catalog/attributes/by-flag`. */
export const attributesByFlagQuerySchema = z.object({
  flag: z.enum([
    'isSearchable',
    'isFilterable',
    'isComparable',
    'isVariantAxis',
    'isPromoRule',
    'isPriceRule',
    'isVisibleOnProductPage',
    'isRequired',
    'isMassEditable',
  ]),
});
export type AttributesByFlagQuery = z.infer<typeof attributesByFlagQuerySchema>;

/** The query of `GET …/attributes/:idOrKey/scope-change-preview`; what is left out stays as the attribute has it. */
export const attributeScopeChangeQuerySchema = z.object({
  scopable: z.enum(['true', 'false'], { error: '"scopable" must be "true" or "false".' }).optional(),
  valueType: z.enum(attributeValueTypeSchema.options, { error: '"valueType" is not an attribute value type.' }).optional(),
});
export type AttributeScopeChangeQuery = z.infer<typeof attributeScopeChangeQuerySchema>;

/** Body of `POST /api/v1/admin/catalog/products/:id/attribute-set-preview`: without a set, the product leaves its own. */
export const attributeSetPreviewRequestSchema = z.preprocess(
  bodyFields,
  z.object({
    targetSetId: lenient(
      (value) => canonicalId(Array.isArray(value) && value.length === 1 ? value[0] : value || null),
      z.guid().nullable(),
    ),
  }),
);
export type AttributeSetPreviewRequest = z.infer<typeof attributeSetPreviewRequestSchema>;

// --- Assets (linked from catalog) -------------------------------------------

export const productAssetSchema = z.object({
  id: uuidSchema,
  kind: assetKindSchema,
  url: z.string().url(),
  altText: z.string().nullable(),
});
export type ProductAsset = z.infer<typeof productAssetSchema>;

// --- Feature 062 — external (api-key) catalog read decorations ---------------

/**
 * Availability indication mirrored from the inventory display bands the
 * storefront shows (`available` = stock not managed for the product).
 */
export const productAvailabilityBandSchema = z.enum([
  'high',
  'medium',
  'low',
  'out_of_stock',
  'available',
]);
export type ProductAvailabilityBand = z.infer<typeof productAvailabilityBandSchema>;

export const productAvailabilitySchema = z.object({
  band: productAvailabilityBandSchema,
  /** Whether pieces are there. */
  inStock: z.boolean(),
  /** Issue #3884 — nothing is left, and the product can be ordered all the same. Only with `inStock: false`. */
  backorder: z.literal(true).optional(),
});
export type ProductAvailability = z.infer<typeof productAvailabilitySchema>;

/**
 * One rung of the bound Organization's resolved quantity-bracket price
 * ladder (external product detail only).
 */
export const productPriceTierSchema = z.object({
  minQuantity: z.number().int().min(1),
  amount: z.number().finite(),
  currency: z.string().length(3),
  isSale: z.boolean(),
});
export type ProductPriceTier = z.infer<typeof productPriceTierSchema>;

// --- Product summary (list response) ----------------------------------------

/**
 * D-287 P0 — the price a storefront surface renders, from the **same**
 * resolution that produced `ProductSummary.price`: the regular (base) price,
 * the sale price when a sale list priced the product, and the display mode.
 *
 * The product page used to fetch this separately from
 * `GET /api/v1/storefront/products/:id/resolved-price` after the catalogue had
 * already priced the product for `price`, so every product page resolved its
 * product twice, and the home page's cards fanned out one such request per card
 * (`specs/pricing/read-paths-and-performance.md` §2.1). Carrying it here makes
 * a catalogue read the one resolution those surfaces need.
 *
 * `basePrice` is the base partition's figure, else the Product's own price
 * when that is what `price` came from; `salePrice` is set only when a sale list
 * priced the product (it is then also `price`). Both are `null` when nothing
 * prices the product; `displayMode` is still the viewer's, so a page can tell
 * "sold on request only" (`none`) from "no price".
 *
 * Issue #491 — under `displayMode: 'none'` the server sends **no amount**:
 * `basePrice` and `salePrice` are `null`, `listPrice` is absent, and so are
 * `ProductSummary.price`, `compareAtPrice` and `priceVariesByVariant` beside it,
 * whatever the price books would charge. The storefront renders "price on
 * request" from `displayMode`; there is no figure to hide. The display-mode values are
 * `displayModeSchema`'s (`price-lists.ts`, which imports this file and checks
 * the two agree at compile time).
 */
export const productResolvedPriceSchema = z.object({
  basePrice: z.object({ amount: z.string(), currency: z.string().length(3) }).nullable(),
  salePrice: z.object({ amount: z.string(), currency: z.string().length(3) }).nullable(),
  displayMode: z.enum(['gross_only', 'net_only', 'both', 'none']),
  /**
   * Feature 161 (G14) — the catalogue price to show beside a lower buyer price
   * ("list price / your price"). Present only while `pricing.show_list_price`
   * is on and the channel's everyone price is above the price charged; the
   * decision is the pricing engine's (`ListingPriceDetail.listPrice`, G9).
   */
  listPrice: z.object({ amount: z.string(), currency: z.string().length(3) }).optional(),
});
export type ProductResolvedPrice = z.infer<typeof productResolvedPriceSchema>;

export const productSummarySchema = z.object({
  id: uuidSchema,
  sku: z.string().min(1).max(255),
  type: productTypeSchema,
  name: z.string(),
  slug: z.string(),
  /**
   * Feature 163 (R-16) — the description as plain text in the request
   * language, at most 160 characters, cut at a word boundary; `null` without
   * a description. Optional so every producer written before it still compiles.
   */
  summary: z.string().max(160).nullable().optional(),
  categorySlugs: z.array(z.string()),
  primaryAssetUrl: z.string().url().nullable(),
  price: moneySchema.nullable(),
  /**
   * Feature 160 (FR-025) — the buyer's own price, struck through, when `price`
   * is a charged sale. Absent otherwise.
   */
  compareAtPrice: moneySchema.nullable().optional(),
  /**
   * Feature 160 (FR-024) — the product's variants resolve to different prices
   * for this viewer, and `price` is the lowest ("from").
   */
  priceVariesByVariant: z.boolean().optional(),
  stockIndicator: stockIndicatorSchema.nullable(),
  stockLevel: z.number().int().nullable(),
  /**
   * Feature 062 — external namespace only (`/api/v1/external/catalog/*`):
   * set to `true` for bound api-key callers when the Organization-effective
   * price resolved to `null`. Never present on the public surface.
   */
  priceUnavailable: z.boolean().optional(),
  /**
   * Feature 062 — external namespace only: channel-public availability
   * indication (band + in-stock flag), present for bound and unbound keys.
   */
  availability: productAvailabilitySchema.optional(),
  /**
   * Feature 155 — the product's pieces minimum; `null` = none. Emitted only for
   * `simple` / `configurable` products (else `null`). Optional so every producer
   * written before it still compiles.
   */
  minOrderQuantity: z.number().int().positive().nullable().optional(),
  /**
   * D-287 P0 — base + sale + display mode from the resolution behind `price`
   * ({@link productResolvedPriceSchema}). `null` where the channel withholds
   * prices; absent from producers that do not resolve one (optional so every
   * producer written before it still compiles).
   */
  resolvedPrice: productResolvedPriceSchema.nullable().optional(),
  /**
   * Issue #852 — the VAT rate this buyer is charged for this product, as a
   * fraction (`0.08` = 8 %), resolved by the rule the cart and the order use
   * (`createProductTaxRateResolver`): the product's tax class against the
   * Organization's VAT status and registered country; `0` for a VAT-exempt or
   * reverse-charge Organization; a buyer with no Organization is a VAT payer in
   * PL. A storefront derives a single product's gross price from it.
   *
   * `null` where the resolution failed; absent from producers that do not
   * resolve one (an older backend, the external namespace). Either way a
   * consumer derives **no** gross and shows the net, labelled net — never a
   * gross at an assumed rate. A variant shares its product's tax class, and so
   * its rate.
   */
  vatRate: z.number().finite().nonnegative().nullable().optional(),
});
export type ProductSummary = z.infer<typeof productSummarySchema>;

// --- Product variant --------------------------------------------------------

export const productVariantSchema = z.object({
  id: uuidSchema,
  sku: z.string().min(1).max(255),
  variantAttributeValues: z.record(z.string(), z.unknown()),
  stockLevel: z.number().int().nullable(),
  /**
   * Issue #3579 — whether the shop offers it for choosing. `false`: it has no value for one of the
   * product's variant attributes, or the same values as another. It can still be ordered by its SKU.
   */
  offered: z.boolean(),
  /** Issue #377 — its value on each axis of `variantAxes` it has one on, as the `value` of an option there. */
  values: z.record(z.string(), z.string()).optional(),
  /**
   * Issue #377 — what this viewer pays for one piece, net: the price of the basket. `null` when
   * nothing prices it or the viewer is shown no prices. On the product page's own read only.
   */
  price: z.object({ amount: z.string(), currency: z.string().length(3) }).nullable().optional(),
  /** Issue #377 — the items of `gallery` that show this variant; none: the whole gallery does. */
  galleryItemIds: z.array(uuidSchema).optional(),
});
export type ProductVariant = z.infer<typeof productVariantSchema>;

/**
 * Issue #377 — one attribute a buyer chooses a variant by, in the order of the product's attribute
 * set. `options` holds the values the offered variants have. `label` is in the request's language;
 * it is `null` for a value that is no option of a list (a number, a date, yes or no, a text), which
 * the reader formats by `valueType`.
 */
export const productVariantAxisSchema = z.object({
  key: z.string(),
  label: z.string(),
  valueType: z.string(),
  options: z.array(z.object({ value: z.string(), label: z.string().nullable() })),
});
export type ProductVariantAxis = z.infer<typeof productVariantAxisSchema>;

// --- Product detail (PDP response) ------------------------------------------

export const seoMetaSchema = z.object({
  metaTitle: z.string(),
  metaDescription: z.string(),
  openGraph: z.object({
    title: z.string(),
    description: z.string(),
    imageUrl: z.string().url().nullable(),
  }),
});
export type SeoMeta = z.infer<typeof seoMetaSchema>;

/**
 * Forward declaration so productDetailSchema can reference link summaries.
 * The exported `productLinkSummarySchema` below is the canonical name —
 * this `*Inline` alias exists only to avoid a circular import.
 */
/** One language's Page Builder document. Opaque beyond being a JSON object. */
const pageBuilderTreeSchema = z
  .record(z.string(), z.unknown())
  .describe('The Page Builder document of one language, as the Page Builder writes it.');

/** The attribute values a write sends: by attribute key, judged against the attributes on write. */
const attributeValuesInputSchema = z
  .record(z.string(), z.unknown())
  .describe('Attribute values by attribute key, each of the type its attribute states.');

/**
 * Feature 172 — one content attribute as the product page renders it: the
 * attribute's key, the language its document was resolved to (FR-033), and
 * that one document. No label: the storefront prints no heading of its own
 * (OR-4, FR-037).
 */
export const productPageContentAttributeSchema = z.object({
  key: z.string(),
  language: z.string(),
  content: pageBuilderTreeSchema,
});
export type ProductPageContentAttribute = z.infer<typeof productPageContentAttributeSchema>;

/**
 * Feature 172 (research R-11) — the query of `GET /api/v1/catalog/products/:idOrSlug`.
 * `include=content` asks for `contentAttributes`; without it the response is
 * what it was before content attributes existed. Not strict: the route's
 * other query parameters are not this schema's to judge.
 */
export const productDetailQuerySchema = z.object({
  include: z.enum(['content']).optional(),
  /**
   * Issue #3088 — `accept`: a slug no product has now also finds the product that had it as its
   * Global key last. For a slug stored in a document; an address is resolved with `resolve`.
   */
  formerSlug: z.enum(['accept']).optional(),
});
export type ProductDetailQuery = z.infer<typeof productDetailQuerySchema>;

/** The query of `GET /api/v1/admin/catalog/products/:id`. */
export const adminProductDetailQuerySchema = ExtensionsQuerySchema.extend({
  channelId: lenientText().describe('The sales channel whose values the answer resolves, in `resolved`.'),
  languageCode: lenientText().describe('The language whose values the answer resolves, in `resolved`.'),
  includeOverridesMap: lenientSwitch('true').describe('Adds every value the product overrides, in `overrides`.'),
});
export type AdminProductDetailQuery = z.infer<typeof adminProductDetailQuerySchema>;

const productLinkSummarySchemaInline = z.object({
  id: uuidSchema,
  kind: z.enum(['related', 'up_sell', 'cross_sell']),
  position: z.number().int().nonnegative(),
  product: z.object({
    id: uuidSchema,
    sku: z.string(),
    slug: z.string(),
    name: z.string(),
    primaryAssetUrl: z.string().nullable(),
    price: moneySchema.nullable(),
    /** Issue #3164 — as {@link ProductSummary}'s `vatRate`; absent or `null`: show the net, labelled net. */
    vatRate: z.number().finite().nonnegative().nullable().optional(),
  }),
});

/**
 * Issue #3558 — what a set (a grouped product or a bundle) says about a member that is sold in
 * variants: the buyer chooses one of `variants` on the page of the set.
 */
const setMemberVariantFields = {
  /** Present on a `configurable` member only: the variants to choose from; empty: it has no variant and cannot be ordered. */
  variants: z
    .array(
      z.object({
        id: uuidSchema,
        sku: z.string(),
        variantAttributeValues: z.record(z.string(), z.unknown()),
        /** Issue #377 — as `values` of a product's variant. */
        values: z.record(z.string(), z.string()).optional(),
      }),
    )
    .optional(),
  /** Issue #377 — what names the values of `variants`, as `variantAxes` of a product. */
  variantAxes: z.array(productVariantAxisSchema).optional(),
  /** `price` is the lowest: the variants resolve to different prices. */
  priceVariesByVariant: z.boolean().optional(),
} as const;

export const productDetailSchema = productSummarySchema.extend({
  description: z.string(),
  attributeValues: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  assets: z.array(productAssetSchema),
  variants: z.array(productVariantSchema),
  /** Issue #377 — what a variant is chosen by; empty for a product not sold in variants. */
  variantAxes: z.array(productVariantAxisSchema).optional(),
  categories: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      /** The Global key — an identifier (`filter[category]`, search, stored links). */
      slug: z.string(),
      /**
       * Feature 214 — the effective URL key at the request's sales channel and language. The
       * category's link is `categoryLogicalPath(urlKey)`, which the storefront localises.
       */
      urlKey: z.string(),
    }),
  ),
  seo: seoMetaSchema,
  /**
   * Feature 163 (FR-074) — the page's canonical and its alternate-language paths,
   * built by catalog with `productPath()` (`contracts/url-keys-and-redirects.md` §6).
   */
  paths: productPagePathsSchema,
  structuredDataJsonLd: z.record(z.string(), z.unknown()),
  /**
   * Feature 002 — the AttributeSet wired to this Product. Optional so
   * foundation-era clients (and any storefront cache that hasn't been
   * refreshed yet) keep parsing the response. Once admin UI + storefront
   * consume this field everywhere, it can be tightened to required.
   */
  attributeSet: z
    .object({
      id: uuidSchema,
      code: z.string(),
      name: multilingualStringSchema,
    })
    .optional(),
  /**
   * Feature 002 US3 — gallery items with their assigned labels. Each
   * item carries the Asset's resolved url + kind so storefront PDP
   * doesn't need a follow-up fetch. Optional for the same backwards-
   * compat reason as attributeSet.
   */
  gallery: z
    .array(
      z.object({
        id: uuidSchema,
        position: z.number().int().nonnegative(),
        labels: z.array(z.enum(['base_image', 'small_image', 'thumbnail'])),
        asset: z.object({
          id: uuidSchema,
          kind: z.string(),
          url: z.string(),
        }),
        /**
         * Feature 163 (FR-077), feature 174 (`data-model.md` §6, T035) — the image's alt text
         * at the request's (channel, language): its override there, else its Global alt text,
         * else the asset's. `''` = an empty override — a decorative image, rendered `alt=""`;
         * `null` = none at all. Optional so other builders of the DTO keep compiling;
         * `catalog` always emits it.
         */
        altText: z.string().nullable().optional(),
      }),
    )
    .optional(),
  /**
   * Feature 002 US5 — composite product payloads. Discriminated by
   * `type`: only one of these is populated at a time. Optional so
   * foundation-era simple/configurable products keep parsing.
   *   - `groupedItems`: when type='grouped', children with quantities
   *   - `bundleSlots`:  when type='bundle', slots with their options
   *   - `virtual`:      when type='virtual', download asset/url
   */
  groupedItems: z
    .array(
      z.object({
        id: uuidSchema,
        position: z.number().int().nonnegative(),
        quantity: z.number().int().positive(),
        product: z.object({
          id: uuidSchema,
          sku: z.string(),
          slug: z.string(),
          name: z.string(),
          primaryAssetUrl: z.string().nullable(),
          price: moneySchema.nullable(),
          /** Issue #3164 — as {@link ProductSummary}'s `vatRate`; absent or `null`: show the net, labelled net. */
          vatRate: z.number().finite().nonnegative().nullable().optional(),
          ...setMemberVariantFields,
        }),
      }),
    )
    .optional(),
  bundleSlots: z
    .array(
      z.object({
        id: uuidSchema,
        name: multilingualStringSchema,
        minQuantity: z.number().int().nonnegative(),
        maxQuantity: z.number().int().positive(),
        position: z.number().int().nonnegative(),
        options: z.array(
          z.object({
            id: uuidSchema,
            defaultQuantity: z.number().int().positive(),
            position: z.number().int().nonnegative(),
            product: z.object({
              id: uuidSchema,
              sku: z.string(),
              slug: z.string(),
              name: z.string(),
              primaryAssetUrl: z.string().nullable(),
              price: moneySchema.nullable(),
              /** Issue #3164 — as {@link ProductSummary}'s `vatRate`; absent or `null`: show the net, labelled net. */
              vatRate: z.number().finite().nonnegative().nullable().optional(),
              ...setMemberVariantFields,
            }),
          }),
        ),
      }),
    )
    .optional(),
  virtual: z
    .object({
      downloadAssetId: uuidSchema.nullable(),
      downloadUrl: z.string().nullable(),
    })
    .optional(),
  /**
   * Feature 002 US4 — pre-grouped Product Links surfaced on the PDP.
   * Optional for the same backwards-compat reason as the other US3/US4
   * fields. Inactive targets and channel-restricted ones are pre-filtered
   * by `ProductLinkService.listForStorefront`.
   */
  links: z
    .object({
      related: z.array(productLinkSummarySchemaInline),
      upSell: z.array(productLinkSummarySchemaInline),
      crossSell: z.array(productLinkSummarySchemaInline),
    })
    .optional(),
  /**
   * Feature 002 US3 — product attachments with their type + Asset.
   * Optional like the rest.
   */
  attachments: z
    .array(
      z.object({
        id: uuidSchema,
        position: z.number().int().nonnegative(),
        name: z.string(),
        description: z.string().nullable(),
        type: z.object({
          id: uuidSchema,
          code: z.string(),
          name: multilingualStringSchema,
        }),
        asset: z.object({
          id: uuidSchema,
          kind: z.string(),
          url: z.string(),
          filename: z.string(),
          sizeBytes: z.number(),
          mimeType: z.string(),
        }),
      }),
    )
    .optional(),
  /**
   * Feature 012 / FR-030 — every attribute that meets BOTH conditions:
   *   1. attribute.isVisibleOnProductPage === true
   *   2. product.attributeValues[attribute.key] is non-null + non-empty
   * For select / enum / multiselect types, `valueRendered` is the
   * resolved per-locale option label (with fallback to labelDefault).
   * For other types it's a formatted string ('123.45', 'Yes', etc.).
   * Optional for backwards-compat with foundation-era cached responses.
   */
  visibleAttributes: z
    .array(
      z.object({
        key: z.string(),
        label: z.string(),
        valueType: attributeValueTypeSchema,
        valueRendered: z.string(),
      }),
    )
    .optional(),
  /**
   * Feature 172 (FR-030, FR-036) — the product's Page Builder content
   * attributes, each already resolved to one language, in attribute-set
   * position order. Present **only** when the request asked for it with
   * `?include=content`; `[]` when asked and nothing renders. No label is
   * carried (FR-037).
   */
  contentAttributes: z.array(productPageContentAttributeSchema).optional(),
  /**
   * Feature 043 — named packaging units (e.g. "Paleta" = 480 pieces) the
   * buyer can order by. Present only for eligible product types
   * (simple / configurable); omitted or empty otherwise.
   */
  packagingUnits: z
    .array(
      z.object({
        id: uuidSchema,
        name: z.string(),
        baseQuantity: z.number().int().positive(),
        position: z.number().int().nonnegative(),
        isDefault: z.boolean(),
        /** Feature 155 — minimum units of this unit per order of the product; `null` = none. */
        minOrderUnits: z.number().int().positive().nullable().optional(),
      }),
    )
    .optional(),
  /**
   * Feature 062 — external namespace only: the bound Organization's resolved
   * quantity-bracket price ladder. Never present on the public surface nor
   * for unbound api-key callers.
   */
  priceTiers: z.array(productPriceTierSchema).optional(),
});
export type ProductDetail = z.infer<typeof productDetailSchema>;

// --- Feature 062 — external bulk pricing (`POST /api/v1/external/catalog/prices`) ---

export const catalogBulkPriceRequestSchema = z.object({
  lines: z
    .array(
      z.object({
        sku: z.string().min(1),
        quantity: lineQuantitySchema,
      }),
    )
    .min(1)
    .max(REQUEST_LINE_ITEMS_MAX),
});
export type CatalogBulkPriceRequest = z.infer<typeof catalogBulkPriceRequestSchema>;

export const catalogBulkPriceMissReasonSchema = z.enum([
  'sku_not_in_assortment',
  'price_unavailable',
]);
export type CatalogBulkPriceMissReason = z.infer<typeof catalogBulkPriceMissReasonSchema>;

/**
 * Per-line result, order-preserving. Misses are data, not errors — the
 * partner needs a total answer for a basket. `amount` is the exact decimal
 * string the pricing resolver charges the bound org on the bound channel at
 * that quantity (SC-001 parity with cart pricing).
 */
export const catalogBulkPriceLineSchema = z.union([
  z.object({
    sku: z.string(),
    quantity: z.number().int(),
    price: z.object({
      amount: z.string(),
      currency: z.string().length(3),
      isSale: z.boolean(),
      bracketStartQuantity: z.number().int(),
      priceListId: uuidSchema,
    }),
  }),
  z.object({
    sku: z.string(),
    quantity: z.number().int(),
    price: z.null(),
    reason: catalogBulkPriceMissReasonSchema,
  }),
]);
export type CatalogBulkPriceLine = z.infer<typeof catalogBulkPriceLineSchema>;

export const catalogBulkPriceResponseSchema = z.object({
  data: z.array(catalogBulkPriceLineSchema),
});
export type CatalogBulkPriceResponse = z.infer<typeof catalogBulkPriceResponseSchema>;

// --- Category tree ----------------------------------------------------------

// Self-referential recursive type: CategoryNode has children: CategoryNode[]
export interface CategoryNode {
  id: string;
  name: string;
  /**
   * The Global key (`categories.slug`) — an identifier: `filter[category]`, search's
   * `categorySlugs` and stored page-builder links name a category by it (feature 214, FR-012).
   */
  slug: string;
  /**
   * Feature 214 — the effective URL key at the request's sales channel and language: the one field
   * a category link is built from, with `categoryLogicalPath(urlKey)` (`/c/<key>`, no language
   * prefix — the storefront localises it).
   */
  urlKey: string;
  /**
   * Issues #3087, #3088 — the Global keys this category had before, and the slugs the 0.117.0
   * upgrade replaced where the storefront served them; left out when there are none, and without a
   * key another live category has now. Page Builder documents may name the category by one, so a
   * stored slug is matched with `categoryHasSlug`. Never a link: use `urlKey`.
   */
  formerSlugs?: string[] | undefined;
  sortOrder: number;
  productCount: number;
  children: CategoryNode[];
}

export const categoryNodeSchema: z.ZodType<CategoryNode> = z.lazy(() =>
  z.object({
    id: uuidSchema,
    name: z.string(),
    slug: z.string(),
    urlKey: z.string(),
    formerSlugs: z.array(z.string()).optional(),
    sortOrder: z.number().int(),
    productCount: z.number().int().nonnegative(),
    children: z.array(categoryNodeSchema),
  }),
);

// --- Filter definitions (for storefront filter panel) -----------------------

export const filterOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  count: z.number().int().nonnegative(),
});
export type FilterOption = z.infer<typeof filterOptionSchema>;

export const filterRangeSchema = z.object({
  min: z.number(),
  max: z.number(),
});
export type FilterRange = z.infer<typeof filterRangeSchema>;

export const filterDefinitionSchema = z.object({
  attributeKey: z.string(),
  label: z.string(),
  valueType: attributeValueTypeSchema,
  options: z.array(filterOptionSchema).optional(),
  range: filterRangeSchema.optional(),
  /**
   * Feature 012 / FR-027 — ascending sort order on the storefront
   * filter sidebar. Ties are broken alphabetically by `label`. The
   * service pre-sorts the response so consumers don't need to.
   */
  filterPosition: z.number().int().min(0).default(0),
});
export type FilterDefinition = z.infer<typeof filterDefinitionSchema>;

// --- Admin write-surface requests -------------------------------------------

/** Feature 174 (R21) — the longest product name at any scope. */
export const PRODUCT_NAME_MAX = 255;
/** Feature 174 (R21) — the longest product description at any scope. */
export const PRODUCT_DESCRIPTION_MAX = 20_000;

// Base shape (no cross-field refine) so updateProductRequestSchema can
// `.partial()` it. The cross-field rule for virtual download fields is
// applied as a separate refine on the create variant below.
const baseProductRequestObject = z.object({
  sku: z.string().min(1).max(255),
  type: productTypeSchema,
  /**
   * Feature 174 (FR-014) — the Global name, one string. Channel and Channel × language
   * values are written through `PUT …/products/:id/scoped-values`.
   */
  name: z.string().min(1).max(PRODUCT_NAME_MAX),
  /** Feature 174 (FR-014) — the Global description; `null` = none. */
  description: z.string().max(PRODUCT_DESCRIPTION_MAX).nullable(),
  categoryIds: z.array(uuidSchema),
  attributeValues: attributeValuesInputSchema,
  stockMode: stockModeSchema.optional(),
  visibility: productVisibilitySchema,
  // Feature 022 — accepted by the single-product PATCH and the bulk
  // update endpoint. Feature 163 — a status write never touches
  // `archivedAt` (FR-010); `draft` / `archived` are refused (FR-112).
  status: productStatusSchema.optional(),
  allowedOrganizationIds: z.array(uuidSchema).optional(),
  /**
   * Feature 002 — Attribute Set the Product is wired to. Optional in the
   * request: when omitted, the system Default Set is used.
   */
  attributeSetId: uuidSchema.optional(),
  /**
   * Feature 002 — virtual product download fields (data-model.md §1.1).
   * Exactly one MUST be set when type='virtual'; both MUST be null on
   * any other type. Refine below enforces the cross-field rule on the
   * create-side. An update that sends either one is held to it on the row it
   * leaves (issue #3600): `422 VALIDATION_FAILED`, `details.field`.
   */
  downloadAssetId: uuidSchema.nullable().optional(),
  downloadUrl: z.string().url().max(2048).nullable().optional(),
  /**
   * Feature 010 — per-product stock-management flags.
   * `manageStock=false` ⇒ storefront treats the product as always available.
   * `backorderEnabled=true` ⇒ zero-stock checkout is accepted with the
   * resulting allocation flagged `is_backorder = true`.
   * `lowStockThreshold` is the cumulative on-hand at-or-below which an
   * email alert fires. `fulfilmentStrategy` overrides the global strategy
   * for this product; `fulfilmentStrategyWarehouseOrder` carries the walk
   * order used when the strategy is `defined_order`.
   */
  manageStock: z.boolean().optional(),
  backorderEnabled: z.boolean().optional(),
  lowStockThreshold: z.number().int().nonnegative().nullable().optional(),
  /**
   * Determines how `lowStockThreshold` is interpreted.
   *  - `'cumulative'`: one threshold against the cumulative on-hand.
   *  - `'per_warehouse'`: per-(product, warehouse) thresholds maintained
   *    via the inventory admin surface; the value of `lowStockThreshold`
   *    is then unused.
   */
  lowStockThresholdMode: z.enum(['cumulative', 'per_warehouse']).optional(),
  fulfilmentStrategy: z
    .enum(['any', 'default_first', 'lowest_stock_first', 'highest_stock_first', 'defined_order'])
    .nullable()
    .optional(),
  fulfilmentStrategyWarehouseOrder: z.array(uuidSchema).nullable().optional(),
  /**
   * Feature 155 — pieces minimum; `null` clears. Simple / configurable only (else
   * 422 MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE, `details.field`, from the service).
   */
  minOrderQuantity: z.number().int().min(1).max(ORDER_MINIMUM_MAX).nullable().optional(),
  /** Feature 155 — may `return`-kind cases include this product? Every type. */
  returnable: z.boolean().optional(),
  /**
   * `specs/193-admin-form-extensions/` FR-013, FR-127 — the slot fields' values
   * of the modules hooked on `product.create` / `product.update`, per module id,
   * handed to that Command unchanged; a slot value is the product's, at Global
   * only. A key no present hook module claims is refused
   * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. The admin
   * routes forward it; `catalogProductCommandPort` takes `options.extensions`
   * instead, and its inputs leave this member out.
   */
  extensions: EntityExtensionsInputSchema.optional(),
});

const downloadMatchesType = (v: {
  type: ProductType;
  downloadAssetId?: string | null | undefined;
  downloadUrl?: string | null | undefined;
}): boolean => {
  const hasAsset = v.downloadAssetId != null;
  const hasUrl = v.downloadUrl != null;
  if (v.type === 'virtual') return hasAsset !== hasUrl; // exactly one of
  return !hasAsset && !hasUrl; // non-virtual must have neither
};
const DOWNLOAD_MATCHES_TYPE = {
  message:
    'virtual products require exactly one of `downloadAssetId` or `downloadUrl`; non-virtual products MUST have neither.',
  path: ['downloadUrl'],
};

export const createProductRequestSchema = baseProductRequestObject.refine(downloadMatchesType, DOWNLOAD_MATCHES_TYPE);
export type CreateProductRequest = z.infer<typeof createProductRequestSchema>;

/**
 * Issues #3600, #3601 — the body of `PUT /api/v1/catalog/products/by-sku/:sku`: a create request
 * that may leave out what a known product then keeps — its `description`, and both download fields
 * of a virtual product. A new product without a description has none; a new virtual product still
 * needs exactly one download field, which the route checks with {@link createProductRequestSchema}.
 */
export const upsertProductRequestSchema = baseProductRequestObject
  .partial({ description: true })
  .refine(
    (v) => (v.downloadAssetId === undefined && v.downloadUrl === undefined) || downloadMatchesType(v),
    DOWNLOAD_MATCHES_TYPE,
  );
export type UpsertProductRequest = z.infer<typeof upsertProductRequestSchema>;

// `type` is immutable after creation: the stored type may be sent again, another
// one is refused with 409 FIELD_IMMUTABLE.
// Feature 012 / FR-016 — `sku` is now editable. Collision with another
// product's or variant's SKU is refused with 409 SKU_ALREADY_EXISTS (tokens
// `held_by_product` / `held_by_variant`, issue #624); snapshot tables on
// orders / quote-requests / invoices keep displaying the SKU value
// frozen at snapshot time.
export const updateProductRequestSchema = baseProductRequestObject
  .partial()
  .extend({
    /**
     * Feature 163 (FR-023) — the global publication window, inclusive at both
     * ends; `null` opens that side. A start not before the end is refused by the
     * service (`422 VALIDATION_FAILED`, `details.field = 'window'`).
     */
    publishFrom: isoDateTimeSchema.nullable().optional(),
    publishUntil: isoDateTimeSchema.nullable().optional(),
    /**
     * Feature 174 (R7) — optional precondition: the `products.scope_version` the caller read
     * (`GET …/scoped-values`, opaque). When sent and stale → `409 VERSION_CONFLICT`. The admin
     * `PATCH` answers the version it moved to as `version`, beside `data`.
     */
    version: scopeVersionTokenSchema.optional(),
  });
export type UpdateProductRequest = z.infer<typeof updateProductRequestSchema>;

/**
 * Issue #3600 — names a product create or update does not write because they have an endpoint of
 * their own, which is the value. A request that sends one is refused with `422 VALIDATION_FAILED`,
 * `details.field` and `details.endpoint`; `null` and an empty list ask for nothing and are accepted.
 */
export const PRODUCT_FIELDS_WRITTEN_ELSEWHERE = {
  assetIds: 'POST /api/v1/admin/catalog/products/:productId/gallery',
  initialStock: 'PUT /api/v1/admin/inventory/levels',
} as const;

// Admin batch-by-id lookup. The body carries the id set (deduped server-
// side) plus optional pagination so callers can stream large lookups
// across multiple requests. Hard cap of 500 ids per call mirrors the
// service-layer `pageSize` ceiling and keeps a single request bounded.
export const batchByIdProductsRequestSchema = z.object({
  ids: z.array(z.string().uuid()).max(500),
  page: z.number().int().min(0).optional(),
  pageSize: z.number().int().min(1).max(500).optional(),
});
export type BatchByIdProductsRequest = z.infer<typeof batchByIdProductsRequestSchema>;

// ---------------------------------------------------------------------------
// Feature 033 — Resolve product IDs by list filters (collection selection)
// ---------------------------------------------------------------------------

export const MAX_RESOLVE_SELECTION_SIZE = 10_000;

/**
 * Feature 163 (FR-113, research R30.4) — which archived products a list or a
 * selection shows, independently of the status: `exclude` hides them, `include`
 * shows them beside the rest, `only` shows nothing else.
 */
export const productArchivedModeSchema = z.enum(['exclude', 'include', 'only']);
export type ProductArchivedMode = z.infer<typeof productArchivedModeSchema>;

/**
 * Issue #1624 — the admin products list's stock filter, with the Inventory
 * list's two definitions: `out` is a product whose stock is managed and whose
 * cumulative on-hand is 0 or less; `low` is one whose stock is managed, which
 * has a low-stock threshold, and whose cumulative on-hand is above 0 and at or
 * below it. Both read only products that hold a stock row.
 */
export const productStockFilterSchema = z.enum(['low', 'out']);
export type ProductStockFilter = z.infer<typeof productStockFilterSchema>;

/**
 * Issue #1624 — the narrowing filters the admin products list
 * (`GET /api/v1/admin/catalog/products`, as query parameters) and its selection
 * (`POST …/products/resolve-ids`, in the body) share, so "select all matching"
 * resolves exactly the products the filtered list shows.
 *
 * - `categoryId` — the category and every descendant;
 * - `salesChannelId` — products bound to that channel;
 * - `stock` — {@link productStockFilterSchema}. Refused with `503
 *   MODULE_DISABLED` while `inventory` is off, never ignored; the list answers
 *   `stockFilterAvailable: false` beside its page so a client does not offer it.
 */
/** `specs/208-quote-line-editing/` R-8 — at most this many attribute keys per admin list request. */
export const ADMIN_PRODUCT_ATTRIBUTE_FILTER_KEYS_MAX = 10;
/** At most this many values for one attribute key. */
export const ADMIN_PRODUCT_ATTRIBUTE_FILTER_VALUES_MAX = 20;
/** At most this many values across every key of one request (S8). */
export const ADMIN_PRODUCT_ATTRIBUTE_FILTER_TERMS_MAX = 50;

/**
 * `specs/208-quote-line-editing/` R-8 (Q-10, Q-12) — the admin list's attribute filter, as one entry per
 * attribute key: OR within an entry's `values`, AND across entries and with every other filter.
 *
 * The key must name an attribute with `isFilterable = true` (else `400 FILTER_NOT_ALLOWED`, path
 * `filter[attr.<key>]`) and each value must fit the attribute's type (a number parses, a boolean is
 * `true`/`false`, a select or multiselect value is one of its options; else `400 VALIDATION_FAILED`).
 * An attribute with `isVariantAxis = true` is matched on the product's live variants, every such key on
 * one and the same variant; any other on the product's own values.
 *
 * On `GET /api/v1/admin/catalog/products` it is sent as repeatable `filter[attr.<key>]=<value>` query
 * parameters; in the `resolve-ids` body as this list. A list rather than a record, so a key such as
 * `__proto__` is refused by name instead of being dropped by an object parse — an ignored filter would
 * hand "select all matching" more products than the list shows.
 */
export const adminProductAttributeFiltersSchema = z
  .array(
    z
      .object({
        key: z.string().min(1).max(200),
        values: z.array(z.string().min(1).max(200)).min(1).max(ADMIN_PRODUCT_ATTRIBUTE_FILTER_VALUES_MAX),
      })
      .strict(),
  )
  .max(ADMIN_PRODUCT_ATTRIBUTE_FILTER_KEYS_MAX)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    let terms = 0;
    entries.forEach((entry, i) => {
      if (seen.has(entry.key)) ctx.addIssue({ code: 'custom', path: [i, 'key'], message: 'Each attribute key may be named once.' });
      seen.add(entry.key);
      terms += entry.values.length;
    });
    if (terms > ADMIN_PRODUCT_ATTRIBUTE_FILTER_TERMS_MAX) {
      ctx.addIssue({ code: 'custom', path: [], message: `At most ${ADMIN_PRODUCT_ATTRIBUTE_FILTER_TERMS_MAX} attribute values per request.` });
    }
  });
export type AdminProductAttributeFilters = z.infer<typeof adminProductAttributeFiltersSchema>;

/** Issue #3088 — the most stored slugs one admin products read takes. */
export const ADMIN_PRODUCT_SLUGS_MAX = 50;

export const adminProductListFiltersSchema = z.object({
  categoryId: uuidSchema.optional(),
  salesChannelId: uuidSchema.optional(),
  stock: productStockFilterSchema.optional(),
  /** Spec 208 — {@link adminProductAttributeFiltersSchema}. */
  attributeFilters: adminProductAttributeFiltersSchema.optional(),
  /**
   * Issue #3088 — `slugs=a,b` on the products list: exactly the products these stored slugs mean, by
   * the Global key they have or one they had before. Each row then carries `formerSlugs`; match a
   * slug to its row with `productHasSlug`.
   */
  slugs: z.array(z.string().min(1).max(160)).min(1).max(ADMIN_PRODUCT_SLUGS_MAX).optional(),
});
export type AdminProductListFilters = z.infer<typeof adminProductListFiltersSchema>;

/**
 * The query of `GET /api/v1/admin/catalog/products`. It keeps the fields it does not name, for the
 * `filter[attr.<key>]` ones have no name a schema could state.
 */
export const adminProductListQuerySchema = z.looseObject({
  status: lenient(
    (value) => (value === '' ? undefined : value),
    z.enum(productStatusSchema.options, { error: ({ input }) => `Unknown product status "${String(input)}".` }),
  ),
  archived: lenient(
    (value) => (value === '' ? undefined : value),
    z.enum(productArchivedModeSchema.options, { error: ({ input }) => `Unknown archived mode "${String(input)}".` }),
  ).describe('Left out, archived products are left out, unless `includeArchived` asks for them.'),
  includeArchived: lenientSwitch('1', 'true').describe('The older way to ask for `archived=include`.'),
  type: lenientChoice(productTypeSchema.options),
  q: lenientTrimmed(z.string()).describe('A search text.'),
  categorySlug: lenientTrimmed(z.string()),
  categoryId: lenientTrimmed(uuidSchema).describe(
    'The products of one category. By the values of an attribute, the field is `filter[attr.<key>]=<value>`; ' +
      'repeated, it finds the products with any of the values.',
  ),
  salesChannelId: lenientTrimmed(uuidSchema),
  stock: lenientTrimmed(productStockFilterSchema),
  slugs: lenientTrimmed(
    z
      .string()
      .transform((slugs) => slugs.split(',').map((slug) => slug.trim()))
      .pipe(z.array(z.string().min(1).max(160)).min(1).max(ADMIN_PRODUCT_SLUGS_MAX)),
  ).describe(`At most ${ADMIN_PRODUCT_SLUGS_MAX} slugs, separated by commas.`),
  page: lenientInteger({ min: 0, unreadable: 0 }),
  pageSize: lenientInteger({ min: 1, max: 500 }),
});

export const resolveProductIdsRequestSchema = z.object({
  status: productStatusSchema.optional(),
  type: productTypeSchema.optional(),
  q: z.string().trim().min(1).optional(),
  ...adminProductListFiltersSchema.shape,
  /** Legacy: `true` means `archived: 'include'`. `archived` wins when both are sent. */
  includeArchived: z.boolean().optional(),
  /** Feature 163 (R30.4) — absent: `includeArchived`, else `include`, as before. */
  archived: productArchivedModeSchema.optional(),
});
export type ResolveProductIdsRequest = z.infer<typeof resolveProductIdsRequestSchema>;

export const resolveProductIdsResponseSchema = z.object({
  data: z.object({
    productIds: z.array(uuidSchema),
    total: z.number().int().nonnegative(),
  }),
});
export type ResolveProductIdsResponse = z.infer<typeof resolveProductIdsResponseSchema>;

// ---------------------------------------------------------------------------
// Feature 022 — Products Bulk Edit
// ---------------------------------------------------------------------------

const bulkEditModeSchema = z.enum(['add', 'replace']);
// Categories also support `remove` (subtract the given categories from each
// product's current memberships); sales channels keep the two-mode enum.
const bulkEditCategoryModeSchema = z.enum(['add', 'replace', 'remove']);

const bulkUpdateFieldsObject = z.object({
  status: productStatusSchema.optional(),
  visibility: productVisibilitySchema.optional(),
  salesChannels: z
    .object({
      mode: bulkEditModeSchema,
      channelIds: z.array(uuidSchema),
    })
    .optional(),
  categories: z
    .object({
      mode: bulkEditCategoryModeSchema,
      categoryIds: z.array(uuidSchema),
    })
    .optional(),
  // Feature 022 — assign (or clear, with null) the Attribute Set on every
  // selected product.
  attributeSetId: uuidSchema.nullable().optional(),
  attributeValues: attributeValuesInputSchema.optional(),
  /** Feature 155 — set (or unset) the returnable flag on every selected product. */
  returnable: z.boolean().optional(),
  /**
   * Feature 163 (FR-050) — the status at one channel (`languageCode: null`) or one
   * channel × language; `inherit` removes the override. Never combined with `status`.
   */
  scopedStatus: z
    .object({
      channelId: uuidSchema,
      languageCode: z.string().min(1).max(16).nullable(),
      value: z.enum([...productStatusSchema.options, 'inherit']),
    })
    .optional(),
  /**
   * Feature 163 (FR-053, research R30.3) — Archive (`true`) or Restore (`false`)
   * every selected product, through the single-product Commands. Alone in its
   * request: one meaning per bulk action.
   */
  archived: z.boolean().optional(),
});

export const bulkUpdateProductsRequestSchema = z.object({
  // The non-empty constraint is part of the schema (a Zod-level
  // validation failure). The 200-item soft cap is enforced inside the
  // handler so the response carries the dedicated `BULK_TOO_LARGE`
  // code along with `details.maxBatchSize` / `details.recommendedSplitInto`.
  // An upper hard limit at 10_000 prevents pathological payloads from
  // ever reaching the cap check.
  productIds: z.array(canonicalUuidSchema).min(1).max(10_000),
  fields: bulkUpdateFieldsObject.refine(
    (f) =>
      f.status !== undefined ||
      f.visibility !== undefined ||
      f.salesChannels !== undefined ||
      f.categories !== undefined ||
      f.attributeSetId !== undefined ||
      f.returnable !== undefined ||
      f.scopedStatus !== undefined ||
      f.archived !== undefined ||
      (f.attributeValues !== undefined && Object.keys(f.attributeValues).length > 0),
    { message: 'at least one field must be present' },
  ).refine((f) => f.scopedStatus === undefined || f.status === undefined, {
    message: 'scopedStatus cannot be combined with status',
    path: ['scopedStatus'],
  }).refine(
    (f) =>
      f.archived === undefined ||
      Object.entries(f).every(([key, value]) => key === 'archived' || value === undefined),
    { message: 'archived cannot be combined with any other field', path: ['archived'] },
  ),
});
export type BulkUpdateProductsRequest = z.infer<typeof bulkUpdateProductsRequestSchema>;

export const bulkUpdateProductResultSchema = z.object({
  productId: z.string().uuid(),
  status: z.enum(['succeeded', 'skipped', 'failed']),
  reason: z
    .enum([
      'attribute_not_in_set',
      'validation_failed',
      'permission_denied',
      'concurrent_modification',
      'product_not_found',
      // Feature 163 — a scope the product cannot hold (FR-051), and the
      // completeness gate in `refuse` mode (FR-061).
      'scope_invalid',
      'completeness_gate',
      // Spec 202 (FR-059) — a bulk edit never switches on a product on a governed sales channel
      // (`PRODUCT_REACTIVATION_GOVERNED`); the product editor does.
      'governed_reactivation',
      // Issue #3268 — the product was left off a sales channel where another product has its URL
      // key; `details.urlKeyConflicts` names each. What else the edit changed is in `changedFields`.
      'url_key_taken',
    ])
    .optional(),
  details: z
    .object({
      code: z.string().optional(),
      message: z.string().optional(),
      attribute: z.string().optional(),
      urlKeyConflicts: z
        .array(
          z.object({
            channelCode: z.string(),
            key: z.string(),
            /** The languages of the key on that channel, as text. */
            language: z.string(),
            /** Absent when the caller may not see the other product. */
            productName: z.string().optional(),
            /** The key is a former address of the other product. */
            former: z.boolean().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  changedFields: z.array(z.string()).optional(),
});
export type BulkUpdateProductResult = z.infer<typeof bulkUpdateProductResultSchema>;

export const bulkUpdateProductsResponseSchema = z.object({
  data: z.object({
    bulkOperationId: z.string().uuid(),
    summary: z.object({
      succeeded: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
    }),
    results: z.array(bulkUpdateProductResultSchema),
  }),
});
export type BulkUpdateProductsResponse = z.infer<typeof bulkUpdateProductsResponseSchema>;

// ---------------------------------------------------------------------------
// Queued bulk operations
//
// Selections above the synchronous threshold are not applied inline.
// Instead the handler enqueues a `BulkOperation` and returns the ack
// below; the work is finished off-thread by the in-process sweeper, and
// progress is observable through the bulk-operations list endpoints.
// ---------------------------------------------------------------------------

export const bulkUpdateQueuedResponseSchema = z.object({
  data: z.object({
    queued: z.literal(true),
    bulkOperationId: z.string().uuid(),
    total: z.number().int().nonnegative(),
  }),
});
export type BulkUpdateQueuedResponse = z.infer<typeof bulkUpdateQueuedResponseSchema>;

export const bulkOperationStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
]);
export type BulkOperationStatus = z.infer<typeof bulkOperationStatusSchema>;

/** The query of `GET /api/v1/admin/catalog/bulk-operations`. */
export const bulkOperationListQuerySchema = z.object({
  status: lenientChoices(bulkOperationStatusSchema.options),
  limit: lenientInteger({ min: 1, max: 100, unreadable: 25 }),
  offset: lenientInteger({ min: 0, unreadable: 0 }),
});
export type BulkOperationListQuery = z.infer<typeof bulkOperationListQuerySchema>;

/**
 * One timestamped lifecycle event in a bulk operation's log trail, surfaced
 * in the bulk-operations detail view next to the per-element results.
 *
 * The trail is stored and read later by administrators in languages of their
 * own, so an entry carries `messageKey` — a key in `catalog`'s bundle and the
 * params that fill it — for its reader to translate, and `message`, the
 * finished English sentence, for a reader that cannot resolve the key. Entries
 * written before `messageKey` existed carry only `message`.
 */
export const bulkOperationLogEntrySchema = z.object({
  ts: z.string(),
  level: z.enum(['info', 'warn', 'error']),
  message: z.string(),
  messageKey: z
    .object({
      key: z.string().min(1),
      params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    })
    .optional(),
});
export type BulkOperationLogEntry = z.infer<typeof bulkOperationLogEntrySchema>;

/**
 * Known bulk-operation kinds. `type` on the record is an open string (the
 * queue is generic), but these are the kinds the platform ships:
 *   - `product_bulk_update` — the queued large product bulk-edit (feature 022).
 *   - `search_reindex`       — a full Meilisearch reindex (the `search:reindex`
 *      CLI equivalent), enqueued when an attribute's `searchable` flag changes.
 */
export const BULK_OPERATION_TYPES = {
  PRODUCT_BULK_UPDATE: 'product_bulk_update',
  SEARCH_REINDEX: 'search_reindex',
} as const;
export type BulkOperationType =
  (typeof BULK_OPERATION_TYPES)[keyof typeof BULK_OPERATION_TYPES];

export const bulkOperationSchema = z.object({
  id: z.string().uuid(),
  type: z.string(),
  status: bulkOperationStatusSchema,
  requestedByAdminUserId: z.string().uuid(),
  total: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative(),
  succeeded: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  touchedFields: z.array(z.string()),
  results: z.array(bulkUpdateProductResultSchema).nullable(),
  logs: z.array(bulkOperationLogEntrySchema).nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  // Feature 054 — undo affordance.
  reversible: z.boolean(),
  undoStatus: z.enum(['none', 'reverted', 'partially_reverted']),
  undoneAt: z.string().nullable(),
});
export type BulkOperation = z.infer<typeof bulkOperationSchema>;

/** Response of POST /admin/catalog/bulk-operations/:id/undo. */
export const bulkOperationUndoResponseSchema = z.object({
  data: z.object({
    undoStatus: z.enum(['none', 'reverted', 'partially_reverted']),
    reverted: z.number().int().nonnegative(),
    conflicts: z.array(
      z.object({ recordId: z.string(), reason: z.string() }),
    ),
  }),
});
export type BulkOperationUndoResponse = z.infer<typeof bulkOperationUndoResponseSchema>;

export const bulkOperationsListResponseSchema = z.object({
  data: z.array(bulkOperationSchema),
  pagination: z.object({
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
  }),
});
export type BulkOperationsListResponse = z.infer<typeof bulkOperationsListResponseSchema>;

export const bulkOperationResponseSchema = z.object({ data: bulkOperationSchema });
export type BulkOperationResponse = z.infer<typeof bulkOperationResponseSchema>;

/**
 * A variant's price is a row of a price book (feature 160, D-287 §5.8), not a
 * field of the variant: a `priceOverride` in the body is refused with
 * `400 PRICE_SET_IN_PRICE_BOOKS` by the route, before this schema strips it
 * (FR-043; {@link PRICE_FIELDS_REFUSED_ON_VARIANTS}).
 */
/**
 * A variant as the admin reads it (`serializeAdminVariant`) — the answer of
 * `GET /api/v1/admin/catalog/products/:productId/variants` (feature 161):
 * every variant of the product, whatever its channels, status or audience.
 */
export const adminProductVariantSchema = z.object({
  id: z.string().uuid(),
  parentProductId: z.string().uuid(),
  sku: z.string(),
  variantAttributeValues: z.record(z.string(), z.unknown()),
  stockLevel: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AdminProductVariant = z.infer<typeof adminProductVariantSchema>;
/**
 * Issue #3579 — what is wrong with a stored variant's values, computed on each read: axes without a
 * value, axes whose value they do not have, keys that are no variant axis of the product, and the
 * ids of the other complete variants with the same values. All empty: nothing is.
 */
export const adminProductVariantProblemsSchema = z.object({
  missingAxes: z.array(z.string()),
  wrongValues: z.array(z.string()),
  unknownKeys: z.array(z.string()),
  sameValuesAs: z.array(z.string().uuid()),
});
export type AdminProductVariantProblems = z.infer<typeof adminProductVariantProblemsSchema>;
export const adminProductVariantsResponseSchema = z.object({
  data: z.array(
    adminProductVariantSchema.extend({
      problems: adminProductVariantProblemsSchema,
      /** Issue #377 — the images of the product's gallery that show this variant. */
      galleryItemIds: z.array(z.string().uuid()),
    }),
  ),
});
export type AdminProductVariantsResponse = z.infer<typeof adminProductVariantsResponseSchema>;

export const createVariantRequestSchema = z.object({
  sku: z.string().min(1).max(255),
  variantAttributeValues: attributeValuesInputSchema,
  stockLevel: z.number().int().nonnegative().optional(),
});
export type CreateVariantRequest = z.infer<typeof createVariantRequestSchema>;

export const updateVariantRequestSchema = createVariantRequestSchema
  .partial()
  .omit({ sku: true });
export type UpdateVariantRequest = z.infer<typeof updateVariantRequestSchema>;

/**
 * Feature 160 (FR-043) — the old price fields a product or variant write
 * refuses with `400 PRICE_SET_IN_PRICE_BOOKS`: prices are set in price books.
 * On a product they are keys of `attributeValues` (the old *default price*) or,
 * from an old client, of the body itself; on a variant, the old price override.
 */
export const PRICE_FIELDS_REFUSED_ON_PRODUCTS = ['defaultPrice', 'price'] as const;
export const PRICE_FIELDS_REFUSED_ON_VARIANTS = ['priceOverride', 'defaultPrice', 'price'] as const;

/**
 * Slider-numeric-kind discriminant (feature 002 T013/T021/T022). The API
 * `type=slider` form needs an extra hint so the service knows whether the
 * underlying DB `valueType` is `number` or `price`.
 */
export const numericKindSchema = z.enum(['number', 'price']);
export type NumericKind = z.infer<typeof numericKindSchema>;

/**
 * The shape of an attribute key — the one rule an attribute is created with,
 * and the one a listing's `filter[attr.<key>]` is held to (issue #687): the
 * key is interpolated into the Meilisearch filter expression, so a key no
 * attribute could have is refused before either listing backend sees it.
 */
export const attributeKeyShapeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, 'must be snake_case, start with a letter');

/** Whether `key` has the shape of an attribute key ({@link attributeKeyShapeSchema}). */
export function isAttributeKey(key: string): boolean {
  return attributeKeyShapeSchema.safeParse(key).success;
}

const baseCreateAttributeObject = z.object({
  key: attributeKeyShapeSchema,
  label: multilingualStringSchema,
  /**
   * Feature 002 — preferred API form. When `type` is present it wins over
   * `valueType` (legacy form, kept for backward-compat). Service maps it
   * onto the DB enum + `displayAsSlider` flag (research R-7):
   *   input      → valueType=string
   *   number     → valueType=number
   *   select     → valueType=enum
   *   multiselect→ valueType=multiselect (requires enumValues)
   *   price      → valueType=price
   *   slider     → valueType=number|price (per numericKind) + displayAsSlider=true
   */
  type: apiAttributeTypeSchema.optional(),
  numericKind: numericKindSchema.optional(),
  /** Legacy form. At least one of `type` or `valueType` MUST be set. */
  valueType: attributeValueTypeSchema.optional(),
  enumValues: z.array(z.string()).optional(),
  isSearchable: z.boolean(),
  isFilterable: z.boolean(),
  isVariantAxis: z.boolean(),
  /**
   * Feature 002 — presentation hint. Honored only when the resolved
   * underlying type is `number`/`price`. Implicitly `true` when
   * `type=slider`. Service rejects with INVALID_DISPLAY_AS_SLIDER if
   * supplied for an incompatible underlying type.
   */
  displayAsSlider: z.boolean().optional(),
  /**
   * Feature 007 — selects whether the attribute appears as a body row on
   * the Compare module's comparison page. Independent of isSearchable /
   * isFilterable. Defaults to false on create when omitted.
   */
  isComparable: z.boolean().optional(),
  /**
   * Feature 012 — fallback label used when the active locale is missing
   * from `label`. Defaults server-side to the en-US label (or the first
   * available label, or the attribute key) when omitted on create.
   */
  labelDefault: z.string().min(1).max(200).optional(),
  /** Feature 012 — enforced at product save time when the attribute is in the assigned set. */
  isRequired: z.boolean().optional(),
  /** Feature 012 — surfaces the attribute in the Promotion Rule criterion picker. */
  isPromoRule: z.boolean().optional(),
  /**
   * Whether the attribute may be used as a price-building rule in a Price
   * List — the pricing sibling of `isPromoRule`. Defaults to false on create
   * when omitted.
   */
  isPriceRule: z.boolean().optional(),
  /** Feature 012 — ascending sort order on the storefront filter sidebar. Defaults 0. */
  filterPosition: z.number().int().min(0).max(10000).optional(),
  /** Feature 012 — gates inclusion in the storefront PDP "Parametry produktu" tab. */
  isVisibleOnProductPage: z.boolean().optional(),
  /**
   * Feature 174 (FR-012, R15) — the attribute may carry Channel overrides and, for a text
   * (`string`) attribute, Channel × language overrides. Default `false` (Global only). The
   * Global value is always one value, never a language map.
   */
  scopable: z.boolean().optional(),
  /**
   * Feature 022 (products bulk edit) — makes the attribute available in
   * the Products Bulk Edit dialog's attribute field list. Default false;
   * operators opt each attribute in explicitly.
   */
  massEditable: z.boolean().optional(),
  /** Feature 039 — values participate in Quick Order search. Default false. */
  quickSearchable: z.boolean().optional(),
  /**
   * Feature 175 (FR-036) — how the admin panel offers the attribute's backing
   * custom-field definition: `edit` (default), `read` or `hidden`. A panel
   * convenience, not access control; a required attribute stays `edit`.
   */
  adminAccess: customFieldAdminAccessSchema.optional(),
  /**
   * Feature 012 — rich option list for select / enum / multiselect types.
   * When supplied alongside the legacy `enumValues`, this wins. The
   * service layer creates corresponding `custom_field_options` rows
   * (feature 061; formerly the catalog-owned `attribute_options` table).
   */
  options: z.array(createAttributeOptionRequestSchema).optional(),
});

export const createAttributeRequestSchema = baseCreateAttributeObject
  .refine((v) => v.type !== undefined || v.valueType !== undefined, {
    message: 'either `type` (preferred) or `valueType` (legacy) is required',
    path: ['type'],
  })
  .refine(
    (v) => {
      // Select-style attributes need either the legacy `enumValues: string[]`
      // shape OR the new feature-012 `options: AttributeOption[]` shape.
      // The service maps either to `custom_field_options` rows (feature 061).
      const wantsEnum =
        v.type === 'multiselect' ||
        v.type === 'select' ||
        v.valueType === 'enum' ||
        v.valueType === 'multiselect' ||
        v.valueType === 'select';
      if (!wantsEnum) return true;
      const hasLegacy = Array.isArray(v.enumValues) && v.enumValues.length > 0;
      const hasOptions = Array.isArray(v.options) && v.options.length > 0;
      return hasLegacy || hasOptions;
    },
    {
      message:
        'either enumValues (legacy) or options (feature 012) is required for select-style attributes',
      path: ['options'],
    },
  )
  .refine(
    (v) => (v.type === 'slider' ? v.numericKind !== undefined : true),
    {
      message: 'numericKind is required when type=slider',
      path: ['numericKind'],
    },
  );
export type CreateAttributeRequest = z.infer<typeof createAttributeRequestSchema>;

export const updateAttributeRequestSchema = z
  .object({
    label: multilingualStringSchema.optional(),
    /** Feature 002 — same API form as create. */
    type: apiAttributeTypeSchema.optional(),
    numericKind: numericKindSchema.optional(),
    enumValues: z.array(z.string()).optional(),
    isSearchable: z.boolean().optional(),
    isFilterable: z.boolean().optional(),
    isVariantAxis: z.boolean().optional(),
    displayAsSlider: z.boolean().optional(),
    /** Feature 007 — toggles the Compare-page row for this attribute. */
    isComparable: z.boolean().optional(),
    /** Feature 012 — fallback label used when the active locale is missing from `label`. */
    labelDefault: z.string().min(1).max(200).optional(),
    /** Feature 012 — enforced at product save time when the attribute is in the assigned set. */
    isRequired: z.boolean().optional(),
    /** Feature 012 — surfaces the attribute in the Promotion Rule criterion picker. */
    isPromoRule: z.boolean().optional(),
    /** See `baseCreateAttributeObject.isPriceRule`. */
    isPriceRule: z.boolean().optional(),
    /** Feature 012 — ascending sort order on the storefront filter sidebar. */
    filterPosition: z.number().int().min(0).max(10000).optional(),
    /** Feature 012 — gates inclusion in the storefront PDP "Parametry produktu" tab. */
    isVisibleOnProductPage: z.boolean().optional(),
    /** Feature 174 — see `baseCreateAttributeObject.scopable`. */
    scopable: z.boolean().optional(),
    /** Feature 022 (products bulk edit) — toggles bulk-editability. */
    massEditable: z.boolean().optional(),
    /** Feature 039 — values participate in Quick Order search. */
    quickSearchable: z.boolean().optional(),
    /** Feature 175 — see `baseCreateAttributeObject.adminAccess`. */
    adminAccess: customFieldAdminAccessSchema.optional(),
  })
  .strict()
  .refine(
    (v) => (v.type === 'slider' ? v.numericKind !== undefined : true),
    {
      message: 'numericKind is required when type=slider',
      path: ['numericKind'],
    },
  );
export type UpdateAttributeRequest = z.infer<typeof updateAttributeRequestSchema>;

/**
 * Feature 061 — admin attribute payload returned by
 * `GET/POST/PATCH /api/v1/admin/catalog/attributes*`. Formalizes the shape
 * `serializeAdminAttribute` has emitted since features 002/012/022/023/039 and
 * adds the single additive field `customFieldDefinitionId` — the backing
 * product-host Custom Field definition (contracts/attribute-admin-api.md).
 * All request schemas above are byte-compatible and unchanged (FR-007, SC-003).
 */
export const adminAttributeResponseSchema = z.object({
  id: uuidSchema,
  key: z.string(),
  label: multilingualStringSchema,
  labelDefault: z.string(),
  /** API-form type (feature 002) — emitted alongside the legacy `valueType`. */
  type: apiAttributeTypeSchema,
  /** A kind only when `type === 'slider'`; `null` (or absent) otherwise. */
  numericKind: numericKindSchema.nullable().optional(),
  valueType: attributeValueTypeSchema,
  /** Legacy projection of the option values; `null` when not fetched or absent. */
  enumValues: z.array(z.string()).nullable(),
  isSearchable: z.boolean(),
  isFilterable: z.boolean(),
  isVariantAxis: z.boolean(),
  displayAsSlider: z.boolean(),
  isComparable: z.boolean(),
  isRequired: z.boolean(),
  isPromoRule: z.boolean(),
  isPriceRule: z.boolean(),
  filterPosition: z.number().int(),
  isVisibleOnProductPage: z.boolean(),
  massEditable: z.boolean(),
  quickSearchable: z.boolean(),
  /** Feature 061 (additive) — id of the backing product-host Custom Field definition. */
  customFieldDefinitionId: uuidSchema,
  /**
   * Feature 174 (R15) — the scope flag and the levels it derives with the value type
   * (`attributeScopeSet`). Optional so other builders of the DTO keep compiling; `catalog`
   * always emits both.
   */
  scopable: z.boolean().optional(),
  scopeLevels: z.array(z.enum(['G', 'C', 'CL'])).optional(),
  /**
   * Feature 175 — the backing definition's admin access. Optional so other
   * builders of the DTO keep compiling; `catalog` always emits it.
   */
  adminAccess: customFieldAdminAccessSchema.optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type AdminAttributeResponse = z.infer<typeof adminAttributeResponseSchema>;

export const createCategoryRequestSchema = z.object({
  parentCategoryId: uuidSchema.nullable().optional(),
  name: multilingualStringSchema,
  slug: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be kebab-case'),
  sortOrder: z.number().int().optional(),
  /**
   * Feature 068 — activation switch. Omitted means active: a category created
   * by an administrator is visible unless they say otherwise. Integrations
   * that discover categories (e.g. the Ergonode importer) pass `false` so a
   * first import never exposes a source hierarchy to customers.
   */
  isActive: z.boolean().optional(),
  /**
   * Feature 175 (FR-016) — the category's custom-field values, validated with
   * the administrator's rules inside the creating Command.
   */
  customFieldValues: customFieldValuesSchema.optional(),
  /**
   * Feature 214 (`contracts/admin-api.md` §3) — the category's Channel and Channel × language URL
   * keys, written through the one key writer inside the creating Command. `slug` is the Global key.
   */
  channelUrlKeys: categoryChannelUrlKeysSchema.optional(),
  /** Feature 214, ruling OQ-4a — keys whose shadowing of a URL redirects rule the operator confirmed. */
  confirmRedirectShadows: categoryConfirmRedirectShadowsSchema.optional(),
});
export type CreateCategoryRequest = z.infer<typeof createCategoryRequestSchema>;

export const updateCategoryRequestSchema = z
  .object({
    parentCategoryId: uuidSchema.nullable().optional(),
    name: multilingualStringSchema.optional(),
    slug: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be kebab-case')
      .optional(),
    sortOrder: z.number().int().optional(),
    /**
     * Feature 068 — activation switch. `false` hides the category from every
     * customer-facing read; the admin tree keeps listing it so it can be
     * re-enabled.
     */
    isActive: z.boolean().optional(),
    /** Feature 013 / US5 — Library Asset rendered as the category's main image. */
    mainImageAssetId: uuidSchema.nullable().optional(),
    /** Feature 055 — custom-field values for this category (validated on write). */
    customFieldValues: customFieldValuesSchema.optional(),
    /**
     * Feature 214 (`contracts/admin-api.md` §3) — Channel and Channel × language URL keys. Absent ⇒
     * no key row changes; listed entries are applied, the others are left as they are.
     */
    channelUrlKeys: categoryChannelUrlKeysSchema.optional(),
    /** Feature 214, ruling OQ-4a — keys whose shadowing of a URL redirects rule the operator confirmed. */
    confirmRedirectShadows: categoryConfirmRedirectShadowsSchema.optional(),
  })
  .strict();
export type UpdateCategoryRequest = z.infer<typeof updateCategoryRequestSchema>;

// --- Category page content ---------------------------------------------------

/**
 * The ceiling on one stored Page Builder content envelope — a category's
 * content, or one product × content attribute value — in UTF-8 bytes of its
 * JSON serialisation, every language together.
 *
 * One mebibyte, because that is what a CMS page is held to today: the CMS
 * declares no limit of its own and is bounded by the HTTP layer's default body
 * limit, which is this number. Stated here so the bound also holds for a
 * caller that does not arrive over HTTP.
 */
export const PAGE_BUILDER_CONTENT_MAX_BYTES = 1_048_576;

/**
 * The category content ceiling — {@link PAGE_BUILDER_CONTENT_MAX_BYTES}, kept
 * under its own name for its existing readers. Product content (feature 172)
 * is held to the same number.
 */
export const CATEGORY_CONTENT_MAX_BYTES = PAGE_BUILDER_CONTENT_MAX_BYTES;

/**
 * The content an operator authors for a category's storefront page: one Page
 * Builder document per language, keyed like the category's `name`.
 *
 * The same envelope a CMS page and a blog category description use
 * (`cmsContentEnvelopeSchema`), minus the deprecated `schema_version` key —
 * that key exists for rows the CMS wrote before it was dropped, and this
 * column has none. `null` means no content: the storefront renders nothing.
 */
export const categoryContentEnvelopeSchema = z
  .object({
    languages: z.record(z.string().min(2).max(35), pageBuilderTreeSchema),
  })
  .strict()
  .refine(
    (envelope) =>
      utf8ByteLength(JSON.stringify(envelope)) <= CATEGORY_CONTENT_MAX_BYTES,
    { message: `Category content must not exceed ${CATEGORY_CONTENT_MAX_BYTES} bytes.` },
  )
  .nullable();
export type CategoryContentEnvelope = z.infer<typeof categoryContentEnvelopeSchema>;

/** `PUT /api/v1/admin/catalog/categories/:id/content` — replaces the envelope. */
export const putCategoryContentRequestSchema = z
  .object({ content: categoryContentEnvelopeSchema })
  .strict();
export type PutCategoryContentRequest = z.infer<typeof putCategoryContentRequestSchema>;

/** What the admin reads and gets back from a write: the whole envelope. */
export const adminCategoryContentSchema = z.object({
  categoryId: uuidSchema,
  content: categoryContentEnvelopeSchema,
});
export type AdminCategoryContent = z.infer<typeof adminCategoryContentSchema>;

/**
 * `GET /api/v1/catalog/categories/:id/content` — what the storefront's
 * category page renders.
 *
 * Addressed by id and not by slug: a slug is unique among siblings only, and
 * the storefront already holds the node it resolved out of the tree.
 *
 * One document, already resolved to a language the way the category's name
 * is (the caller's language, then the channel's default, then any). `content`
 * is `null` when nothing is authored *or* when no language's document holds a
 * block, so a renderer has one emptiness test and not two.
 */
export const categoryPageContentSchema = z.object({
  categoryId: uuidSchema,
  language: z.string().nullable(),
  content: pageBuilderTreeSchema.nullable(),
});
export type CategoryPageContent = z.infer<typeof categoryPageContentSchema>;

// --- Product content attributes (feature 172) -------------------------------

/**
 * One product × content attribute value: a Page Builder document per
 * language, the category envelope under the same ceiling. `null` means no
 * value. The writer drops a language with no block and stores nothing when
 * none remains (FR-013), so a stored envelope always holds a block.
 */
export const productContentEnvelopeSchema = z
  .object({
    languages: z.record(z.string().min(2).max(35), pageBuilderTreeSchema),
  })
  .strict()
  .refine(
    (envelope) =>
      utf8ByteLength(JSON.stringify(envelope)) <= PAGE_BUILDER_CONTENT_MAX_BYTES,
    { message: `Product content must not exceed ${PAGE_BUILDER_CONTENT_MAX_BYTES} bytes.` },
  )
  .nullable();
export type ProductContentEnvelope = z.infer<typeof productContentEnvelopeSchema>;

/** `PUT /api/v1/admin/catalog/products/:id/content/:attributeKey` — replaces the value. */
export const putProductContentRequestSchema = z
  .object({ content: productContentEnvelopeSchema })
  .strict();
export type PutProductContentRequest = z.infer<typeof putProductContentRequestSchema>;

/** The single read and the write's answer: the whole stored (normalised) envelope. */
export const adminProductContentSchema = z.object({
  productId: uuidSchema,
  attributeKey: z.string(),
  content: productContentEnvelopeSchema,
});
export type AdminProductContent = z.infer<typeof adminProductContentSchema>;

/** One stored language of a content value, as the product form's card shows it — never the document. */
export const adminProductContentLanguageStatusSchema = z.object({
  language: z.string(),
  filled: z.boolean(),
  blocks: z.number().int().nonnegative(),
  excerpt: z.string().nullable(),
});
export type AdminProductContentLanguageStatus = z.infer<typeof adminProductContentLanguageStatusSchema>;

/** One content attribute of the product's saved attribute set, with its stored languages. */
export const adminProductContentAttributeSchema = z.object({
  /** `product_attributes.id`. */
  attributeId: uuidSchema,
  key: z.string(),
  label: z.record(z.string(), z.string()),
  labelDefault: z.string(),
  position: z.number().int().nonnegative(),
  /** Issue #1336 — the attribute's admin access level (feature 175 FR-036); absent = `edit`. */
  adminAccess: customFieldAdminAccessSchema.optional(),
  languages: z.array(adminProductContentLanguageStatusSchema),
});
export type AdminProductContentAttribute = z.infer<typeof adminProductContentAttributeSchema>;

/** `GET /api/v1/admin/catalog/products/:id/content` — the cards, by position then key. */
export const adminProductContentListSchema = z.object({
  productId: uuidSchema,
  attributeSetId: uuidSchema.nullable(),
  attributes: z.array(adminProductContentAttributeSchema),
});
export type AdminProductContentList = z.infer<typeof adminProductContentListSchema>;

/**
 * `GET /api/v1/admin/catalog/attributes/:idOrKey/usage` — what deleting an
 * attribute of any type would meet (feature 172, FR-007). `productValueCount`
 * is the count the delete guard refuses on, from the same query.
 */
export const adminAttributeUsageSchema = z.object({
  attributeSetCount: z.number().int().nonnegative(),
  productValueCount: z.number().int().nonnegative(),
  productContentCount: z.number().int().nonnegative(),
});
export type AdminAttributeUsage = z.infer<typeof adminAttributeUsageSchema>;

// --- Storefront list/query ---------------------------------------------------

/**
 * The orderings the storefront listing accepts.
 *
 * Feature 086 adds `price` / `-price`, following the convention the two `name`
 * members set: the bare member ascends, the `-` prefix descends. "Price" is the
 * **viewer's own** resolved unit price at quantity 1 — the figure the card
 * renders — never a stored base price, a channel price or anything a search
 * index carries.
 *
 * `-rating` (issue #2678) is best rated first, products without a rating last and newest first. It is
 * offered where a listing's `capabilities.ratingOrdering` is `true`; anywhere else the listing is
 * answered in its default order. There is no ascending member.
 */
export const productListSortSchema = z.enum([
  'relevance',
  '-createdAt',
  'name',
  '-name',
  'price',
  '-price',
  '-rating',
]);
export type ProductListSort = z.infer<typeof productListSortSchema>;

/**
 * Issue #2678 — the rated products of one channel, as a statement for a `from (…)`: one row per
 * product with at least one counted rating, columns `product_id` (uuid) and `score` (bigint, not
 * negative, higher is better). `?` in `sql` binds `params` in order.
 */
export interface ListingRatedProducts {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/**
 * Issue #2678 — where a listing's `-rating` order comes from. The contributor decides which ratings
 * count and how a product with few of them is scored. It says nothing of who may see a product: the
 * listing's own statement narrows the rows.
 */
export interface ListingRatingSource {
  /** Asked at every read: a contributor that is off offers no rating order. */
  readonly contributorModuleId: string;
  /** Whether listings of this channel may be ordered by rating. */
  offered(channelId: string): Promise<boolean>;
  /** The rated products as this channel shows them in this language; `null` where the order is not offered. */
  ratedProducts(input: { readonly channelId: string; readonly languageCode: string }): Promise<ListingRatedProducts | null>;
}

/** Container name: `catalogListingRatingSourceRegistry`. Owner: `catalog`. Contribution-only: push at boot. */
export interface CatalogListingRatingSourceRegistryPort {
  /** One source: a second one is refused with a logged error and without throwing. */
  register(source: ListingRatingSource): void;
}

/** The two orderings feature 086 added, as a narrowing a consumer can reuse. */
export function isPriceSort(sort: ProductListSort | undefined): sort is 'price' | '-price' {
  return sort === 'price' || sort === '-price';
}

/**
 * Issue #590 — the most products one `GET /api/v1/catalog/products?ids=` names.
 * A hand-picked set (a blog post's related products) is a strip, not a
 * catalogue: two dozen is twice the widest strip any surface renders, and it
 * keeps the one batched price resolution behind the read small.
 */
export const PRODUCT_LIST_MAX_IDS = 24;

/**
 * Issue #590 — `?ids=` on the public listing: a comma-separated list of product
 * ids, trimmed and de-duplicated (first occurrence wins), at least one and at
 * most {@link PRODUCT_LIST_MAX_IDS}. A value that is not a uuid is refused
 * (`400 VALIDATION_FAILED`) rather than dropped, because a caller naming
 * products by id is a program, and silently answering fewer products than it
 * asked for would hide its bug.
 *
 * The listing answers **the subset of those products this viewer may see** —
 * channel membership, status, window and audience are the listing's own
 * availability condition — each priced exactly as any listing card is: one
 * batched resolution for the viewer (`resolveListingPriceDetails`). An id that
 * is unknown, deleted, out of channel or hidden from the viewer is simply not
 * in the answer. The order is the listing's, not the list's; a caller that
 * cares about its own order re-orders by id.
 */
export const productListIdsSchema = z
  .string()
  .transform((raw) => [
    ...new Set(
      raw
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ])
  .pipe(z.array(uuidSchema).min(1).max(PRODUCT_LIST_MAX_IDS));

/**
 * `specs/221-numbered-pagination/` — the largest page number the storefront listing accepts
 * (`GET /api/v1/catalog/products?page=`).
 */
export const PRODUCT_LIST_MAX_PAGE = 25_000;

/**
 * `specs/221-numbered-pagination/` — the largest `limit` accepted beside `page`: the largest page
 * size the reference storefront offers. With {@link PRODUCT_LIST_MAX_PAGE} it bounds a page's offset
 * at 2.4 million rows. Without `page`, `limit` keeps its own rule (1 – 200).
 */
export const PRODUCT_LIST_PAGE_MAX_LIMIT = 96;

const PRODUCT_LIST_PAGE_RANGE_ISSUE = `must be an integer between 1 and ${String(PRODUCT_LIST_MAX_PAGE)}`;

/**
 * `specs/221-numbered-pagination/` — `?page=`, a position in the listing's default ordering: an
 * integer from 1 to {@link PRODUCT_LIST_MAX_PAGE}. A malformed, out-of-range or repeated value is
 * refused (`400 VALIDATION_FAILED`) rather than dropped, because a caller asking for a page is a
 * program, and silently answering page 1 would hide its bug.
 */
export const productListPageSchema = z.coerce
  .number({ error: PRODUCT_LIST_PAGE_RANGE_ISSUE })
  .int({ error: PRODUCT_LIST_PAGE_RANGE_ISSUE })
  .min(1, { error: PRODUCT_LIST_PAGE_RANGE_ISSUE })
  .max(PRODUCT_LIST_MAX_PAGE, { error: PRODUCT_LIST_PAGE_RANGE_ISSUE });

/**
 * The parameter a refusal of a `page` request names ({@link ProductListPageRefusal}): `page`, or
 * `limit` for a page size above {@link PRODUCT_LIST_PAGE_MAX_LIMIT}.
 *
 * @extensible unknown values: report the refusal against the request as a whole.
 */
export type ProductListPageRefusalPath = 'page' | 'limit';

/** One refusal of a `page` request: the parameter it names and the issue, as `VALIDATION_FAILED` details carry them. */
export interface ProductListPageRefusal {
  readonly path: ProductListPageRefusalPath;
  readonly issue: string;
}

/**
 * `specs/221-numbered-pagination/` FR-042 — what a listing request with `page` may not combine:
 * `cursor`, `q`, `ids` or `changedSince` (each named), an ordering other than absent, `relevance` or
 * `-createdAt`, or a price bound (one issue for both), and a `limit` above
 * {@link PRODUCT_LIST_PAGE_MAX_LIMIT} (on `limit`). Empty without `page`, and empty for an admissible
 * request. {@link productListQuerySchema} applies it; a hand parser of the same query applies it to
 * what it read, so the two refuse alike.
 */
export function productListPageRefusals(query: {
  readonly page?: number | undefined;
  readonly cursor?: string | undefined;
  readonly q?: string | undefined;
  readonly ids?: unknown;
  readonly changedSince?: string | undefined;
  readonly sort?: string | undefined;
  readonly minPrice?: number | undefined;
  readonly maxPrice?: number | undefined;
  readonly limit?: number | undefined;
}): ProductListPageRefusal[] {
  if (query.page === undefined) return [];
  const refusals: ProductListPageRefusal[] = [];
  for (const name of ['cursor', 'q', 'ids', 'changedSince'] as const) {
    if (query[name] !== undefined) refusals.push({ path: 'page', issue: `cannot be combined with ${name}` });
  }
  const defaultOrder = query.sort === undefined || query.sort === 'relevance' || query.sort === '-createdAt';
  if (!defaultOrder || query.minPrice !== undefined || query.maxPrice !== undefined) {
    refusals.push({ path: 'page', issue: 'is available with the default ordering only' });
  }
  if (query.limit !== undefined && query.limit > PRODUCT_LIST_PAGE_MAX_LIMIT) {
    refusals.push({ path: 'limit', issue: `must be at most ${String(PRODUCT_LIST_PAGE_MAX_LIMIT)} with page` });
  }
  return refusals;
}

/**
 * Issue #3340 — which prices `minPrice` and `maxPrice` compare: `net`, or
 * `displayed`, the ones the page shows this caller (gross where the cards show
 * gross ones only). Absent is `net`, what the two always meant. Since issue #3438
 * it is the basis of a price sort too.
 */
export const priceRangeBasisRequestSchema = z.enum(['net', 'displayed']);
export type PriceRangeBasisRequest = z.infer<typeof priceRangeBasisRequestSchema>;

export const productListQuerySchema = z
  .object({
    q: z.string().optional(),
    /** Issue #590 — restrict the listing to these products ({@link productListIdsSchema}). */
    ids: productListIdsSchema.optional(),
    limit: z.coerce.number().int().positive().max(200).default(50),
    cursor: z.string().optional(),
    sort: productListSortSchema.optional(),
    changedSince: isoDateTimeSchema.optional(),
    /**
     * `specs/221-numbered-pagination/` — the page of the listing's default ordering
     * ({@link productListPageSchema}); absent, the listing is exactly what it was. Refused beside
     * what {@link productListPageRefusals} names.
     */
    page: productListPageSchema.optional(),

    /**
     * Feature 086 — inclusive bounds on the **viewer's own** resolved unit
     * price, in the currency the response quotes. Both optional and
     * independent, and both compose with every ordering rather than only with
     * the two price ones (FR-009).
     *
     * Numbers on the wire, decimal strings by the time they reach the pricing
     * relation: the comparison happens in `numeric`, never in a float.
     */
    minPrice: z.coerce.number().nonnegative().finite().optional(),
    maxPrice: z.coerce.number().nonnegative().finite().optional(),
    priceBasis: priceRangeBasisRequestSchema.optional(),
  })
  .refine(
    (v) => v.minPrice === undefined || v.maxPrice === undefined || v.minPrice <= v.maxPrice,
    {
      // FR-008 — a minimum above a maximum is a 400, not an empty page. An
      // empty page for a contradictory range is indistinguishable from an empty
      // page for a genuine one, and a buyer who typed the bounds the wrong way
      // round should be told which two they were.
      message: 'minPrice must not exceed maxPrice',
      path: ['minPrice'],
    },
  )
  .superRefine((v, ctx) => {
    for (const refusal of productListPageRefusals(v)) {
      ctx.addIssue({ code: 'custom', message: refusal.issue, path: [refusal.path] });
    }
  });
export type ProductListQuery = z.infer<typeof productListQuerySchema>;

/**
 * What the listing surface may offer this viewer on this page — feature 086 /
 * FR-023.
 *
 * It rides on the listing response because the storefront has to decide whether
 * to *render* the price controls, and the answer depends on the viewer and the
 * channel: `pricing.unauthenticated_display_mode = none` hides prices until
 * login, on one channel or on all of them. A
 * storefront that guessed would guess wrong on exactly the deployments that
 * care, and a control that offers an ordering the API refuses is a worse defect
 * than no control.
 *
 * It is **not** on the filter-definitions endpoint, which is shared for
 * anonymous callers (FR-010): a per-viewer answer may not travel on a response
 * whose cache key omits the viewer.
 */
export const productListCapabilitiesSchema = z.object({
  /** May this page be ordered by price, and narrowed to a price range? */
  priceOrdering: z.boolean(),
  /**
   * How this page shows prices to this viewer. Absent from an older backend, and where no price list
   * answers.
   */
  priceDisplayMode: productResolvedPriceSchema.shape.displayMode.optional(),
  /**
   * Issue #3340 — which prices this request's `minPrice` and `maxPrice` compare, sent or not, so a page
   * can label its fields. Absent from an older backend, which compares net ones.
   */
  priceRangeBasis: z.enum(['net', 'gross']).optional(),
  /**
   * Issue #2678 — may this page be ordered by rating (`sort=-rating`)? Absent from an older backend,
   * which cannot.
   */
  ratingOrdering: z.boolean().optional(),
});
export type ProductListCapabilities = z.infer<typeof productListCapabilitiesSchema>;

/**
 * `specs/221-numbered-pagination/` FR-041 — on a listing answer iff the request carried `page`: the
 * page answered and its size. No total: the number of pages is the product count's
 * ({@link productCountResponseSchema}).
 */
export const productListPageInfoSchema = z.object({
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});
export type ProductListPageInfo = z.infer<typeof productListPageInfoSchema>;

/**
 * `specs/221-numbered-pagination/` FR-046 — `GET /api/v1/catalog/product-count`, which reads the
 * listing's `filter[category]` and `filter[attr.<key>]`.
 */
export const productCountResponseSchema = z.object({
  /** Products the caller may see in this listing, at most five minutes old; `null` = not computed in time. */
  totalItems: z.number().int().nonnegative().nullable(),
});
export type ProductCountResponse = z.infer<typeof productCountResponseSchema>;

// --- Notify-when-available --------------------------------------------------

export const notifyWhenAvailableRequestSchema = z.object({
  variantId: uuidSchema.optional(),
});
export type NotifyWhenAvailableRequest = z.infer<typeof notifyWhenAvailableRequestSchema>;

/**
 * The confirmation of a back-in-stock request: what the caller sent, and the sales channel of the
 * request. Nothing of the stored row, so the answer does not depend on earlier requests.
 */
export const notifyWhenAvailableResponseSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
  /** `null` when the request resolved to no sales channel. */
  salesChannelCode: z.string().nullable(),
});
export type NotifyWhenAvailableResponse = z.infer<typeof notifyWhenAvailableResponseSchema>;

// --- Feature 002 — Attribute Sets -------------------------------------------
// See specs/002-catalog-module/contracts/catalog-002.contract.md.

const attributeSetCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_]+$/, 'must be snake_case');

export const attributeSetSchema = z.object({
  id: uuidSchema,
  code: attributeSetCodeSchema,
  name: multilingualStringSchema,
  description: multilingualStringSchema.nullable(),
  isSystem: z.boolean(),
  attributeCount: z.number().int().nonnegative(),
  productCount: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type AttributeSet = z.infer<typeof attributeSetSchema>;

export const attributeSetAssignedAttributeSchema = z.object({
  id: uuidSchema,
  key: z.string(),
  label: multilingualStringSchema,
  valueType: attributeValueTypeSchema,
  position: z.number().int().nonnegative(),
  /** Feature 174 (R15) — the attribute's scope flag and the levels it derives. */
  scopable: z.boolean(),
  scopeLevels: z.array(z.enum(['G', 'C', 'CL'])),
});
export type AttributeSetAssignedAttribute = z.infer<typeof attributeSetAssignedAttributeSchema>;

export const attributeSetDetailSchema = attributeSetSchema.extend({
  attributes: z.array(attributeSetAssignedAttributeSchema),
});
export type AttributeSetDetail = z.infer<typeof attributeSetDetailSchema>;

export const createAttributeSetRequestSchema = z
  .object({
    code: attributeSetCodeSchema,
    name: multilingualStringSchema,
    description: multilingualStringSchema.optional(),
    attributeIds: z.array(uuidSchema).optional(),
  })
  .strict();
export type CreateAttributeSetRequest = z.infer<typeof createAttributeSetRequestSchema>;

export const updateAttributeSetRequestSchema = z
  .object({
    code: attributeSetCodeSchema.optional(),
    name: multilingualStringSchema.optional(),
    description: multilingualStringSchema.nullable().optional(),
  })
  .strict();
export type UpdateAttributeSetRequest = z.infer<typeof updateAttributeSetRequestSchema>;

export const assignAttributesRequestSchema = z
  .object({
    assignments: z
      .array(
        z.object({
          attributeId: uuidSchema,
          position: z.number().int().nonnegative().optional(),
        }),
      )
      .min(1),
  })
  .strict();
export type AssignAttributesRequest = z.infer<typeof assignAttributesRequestSchema>;

// --- Feature 002 — Gallery (US3) --------------------------------------------

export const galleryLabelSchema = z.enum(['base_image', 'small_image', 'thumbnail']);
export type GalleryLabel = z.infer<typeof galleryLabelSchema>;

/** Feature 163 / 174 — the longest alt text of one image at one scope. */
export const GALLERY_ALT_TEXT_MAX = 255;

export const galleryItemSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  assetId: uuidSchema,
  position: z.number().int().nonnegative(),
  labels: z.array(galleryLabelSchema),
  /**
   * Feature 174 (data-model §6) — the Global alt text (`null` = none: the asset's own alt text
   * is the derived fallback) and the Global hidden flag. Read-only here: every scope of both is
   * written through `PUT …/products/:id/scoped-values`. Optional so other builders of the DTO
   * keep compiling; `catalog` always emits both.
   */
  altText: z.string().nullable().optional(),
  hidden: z.boolean().optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type GalleryItem = z.infer<typeof galleryItemSchema>;

export const createGalleryItemRequestSchema = z
  .object({
    assetId: uuidSchema,
    position: z.number().int().nonnegative().optional(),
    labels: z.array(galleryLabelSchema).optional(),
  })
  .strict();
export type CreateGalleryItemRequest = z.infer<typeof createGalleryItemRequestSchema>;

/** The query of `POST /api/v1/admin/catalog/products/:productId/gallery`. */
export const createGalleryItemQuerySchema = z.object({
  replace: lenientSwitch('true').describe('Takes a label away from the picture that has it, where only one may.'),
});
export type CreateGalleryItemQuery = z.infer<typeof createGalleryItemQuerySchema>;

/**
 * Feature 174 (`contracts/scoped-values-api.md` §6) — a collection operation only: the item's
 * position. Its roles (`galleryRole:<label>`), alt text and hidden flag are scoped fields, written
 * at every scope, Global included, through `PUT …/products/:id/scoped-values`.
 */
export const updateGalleryItemRequestSchema = z
  .object({
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type UpdateGalleryItemRequest = z.infer<typeof updateGalleryItemRequestSchema>;

/*
 * Feature 174 (`contracts/scoped-values-api.md` §6) — 163's `GET` / `PUT …/gallery/channel-roles`
 * are retired: a gallery role at G, C or C×L is the scoped field `galleryRole:<label>`, written
 * through `PUT …/products/:id/scoped-values` (`null` = no image holds the role at the scope).
 */

export const reorderGalleryRequestSchema = z
  .object({
    orderedGalleryItemIds: z.array(uuidSchema).min(1),
  })
  .strict();
export type ReorderGalleryRequest = z.infer<typeof reorderGalleryRequestSchema>;

/** Issue #377 — the variants one image of the gallery shows; an empty list: none in particular. */
export const setGalleryItemVariantsRequestSchema = z
  .object({
    variantIds: z.array(uuidSchema).max(5_000),
  })
  .strict();
export type SetGalleryItemVariantsRequest = z.infer<typeof setGalleryItemVariantsRequestSchema>;

// --- Feature 002 — Attachments (US3) ----------------------------------------

export const attachmentTypeSchema = z.object({
  id: uuidSchema,
  code: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9_]+$/, 'must be snake_case'),
  name: multilingualStringSchema,
  position: z.number().int().nonnegative(),
  usageCount: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type AttachmentType = z.infer<typeof attachmentTypeSchema>;

export const createAttachmentTypeRequestSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_]+$/, 'must be snake_case'),
    name: multilingualStringSchema,
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type CreateAttachmentTypeRequest = z.infer<typeof createAttachmentTypeRequestSchema>;

export const updateAttachmentTypeRequestSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_]+$/, 'must be snake_case')
      .optional(),
    name: multilingualStringSchema.optional(),
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type UpdateAttachmentTypeRequest = z.infer<typeof updateAttachmentTypeRequestSchema>;

/** Feature 163 / 174 — the longest attachment description at a Channel or Channel × language scope. */
export const ATTACHMENT_DESCRIPTION_TRANSLATION_MAX = 4000;

/** Feature 163 / 174 — an attachment name at any scope, as long as the Global one. */
export const ATTACHMENT_NAME_MAX = 160;

export const productAttachmentSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  assetId: uuidSchema,
  attachmentTypeId: uuidSchema,
  name: z.string().min(1).max(160),
  description: z.string().nullable(),
  position: z.number().int().nonnegative(),
  /**
   * Feature 174 (data-model §7) — hidden at Global. Channel and Channel × language values of the
   * name, description and hidden flag are written through `PUT …/products/:id/scoped-values`.
   * Optional so other builders of the DTO keep compiling; `catalog` always emits it.
   */
  hidden: z.boolean().optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type ProductAttachment = z.infer<typeof productAttachmentSchema>;

export const createAttachmentRequestSchema = z
  .object({
    assetId: uuidSchema,
    attachmentTypeId: uuidSchema,
    name: z.string().min(1).max(160),
    description: z.string().nullable().optional(),
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type CreateAttachmentRequest = z.infer<typeof createAttachmentRequestSchema>;

/**
 * Feature 174 (`contracts/scoped-values-api.md` §6) — the attachment's type and position. Its
 * name, description and hidden flag are scoped fields, written at every scope, Global included,
 * through `PUT …/products/:id/scoped-values`.
 */
export const updateAttachmentRequestSchema = z
  .object({
    attachmentTypeId: uuidSchema.optional(),
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type UpdateAttachmentRequest = z.infer<typeof updateAttachmentRequestSchema>;

// --- Packaging Units (Feature 043) ------------------------------------------

/** The longest packaging-unit name at any scope. */
export const PACKAGING_UNIT_NAME_MAX = 160;

/**
 * A named ordering unit attached to a product (e.g. "Paleta" = 480 pieces).
 * Managed in the Inventory section of the admin product card; surfaced on the
 * storefront product page so buyers can order by the unit.
 */
export const packagingUnitSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  /** The Global name; Channel and Channel × language names go through `…/scoped-values` (feature 174). */
  name: z.string().min(1).max(160),
  baseQuantity: z.number().int().positive(),
  position: z.number().int().nonnegative(),
  isDefault: z.boolean(),
  /**
   * Feature 155 — minimum units of this unit per order of the product; `null` = none.
   * Always emitted by `catalog`; optional so other builders of the DTO keep compiling.
   */
  minOrderUnits: z.number().int().positive().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PackagingUnitDto = z.infer<typeof packagingUnitSchema>;

export const createPackagingUnitRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    /** Issue #351 — a unit's pieces are a line quantity: at most `LINE_QUANTITY_MAX`. */
    baseQuantity: lineQuantitySchema,
    isDefault: z.boolean().optional(),
    position: z.number().int().nonnegative().optional(),
    /** Feature 155 — minimum number of this unit per order of the product; `null` clears. */
    minOrderUnits: z.number().int().min(1).max(ORDER_MINIMUM_MAX).nullable().optional(),
  })
  .strict();
export type CreatePackagingUnitRequest = z.infer<typeof createPackagingUnitRequestSchema>;

/**
 * Feature 174 (`contracts/scoped-values-api.md` §6) — base quantity, default flag, position and
 * minimum. The unit's name is a scoped field, written at every scope, Global included, through
 * `PUT …/products/:id/scoped-values`.
 */
export const updatePackagingUnitRequestSchema = z
  .object({
    baseQuantity: lineQuantitySchema.optional(),
    isDefault: z.boolean().optional(),
    position: z.number().int().nonnegative().optional(),
    /** Feature 155 — minimum number of this unit per order of the product; `null` clears. */
    minOrderUnits: z.number().int().min(1).max(ORDER_MINIMUM_MAX).nullable().optional(),
  })
  .strict();
export type UpdatePackagingUnitRequest = z.infer<typeof updatePackagingUnitRequestSchema>;

export const reorderPackagingUnitsRequestSchema = z
  .object({
    orderedIds: z.array(uuidSchema).min(1),
  })
  .strict();
export type ReorderPackagingUnitsRequest = z.infer<typeof reorderPackagingUnitsRequestSchema>;

// --- Product Links (Feature 002 US4) ----------------------------------------

export const productLinkKindSchema = z.enum(['related', 'up_sell', 'cross_sell']);
export type ProductLinkKind = z.infer<typeof productLinkKindSchema>;

/**
 * `specs/208-quote-line-editing/` R-5 — every stored link kind, as the admin HTTP surface reads and
 * writes it: the three public kinds plus `accessory`, which is admin-only (it drives quote accessory
 * suggestions) and never reaches a storefront, API-key or port read (FR-035).
 *
 * Deliberately a second schema, not a fourth member of {@link productLinkKindSchema}: that set sits in
 * read positions of published ports (`CatalogProductLinkRow.kind`), where a new member is a break.
 * Use this one in admin HTTP schemas only.
 */
export const adminProductLinkKindSchema = z.enum(['related', 'up_sell', 'cross_sell', 'accessory']);

/** The query of `GET /api/v1/admin/catalog/products/:id/links`. */
export const adminProductLinkListQuerySchema = z.object({
  kind: lenient((value) => (value === '' ? undefined : value), adminProductLinkKindSchema),
});
export type AdminProductLinkListQuery = z.infer<typeof adminProductLinkListQuerySchema>;
export type AdminProductLinkKind = z.infer<typeof adminProductLinkKindSchema>;

export const productLinkSchema = z.object({
  id: uuidSchema,
  sourceProductId: uuidSchema,
  targetProductId: uuidSchema,
  kind: adminProductLinkKindSchema,
  position: z.number().int().nonnegative(),
});
export type ProductLink = z.infer<typeof productLinkSchema>;

/**
 * Bulk-create payload (T104). One transaction, all-or-nothing —
 * partial inserts on a duplicate or self-link MUST roll back the
 * entire batch (FR + research). Each entry pins its kind so admins
 * can submit a mixed batch in a single round trip.
 */
export const bulkCreateLinksRequestSchema = z.object({
  links: z
    .array(
      z.object({
        targetProductId: canonicalUuidSchema,
        kind: adminProductLinkKindSchema,
        position: z.number().int().nonnegative().optional(),
      }),
    )
    .min(1),
});
export type BulkCreateLinksRequest = z.infer<typeof bulkCreateLinksRequestSchema>;

export const reorderLinksRequestSchema = z.object({
  /** Ordered list of link ids — index becomes `position` per (source, kind). */
  linkIds: z.array(uuidSchema).min(1),
});
export type ReorderLinksRequest = z.infer<typeof reorderLinksRequestSchema>;

/**
 * Storefront-shape link entry (T107) — the listing carries enough Product
 * fields for a card render without a follow-up fetch. Inactive targets
 * are filtered out by `listForStorefront` so the storefront never sees
 * `status='archived'` rows.
 */
// --- Composite products (Feature 002 US5) -----------------------------------

export const groupedItemSchema = z.object({
  id: uuidSchema,
  parentProductId: uuidSchema,
  childProductId: uuidSchema,
  quantity: z.number().int().positive(),
  position: z.number().int().nonnegative(),
});
export type GroupedItem = z.infer<typeof groupedItemSchema>;

export const createGroupedItemRequestSchema = z
  .object({
    childProductId: canonicalUuidSchema,
    quantity: z.number().int().positive(),
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type CreateGroupedItemRequest = z.infer<typeof createGroupedItemRequestSchema>;

export const updateGroupedItemRequestSchema = z
  .object({
    quantity: z.number().int().positive().optional(),
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type UpdateGroupedItemRequest = z.infer<typeof updateGroupedItemRequestSchema>;

export const bundleSlotOptionSchema = z.object({
  id: uuidSchema,
  slotId: uuidSchema,
  optionProductId: uuidSchema,
  defaultQuantity: z.number().int().positive(),
  position: z.number().int().nonnegative(),
});
export type BundleSlotOption = z.infer<typeof bundleSlotOptionSchema>;

export const bundleSlotSchema = z.object({
  id: uuidSchema,
  parentProductId: uuidSchema,
  name: multilingualStringSchema,
  minQuantity: z.number().int().nonnegative(),
  maxQuantity: z.number().int().positive(),
  position: z.number().int().nonnegative(),
  options: z.array(bundleSlotOptionSchema),
});
export type BundleSlot = z.infer<typeof bundleSlotSchema>;

export const createBundleSlotRequestSchema = z
  .object({
    name: multilingualStringSchema,
    minQuantity: z.number().int().nonnegative().optional(),
    maxQuantity: z.number().int().positive(),
    position: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine((v) => (v.minQuantity ?? 0) <= v.maxQuantity, {
    message: 'minQuantity must be <= maxQuantity',
    path: ['minQuantity'],
  });
export type CreateBundleSlotRequest = z.infer<typeof createBundleSlotRequestSchema>;

export const updateBundleSlotRequestSchema = z
  .object({
    name: multilingualStringSchema.optional(),
    minQuantity: z.number().int().nonnegative().optional(),
    maxQuantity: z.number().int().positive().optional(),
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type UpdateBundleSlotRequest = z.infer<typeof updateBundleSlotRequestSchema>;

export const createBundleSlotOptionRequestSchema = z
  .object({
    optionProductId: canonicalUuidSchema,
    defaultQuantity: z.number().int().positive().optional(),
    position: z.number().int().nonnegative().optional(),
  })
  .strict();
export type CreateBundleSlotOptionRequest = z.infer<
  typeof createBundleSlotOptionRequestSchema
>;

/**
 * Buyer's bundle configuration — what the storefront posts to the
 * `/bundle-configuration/validate` endpoint. One selection per slot,
 * referencing the chosen option's id and the buyer-picked quantity.
 */
export const bundleConfigurationSelectionSchema = z.object({
  slotId: uuidSchema,
  optionId: uuidSchema,
  quantity: z.number().int().positive(),
});
export type BundleConfigurationSelection = z.infer<
  typeof bundleConfigurationSelectionSchema
>;

export const validateBundleConfigurationRequestSchema = z
  .object({
    selections: z.array(bundleConfigurationSelectionSchema),
  })
  .strict();
export type ValidateBundleConfigurationRequest = z.infer<
  typeof validateBundleConfigurationRequestSchema
>;

export const bundleValidationErrorSchema = z.object({
  code: z.enum(['MIN_NOT_MET', 'MAX_EXCEEDED', 'UNKNOWN_OPTION']),
  slotId: uuidSchema.optional(),
  message: z.string(),
});
export type BundleValidationError = z.infer<typeof bundleValidationErrorSchema>;

export const bundleValidationResultSchema = z.object({
  valid: z.boolean(),
  errors: z.array(bundleValidationErrorSchema),
  resolvedSelections: z.array(
    z.object({
      slotId: uuidSchema,
      optionId: uuidSchema,
      optionProductId: uuidSchema,
      quantity: z.number().int().positive(),
    }),
  ),
});
export type BundleValidationResult = z.infer<typeof bundleValidationResultSchema>;

export const productLinkSummarySchema = z.object({
  id: uuidSchema,
  kind: productLinkKindSchema,
  position: z.number().int().nonnegative(),
  product: z.object({
    id: uuidSchema,
    sku: z.string(),
    slug: z.string(),
    name: z.string(),
    primaryAssetUrl: z.string().nullable(),
    price: moneySchema.nullable(),
    /** Issue #3164 — as {@link ProductSummary}'s `vatRate`; absent or `null`: show the net, labelled net. */
    vatRate: z.number().finite().nonnegative().nullable().optional(),
  }),
});
export type ProductLinkSummary = z.infer<typeof productLinkSummarySchema>;

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process surface `catalog` publishes to the fourteen modules that read
// it (feature 075, Phase P). It is the heaviest provider in the tree — 107
// inbound import sites, 60 of them on the `Product` and `Category` entity
// classes — so this section is correspondingly the largest, and every entry in
// it is a shape somebody measurably asks for rather than a projection of the
// two classes.
//
// **One demand is deliberately unmet.** `product_feeds` compiles its own
// selection DSL into a MikroORM `where` object and hands it to
// `em.find(Product, where as never)`. A port cannot take that argument — a
// query object is the ORM, not a contract — and inverting it means either
// publishing the DSL or teaching `catalog` about feeds. That is a design
// question rather than a naming one, so it is escalated and left for the
// `product_feeds` cut to resolve, not guessed at here.
// ---------------------------------------------------------------------------

/**
 * A product as it crosses a module boundary — a plain shape, never the ORM
 * entity (FR-011). Twenty modules read this row; between them they touch
 * nearly every column, which is why the record mirrors the table rather than
 * narrowing it. What it is not is the *class*: a consumer cannot call a method
 * on it, cannot persist it, and cannot pull a relation off it.
 */
export interface CatalogProductRecord {
  id: string;
  sku: string;
  slug: string;
  type: ProductType;
  status: ProductStatus;
  /**
   * Feature 174 (FR-014, FR-031) — the Global name and description, one string each. A reader
   * with a channel resolves the effective texts at (C, L) through
   * `catalogProductAvailabilityPort.effectiveTexts`; one without a channel shows these.
   */
  name: string;
  description: string | null;
  /** Per-product override of the global stock mode; `null` ⇒ inherit. */
  stockMode: StockMode | null;
  visibility: ProductVisibility;
  /** JSONB `{ attributeKey: value }`, validated against the attribute set. */
  attributeValues: Record<string, unknown>;
  allowedOrganizationIds: string[];
  attributeSetId: string;
  downloadAssetId: string | null;
  downloadUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  deletedAt: Date | null;
  manageStock: boolean;
  backorderEnabled: boolean;
  lowStockThreshold: number | null;
  lowStockThresholdMode: 'cumulative' | 'per_warehouse';
  fulfilmentStrategy: FulfilmentStrategy | null;
  fulfilmentStrategyWarehouseOrder: string[] | null;
  /** Feature 155 — pieces minimum; `null` = none. Stored for any type, applied to simple/configurable only. */
  minOrderQuantity: number | null;
  /** Feature 155 — the product's current flag; order lines record their own copy at placement. */
  returnable: boolean;
  /**
   * Feature 163 — the global publication window, inclusive at both ends; `null` =
   * open on that side. Optional for good, so a record literal built without it keeps
   * compiling; the channel-effective window comes from `catalogProductAvailabilityPort`.
   */
  publishFrom?: Date | null;
  publishUntil?: Date | null;
}

/**
 * Who is asking for a product — the single input every enforcing read path
 * needs beyond the row itself (issue #227).
 *
 * Two fields rather than one, because `organizationId === null` conflates two
 * callers that the `logged_in_only` visibility distinguishes: an anonymous
 * crawler, and a signed-in buyer whose account carries no Organization (the
 * guest-style Customer of feature 026). The first must not see a
 * `logged_in_only` row; the second must.
 *
 * An `organizationId` is never asserted by the caller: it comes off the
 * resolved actor — the customer session's Organization, or a bound API key's.
 */
export interface ProductAudience {
  /**
   * The asking buyer's Organization, or `null` when the caller has none.
   * Matched against `allowed_organization_ids` by membership, never by
   * prefix or by comparing the array to anything.
   */
  readonly organizationId: string | null;
  /** `true` for any caller the platform has identified; `false` for the public. */
  readonly authenticated: boolean;
  /**
   * D-287 P0 — the signed-in customer account, when the caller is one. **Not a
   * visibility input**: `isProductVisibleTo` never reads it. It travels with
   * the audience because the audience is the one sanctioned answer to "who is
   * asking", and the price beside a product depends on the customer's own
   * customer group, which overrides the organisation's (feature 040 R6). Absent
   * for every other caller.
   */
  readonly customerAccountId?: string | null;
  /**
   * `specs/182-related-payers/` (research R-4) — the Organization prices are
   * resolved for, when it is not {@link organizationId}: a buyer whose cart is in
   * a payer's-terms context sees the payer's prices. Absent or `null` means
   * `organizationId`.
   *
   * **Not a visibility input**: `isProductVisibleTo` never reads it, so what the
   * buyer may see stays the buyer's. Filled only by the platform's
   * `pricedAudienceOf`, never from anything the client sends.
   */
  readonly pricingOrganizationId?: string | null;
}

/**
 * The most restrictive audience there is. Anything it may see, every other
 * audience may see too — which is what makes it the right default for a path
 * that has not yet been taught to resolve its caller, and the right constant
 * for a test that means "the public".
 */
export const ANONYMOUS_PRODUCT_AUDIENCE: ProductAudience = {
  organizationId: null,
  authenticated: false,
};

/**
 * Does this audience get to see this product?
 *
 * **This is the platform's one answer.** `Product.visibility` and
 * `Product.allowedOrganizationIds` have been persisted, defaulted and
 * operator-editable since the foundation migration, and until issue #227 a
 * single read path out of two dozen enforced them — `catalog`'s quick-search,
 * repaired for issue #174 after a buyer's type-ahead disclosed products
 * restricted to other organisations. Every other surface answered the question
 * its own way or not at all, so the repair starts by making the question have
 * one answer that a listing, a PDP, a search hit, a cart line, a comparison and
 * a feed row can all reach.
 *
 * It lives in `@endora-commerce/contracts` rather than in `catalog` because the record it
 * reads is already published here: twenty modules hold a
 * {@link CatalogProductRecord}, both columns are on it, and a predicate over a
 * published shape needs no port, no manifest edge and no `catalog` on the other
 * end of a call. A module that holds the row can enforce; a module that cannot
 * hold the row has nothing to enforce over.
 *
 * The rule, in the order it is decided:
 *
 *  1. **A non-empty `allowedOrganizationIds` decides alone**, and it restricts
 *     whatever `visibility` says — `public` included. `public` with an
 *     allow-list naming three organisations is a state an operator can save
 *     today, and reading it as "public wins" discloses exactly the rows the
 *     operator named someone else on.
 *  2. Otherwise the allow-list is empty and the answer is `visibility`'s alone:
 *     `public` to everybody; `logged_in_only` to any authenticated caller;
 *     `organization_restricted` **to nobody**. That last one is the reading
 *     that surprises: the restriction was asked for and names no organisation,
 *     so the permissive reading of it would disclose the row to the whole
 *     world.
 *
 * ## The two SQL restatements of this rule, and how they differ
 *
 * A predicate over a record cannot be pushed into a query, and two read paths
 * must filter in SQL rather than after it. So `catalog` states this rule twice
 * more, in SQL, and the two statements are **not** copies of each other — they
 * answer for different audiences and are meant to differ (issue #262):
 *
 *  - **`catalog-quick-search.service.ts`** answers for a **signed-in buyer**.
 *    `CatalogQuickSearchParams.organizationId` is required and there is no
 *    anonymous spelling, so the audience is
 *    `{ organizationId, authenticated: true }` by construction. It is the
 *    restatement where `@>` containment over the JSONB array does real work:
 *    the buyer's id has to be an *element* of the allow-list rather than a
 *    substring of the serialised bag. It is SQL because the statement carries
 *    a `limit`, and a post-filter would hand a buyer a short page — or an
 *    empty one — while visible rows waited behind the restricted ones.
 *  - **`catalog-product-filter.service.ts`'s `sellableFloor`** answers for
 *    {@link ANONYMOUS_PRODUCT_AUDIENCE}, because the port's only consumer is a
 *    product feed and a feed is read by Google. With no organisation to
 *    contain, the containment branch can never match, so that restatement
 *    collapses to two equalities — `visibility = 'public'` and an empty
 *    allow-list. It is SQL because `countSellable` is the number an operator
 *    is shown before saving and `listSellable` is what the next run emits, and
 *    the two must be one query's answer.
 *
 * Neither is licensed to drift toward the other: the containment clause would
 * be dead weight in the feed floor, and the two equalities would hide from a
 * buyer every row his own organisation is named on. What keeps both honest is
 * that each has a parity test which **derives** its expectation from this
 * function over `productVisibilitySchema.options`, so a fourth visibility value
 * forces every side to be decided rather than letting one keep an accidental
 * default — this predicate falls through to `return true`, both SQL sites fail
 * closed:
 *
 *  - `backend/test/integration/catalog/quick-search-audience-parity.test.ts`
 *    — visibility × (empty, own org, another org, several including own,
 *    a near-miss string) × three viewers;
 *  - `backend/test/integration/catalog/product-filter-port.test.ts`
 *    — visibility × (empty, non-empty) for the anonymous audience, on
 *    `listSellable` and `countSellable` alike.
 *
 * `backend/test/unit/catalog/product-visibility-predicate.test.ts` is the truth
 * table all three are read against.
 *
 * Unifying the three into one shared SQL fragment was considered and refused:
 * the builder would have to live here, and a fragment knows table and column
 * names — the persistence shape. This package knows API shapes and depends on
 * `zod` alone (FR-034). Keeping that line is worth more than removing the
 * duplication, so the duplication is kept and pinned instead.
 *
 * What this predicate is **not** is the channel answer. Channel scoping is
 * Principle XII's, travels through `sales_channel_products` and the sanctioned
 * bridge accessors, and is a second filter every buyer-facing path owes on top
 * of this one.
 *
 * That second filter has two spellings and neither is here, by an owner ruling
 * of 2026-08-21 (issue #259): the channel is a property of the **request**, not
 * of the viewer's relationship to the product, so folding it in would merge two
 * questions and make this predicate asynchronous. The **view** side spells it
 * as `CatalogQueryService.filterByChannel`; the **acquisition** side — cart
 * add, comparison add, a quote line, a saved list, a pasted quick-order SKU —
 * spells it as `productIdsInRequestChannel` in
 * `backend/src/kernel/sales-channels/request-channel-assortment.ts`. Every one
 * of those refuses out-of-assortment with the *same* answer it gives a
 * restricted row and an absent one, so the pair cannot be used to enumerate an
 * operator's private assortment.
 *
 * **Two re-acquisition paths are exempt, by the same ruling**: `orders`'
 * reorder and `quote_requests`' `convertToOrder`. Neither names a product the
 * caller supplied — each rebuilds a cart from lines the buyer already holds a
 * commitment on, a placed order or a quote the seller approved at agreed
 * prices — and refusing would strand a buyer holding an approved quote they
 * cannot act on. Read that as decided, not as the two seams that were missed;
 * each carries the reason at its own call site, including the second-order
 * consequence that makes the obvious repair of the first one wrong. Two
 * operator surfaces are exempt on the operator's-permission ground instead:
 * `RfqAdminService.createOnBehalf` and `quick_order`'s `'unrestricted'` import
 * arm, both of which say so where they stand.
 *
 * **One admin diagnostic is exempt from the single answer, on a third
 * ground**: `POST /api/v1/admin/orders/preview` tells an operator *why* a line
 * cannot be ordered for the chosen customer, and reports the two refusals this
 * rule otherwise folds into one as two distinct message codes —
 * `PRODUCT_NOT_VISIBLE_TO_CUSTOMER` when this predicate is `false` for the
 * customer's organization, `PRODUCT_NOT_IN_SALES_CHANNEL` when the product is
 * outside the order's sales-channel assortment (see
 * `ADMIN_ORDER_PREVIEW_MESSAGE_PRECEDENCE` in `orders.ts`). That does not
 * reopen the enumeration the single answer closes, because:
 *
 *  1. the single answer protects a **buyer**-facing seam — its subject is a
 *     buyer who must not learn what an operator keeps from him, and the
 *     preview's caller is not that buyer;
 *  2. the route is admin-only, gated `orders:write`, and scope-checked by
 *     `assertCustomerInScope` before any product is read, so only an operator
 *     already entitled to act for that customer receives the distinction;
 *  3. visibility, the allow-list and channel assortment are already the
 *     operator's to read — every one of them is shown and edited on the
 *     product and sales-channel screens — so the codes disclose nothing new;
 *  4. every buyer-facing seam keeps its one `PRODUCT_NOT_FOUND`: the two codes
 *     exist only in the admin preview's `messages`, never in an error envelope
 *     or a storefront answer.
 */
export function isProductVisibleTo(
  product: Pick<CatalogProductRecord, 'visibility' | 'allowedOrganizationIds'>,
  audience: ProductAudience,
): boolean {
  const allowed = product.allowedOrganizationIds ?? [];
  if (allowed.length > 0) {
    return audience.organizationId !== null && allowed.includes(audience.organizationId);
  }
  if (product.visibility === 'organization_restricted') return false;
  if (product.visibility === 'logged_in_only') return audience.authenticated;
  return true;
}

/** A category row, as the eight modules that read one see it. */
export interface CatalogCategoryRecord {
  id: string;
  parentCategoryId: string | null;
  name: Record<string, string>;
  /**
   * The category's **Global URL key** (feature 214), unique among live categories. Its Channel and
   * Channel × language keys are read with {@link CatalogCategoryReadPort.effectiveUrlKeys}.
   */
  slug: string;
  sortOrder: number;
  metaTitleOverride: Record<string, string> | null;
  metaDescriptionOverride: Record<string, string> | null;
  customFieldValues: Record<string, unknown>;
  isActive: boolean;
  inventoryThresholdHigh: number | null;
  inventoryThresholdMedium: number | null;
  inventoryThresholdLow: number | null;
  mainImageAssetId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/**
 * One `product ↔ category` assignment, with the category's slug alongside.
 *
 * The slug rides on the row because every caller that reads assignments in
 * bulk is building a projection keyed by product — a search document, a feed
 * line — and would otherwise follow every assignment with a category lookup.
 */
export interface CatalogCategoryAssignmentRecord {
  productId: string;
  categoryId: string;
  slug: string;
}

/** A configurable product's variant row. */
export interface CatalogProductVariantRecord {
  id: string;
  parentProductId: string;
  sku: string;
  variantAttributeValues: Record<string, unknown>;
  stockLevel: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Issue #3558 — what a buyer reads for a variant: its SKU and, by language tag, its label
 * ("Colour: Red · Size: M"). `labels` has every language that was asked for; a text with no
 * translation is the attribute's default one.
 */
export interface CatalogVariantDescription {
  readonly variantId: string;
  readonly sku: string;
  readonly labels: Readonly<Record<string, string>>;
}

/** A packaging unit — "box of 12" — a cart line may be placed in. */
export interface CatalogPackagingUnitRecord {
  id: string;
  productId: string;
  name: string;
  baseQuantity: number;
  position: number;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Feature 155 — minimum units of this packaging unit per order of the product; `null` = none. */
  minOrderUnits: number | null;
}

/** A directed product↔product relation (cross-sell, up-sell, related). */
export interface CatalogProductLinkRow {
  id: string;
  sourceProductId: string;
  targetProductId: string;
  kind: ProductLinkKind;
  position: number;
}

/**
 * `specs/208-quote-line-editing/` R-5 — an admin-only accessory link
 * ({@link CatalogProductReadPort.listAccessoryLinksBySourceIds}). It carries no `kind`: every row is an
 * accessory, and the public {@link ProductLinkKind} stays closed.
 */
export interface CatalogAccessoryLinkRow {
  id: string;
  sourceProductId: string;
  targetProductId: string;
  position: number;
}

/**
 * A product as pricing resolves it ({@link CatalogProductReadPort.listPricingRefs}):
 * the id, and the attribute values an attribute row of a price book matches.
 */
export interface CatalogProductPricingRef {
  id: string;
  /**
   * The product's type, which decides its VAT rate (issue #3438). A provider that leaves it out keeps
   * the price sort on net prices.
   */
  type?: ProductType;
  attributeValues: Record<string, unknown>;
}

/** {@link CatalogProductReadPort.listValueOverridesByProductIds}' narrowing. */
export interface CatalogValueOverrideLookupOptions {
  /** One sales channel's rows only; absent, every channel's. */
  channelId?: string;
}

/** A per-channel / per-language override of one attribute value (feature 022). */
export interface CatalogProductValueOverrideRecord {
  id: string;
  productId: string;
  attributeKey: string;
  channelId: string;
  languageCode: string | null;
  /** The stored value, wrapped so `null` and "absent" stay distinguishable. */
  value: { v: unknown };
}

/**
 * Which products a lookup should consider.
 *
 * `liveOnly` excludes soft-deleted rows and `activeOnly` narrows further to
 * `status === 'active'`. Both default to `false`, which is the wider read —
 * and the correct default, because an inactive or soft-deleted product still
 * has to resolve from a historical order, invoice, RFQ or shopping list.
 */
export interface CatalogProductLookupOptions {
  liveOnly?: boolean;
  activeOnly?: boolean;
}

/**
 * Issue #3410 — how {@link CatalogProductReadPort.findBySkus} and
 * {@link CatalogProductReadPort.findVariantsBySkus} compare a requested SKU with a stored one.
 *
 * - `'exact'` (the default, and the answer when the option is absent): the SKU as written. A SKU
 *   is unique case-sensitively, so `DEMO-X` and `demo-x` may both be live and are two SKUs.
 * - `'insensitive'`: equal ignoring letter case, as Postgres `lower()` compares them. Only live
 *   rows (`deletedAt` null) are candidates, and every one is answered — not one per SKU — so a
 *   caller grouping the answer by the lower-cased SKU sees whether a requested SKU matched one row
 *   or several.
 */
export interface CatalogSkuMatchOptions {
  matchCase?: 'exact' | 'insensitive';
}

/**
 * Issue #3410 — what a `matchCase: 'insensitive'` answer of
 * {@link CatalogProductReadPort.findBySkus} / {@link CatalogProductReadPort.findVariantsBySkus}
 * adds to each row, and the only thing a caller should group it by.
 *
 * `matchedSkus` is every requested SKU, as the caller wrote it, that this row's SKU equals
 * ignoring letter case, as Postgres compares them: `lower(stored) = lower(requested)`, both
 * lowered by the database. Never re-derive it with JavaScript's `toLowerCase()`, which lowers some
 * characters differently (`İ`, U+0130, is `i` in the database and `i` + U+0307 in JavaScript), so
 * two rows could count as one or a row miss its requested SKU. Each requested SKU appears once,
 * sorted. An exact answer — no `matchCase`, or `'exact'` — never carries the field.
 */
export interface CatalogSkuMatch {
  matchedSkus?: readonly string[];
}

/**
 * Container name: `catalogProductReadPort`. Owner: `catalog`.
 *
 * Forty-six of `catalog`'s inbound sites are a read of the `Product` entity,
 * and they reduce to four questions: by id, by ids, by sku, by skus. The rest
 * of this port is the three neighbouring tables the same callers reach for in
 * the same breath — variants, packaging units and links — plus the value
 * overrides the search indexer reads.
 *
 * When `catalog` is off every method fails closed, and that is the answer a
 * cart or an order line should get: pricing a line for a product the platform
 * will not read is worse than refusing the line.
 *
 * Whether `catalog` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CatalogProductReadPort {
  /**
   * `options.include` (`specs/187-side-table-extensions/` FR-058) names the
   * side-table extensions to attach as `extensions.<moduleId>`, loaded for the
   * products this lookup answered — after `liveOnly` / `activeOnly` — and no
   * other; absent or empty, the answer is exactly what it was without it. The
   * same holds for {@link findByIds}, {@link findBySku}, {@link findBySkus} and
   * {@link listAll}. Like every method of this port it applies no channel or
   * buyer policy: a caller names only ids it has already vetted.
   */
  findById(
    id: string,
    options?: CatalogProductLookupOptions & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogProductRecord> | null>;
  findByIds(
    ids: readonly string[],
    options?: CatalogProductLookupOptions & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogProductRecord>[]>;
  /**
   * A SKU is unique among live products only (issue #693): a deleted product keeps its SKU and
   * frees it for reuse. Without `liveOnly`, the lookup therefore answers the live product when
   * there is one, else the most recently deleted one holding the SKU.
   */
  findBySku(
    sku: string,
    options?: CatalogProductLookupOptions & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogProductRecord> | null>;
  /**
   * At most one product per SKU, chosen as {@link findBySku} chooses it.
   *
   * Issue #3410 — with `matchCase: 'insensitive'` ({@link CatalogSkuMatchOptions}) it answers
   * instead every live product whose SKU equals one of `skus` ignoring letter case, an exact match
   * among them, each with its own stored SKU; `liveOnly` is implied, and `activeOnly` and `include`
   * apply as without it. Each row then carries `matchedSkus` ({@link CatalogSkuMatch}): the
   * requested SKUs it matched, as the database lowers them. Without `matchCase`, the lookup is
   * exact, as it always was, and no row carries `matchedSkus`.
   */
  findBySkus(
    skus: readonly string[],
    options?: CatalogProductLookupOptions & EntityExtensionReadOptions & CatalogSkuMatchOptions,
  ): Promise<Array<WithEntityExtensions<CatalogProductRecord> & CatalogSkuMatch>>;
  /** `count === ids.length` existence check, without loading the rows. */
  countByIds(ids: readonly string[]): Promise<number>;
  /** Every product, ordered by sku — the bulk export and the price-list backfill. */
  listAll(
    options?: CatalogProductLookupOptions & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogProductRecord>[]>;
  /**
   * Every product as pricing resolves it — its id and its own attribute values
   * — ordered by id: the products `listAll()` answers (soft-deleted and inactive
   * included), without building a record of each. The price surface's worker
   * reads it at the start of every whole build of a profile that may price any
   * product (issue #416), so it is one statement and no hydration.
   */
  listPricingRefs(): Promise<CatalogProductPricingRef[]>;
  /** {@link listPricingRefs} for the given ids: the ones that exist, as `findByIds(ids)` answers them. */
  findPricingRefsByIds(ids: readonly string[]): Promise<CatalogProductPricingRef[]>;

  /** Variants of the given parent products, ordered by sku. */
  listVariantsByProductIds(productIds: readonly string[]): Promise<CatalogProductVariantRecord[]>;
  /**
   * At most one variant per SKU: the live one, else the most recently deleted. A variant is
   * deleted with its product and its SKU may then be reused (issue #693).
   *
   * Issue #3410 — with `matchCase: 'insensitive'` ({@link CatalogSkuMatchOptions}) it answers
   * instead every live variant whose SKU equals one of `skus` ignoring letter case, each with its
   * own stored SKU and with `matchedSkus` ({@link CatalogSkuMatch}). Without `matchCase`, the
   * lookup is exact, as it always was, and no row carries `matchedSkus`.
   */
  findVariantsBySkus(
    skus: readonly string[],
    options?: CatalogSkuMatchOptions,
  ): Promise<Array<CatalogProductVariantRecord & CatalogSkuMatch>>;
  /** A variant, but only if it belongs to that parent. */
  findVariantInProduct(
    parentProductId: string,
    variantId: string,
  ): Promise<CatalogProductVariantRecord | null>;

  /**
   * Issue #3558 — the SKU and the label of the given variants, as they are now, in each of
   * `languages`. The attributes stand in the order of the product's attribute set. An id with no
   * variant contributes nothing. No policy: a caller names only variants of lines it has vetted.
   */
  describeVariants(
    variantIds: readonly string[],
    languages: readonly string[],
  ): Promise<CatalogVariantDescription[]>;

  /** A packaging unit, but only if it belongs to that product. */
  findPackagingUnitInProduct(
    productId: string,
    packagingUnitId: string,
  ): Promise<CatalogPackagingUnitRecord | null>;
  /**
   * Feature 155 — the packaging units of the given products, ordered by product id, then
   * `position`, then `name`. The batch twin of `listVariantsByProductIds`. Unknown ids contribute
   * nothing.
   *
   * **No policy, like every method of this port: it answers for any id.** Callers MUST pass only
   * product ids they have already vetted — resolved through the buyer-visibility and channel checks
   * (`isProductVisibleTo`, the request-channel filter) or taken from a document the caller owns on the
   * buyer's behalf (their basket, quote request or order). Passing an id straight from a request body
   * turns this method into a catalogue enumeration oracle.
   */
  listPackagingUnitsByProductIds(productIds: readonly string[]): Promise<CatalogPackagingUnitRecord[]>;

  /**
   * Links out of the given products, optionally narrowed to one kind. Only the public kinds
   * (`related`, `up_sell`, `cross_sell`): an admin-only `accessory` link is never returned
   * (`specs/208-quote-line-editing/` FR-035) — read those through {@link listAccessoryLinksBySourceIds}.
   */
  listLinksBySourceIds(
    sourceProductIds: readonly string[],
    kind?: ProductLinkKind,
  ): Promise<CatalogProductLinkRow[]>;

  /**
   * `specs/208-quote-line-editing/` R-5 — the admin-only `accessory` links out of the given products,
   * ordered by `position`, then id. Unknown ids contribute nothing. The target's status, archive and
   * deletion are not consulted: the caller filters the targets it reads.
   *
   * **No policy, like every method of this port: it answers for any id.** Callers MUST pass only
   * product ids they have already vetted (an administrator's visible products, or lines of a document
   * the caller owns). Accessory links are admin data: never surface them to a buyer.
   */
  listAccessoryLinksBySourceIds(sourceProductIds: readonly string[]): Promise<CatalogAccessoryLinkRow[]>;

  /**
   * Attribute-value overrides for the given products — every channel's, or
   * only `options.channelId`'s rows when it is given (issue #384: a storefront
   * read shows one sales channel's overrides and reads only those).
   */
  listValueOverridesByProductIds(
    productIds: readonly string[],
    options?: CatalogValueOverrideLookupOptions,
  ): Promise<CatalogProductValueOverrideRecord[]>;

  /**
   * The **stored** channel status (scope level `channel`, feature 163) of each product on
   * `salesChannelId`: `'active'` / `'inactive'`, or `null` when the cell inherits the global status
   * (no row, or a row whose status is `null`). Every id asked for is a key; an unknown id answers
   * `null`. Per-language statuses are not consulted, and no membership, archive or deletion filter
   * applies — the effective channel status is `stored ?? product.status`, the caller's to compose.
   *
   * `options.em` (a MikroORM `EntityManager`, typed `unknown` here because contracts take no ORM
   * dependency) runs the read on the caller's transaction, so a writer records the value its own
   * transaction sees. Added by `specs/202-product-visibility-rules/` R-11 (the admission records the
   * effective channel status); `productRuleGovernancePort.excludedOnlyByRule` (gated, Phase 9b) can
   * read the same cell through it.
   */
  listChannelStatuses(
    salesChannelId: string,
    productIds: readonly string[],
    options?: { em?: unknown },
  ): Promise<Map<string, ProductScopeStatus | null>>;

  /**
   * The ids of products whose own attribute value selects `value` — feature
   * 148 (owner decision Q1): the price matrix selects products by attribute
   * value, and a price-ordered listing has to know which products a selection
   * covers without reading this module's table. The attribute counterpart of
   * `CatalogCategoryReadPort.listProductIdsInCategory`, and **structural** like
   * it: soft-deleted and inactive products are included, the caller intersects.
   *
   * `match` is the value type's rule: `scalar` — the stored value equals
   * `value` (single choice); `array` — the stored list contains it (multiple
   * choice); `boolean` — the stored boolean is `value === 'true'`, so a
   * missing value matches neither. Channel overrides and variant values are not
   * consulted.
   */
  listProductIdsByAttributeValue(query: CatalogAttributeValueQuery): Promise<string[]>;

  /**
   * Feature 161 (G15, `specs/161-price-book-editor/research.md` R14) — one page
   * of the products a caller's **membership seam** names, ordered by the stored
   * admin name key (feature 174: one key over the Global name, for every admin language),
   * then SKU, then id, and how many there are. `search` narrows to the products
   * whose stored search key (folded shown name and SKU) or one of whose
   * variants' SKU contains it — case- and accent-folded, taken literally. How
   * `price_lists` pages a price book's product lines by label without either
   * module naming the other's table.
   *
   * The seam is embedded as `(p.id in (<sql>)) is true`: a hashed probe while
   * this module walks its own order index. It must select one uuid column.
   * **Structural**: soft-deleted and inactive products answer like any other.
   * One statement without a search (two with one: a count, then the page — by
   * the trigram hits when they are few, by the ordered walk when many).
   * `withTotal: false` skips the count of an unsearched page (`total` is then
   * `null`) for a caller that counts its membership itself.
   */
  pageProductsByAdminName(query: CatalogAdminNamePageQuery): Promise<{ ids: string[]; total: number | null }>;
}

/**
 * A subquery another module hands the catalogue to name a set of products
 * (feature 161, G15): `sql` selects one uuid column, `params` bind its `?`.
 * The precedent is `CustomFieldListFilterPort.condition`; the owner of the
 * table the subquery reads is the module that wrote it.
 */
export interface CatalogProductMembership {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** {@link CatalogProductReadPort.pageProductsByAdminName}'s query. */
export interface CatalogAdminNamePageQuery {
  readonly membership: CatalogProductMembership;
  /**
   * Spec 202 (T043, TM-3) — whose products the page may name: the caller's admin visibility
   * scope, applied inside the statement (page and total). Optional so the port stays compatible:
   * absent reads as the system scope (nothing narrowed). An admin caller always passes it —
   * `price_lists` holds that with a test.
   */
  readonly scope?: AdminProductVisibilityScope;
  readonly search?: string | null;
  readonly offset: number;
  readonly limit: number;
  /** Default `true`. Without a search, `false` skips the count. */
  readonly withTotal?: boolean;
}

/** {@link CatalogProductReadPort.listProductIdsByAttributeValue}'s question. */
export interface CatalogAttributeValueQuery {
  key: string;
  value: string;
  match: 'scalar' | 'array' | 'boolean';
}

/**
 * Container name: `catalogCategoryReadPort`. Owner: `catalog`.
 *
 * Fourteen inbound sites read the `Category` entity: the inventory threshold
 * resolver walks it, `price_lists` walks the ancestor chain to resolve a
 * category rule, `product_feeds` maps the whole tree onto an external
 * taxonomy, `seo` renders a category page's meta tags.
 *
 * `ancestorsOf` is here rather than in `price_lists` because that module walks
 * the chain with a `findOne` per level today — a loop over the parent pointer
 * whose depth is data, in a module that does not own the table.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `catalog` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CatalogCategoryReadPort {
  /**
   * `options.include` (`specs/187-side-table-extensions/` FR-058) names the
   * side-table extensions to attach as `extensions.<moduleId>`, loaded for the
   * categories this lookup answered — after `liveOnly` — and no other; absent
   * or empty, the answer is exactly what it was without it. The same holds for
   * {@link findByIds}, {@link findBySlug}, {@link listAll} and
   * {@link ancestorsOf} (one load for the whole chain).
   */
  findById(
    id: string,
    options?: { liveOnly?: boolean } & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogCategoryRecord> | null>;
  findByIds(
    ids: readonly string[],
    options?: { liveOnly?: boolean } & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogCategoryRecord>[]>;
  findBySlug(
    slug: string,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogCategoryRecord> | null>;
  /** `count === ids.length` existence check. */
  countByIds(ids: readonly string[]): Promise<number>;
  /** The whole tree, ordered by sort order then slug. */
  listAll(
    options?: { liveOnly?: boolean } & EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogCategoryRecord>[]>;
  /** Categories carrying at least one inventory threshold override. */
  listWithInventoryThresholds(): Promise<CatalogCategoryRecord[]>;
  /**
   * The category and its ancestors, nearest-first. Empty when the id does not
   * resolve. A cycle is impossible — the write path enforces it — but the walk
   * is bounded anyway, because a corrupt `parent_id` should not hang a request.
   */
  ancestorsOf(
    categoryId: string,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<CatalogCategoryRecord>[]>;
  /**
   * Which of `categoryIds` the sales channel shows (issue #2680): each one that is reachable —
   * live, active, every ancestor live and active — and, on a channel with category assignments,
   * assigned together with every ancestor. A channel with no assignments shows every reachable
   * category. `channelId` is a resolved channel; ids not shown are simply absent from the set.
   */
  servedOnChannel(categoryIds: readonly string[], channelId: string): Promise<Set<string>>;

  /**
   * Whether the sales channel has any assignment of a live category, that is whether it shows only
   * its assigned categories (`true`) or every category (`false`) under the rule of
   * {@link servedOnChannel}. An assignment of a deleted category does not count (ruling on
   * PR #2921), so a channel whose only assigned categories are deleted answers `false`. A channel id
   * that names no channel has no assignments and answers `false`.
   */
  channelRestrictsCategories(channelId: string): Promise<boolean>;

  /**
   * The category assignments of the given products (feature 075 / D-87).
   *
   * `product_categories` is a `catalog` table with no entity class, so the two
   * modules that needed it joined it in raw SQL — a boundary crossing that
   * names no import specifier and therefore compiled, gated by nothing.
   *
   * `activeOnly` drops assignments to a deactivated or soft-deleted category.
   * That is the narrowing a customer-facing projection wants and the reason the
   * option exists rather than a hidden filter: an inactive or deleted category
   * left in a search document keeps working as a storefront PLP filter.
   */
  listAssignmentsForProducts(
    productIds: readonly string[],
    options?: { activeOnly?: boolean },
  ): Promise<CatalogCategoryAssignmentRecord[]>;

  /**
   * Distinct ids of the products assigned to `categoryId` or to any category
   * below it.
   *
   * The walk is **structural**: it filters neither `isActive` nor `deletedAt`.
   * The caller is re-projecting a subtree because a category just changed, and
   * the change that matters most is a deactivation — narrowing to live rows
   * would return nothing exactly when the stale projections need rewriting.
   * A caller that wants the live set narrows the rows it gets back.
   */
  listProductIdsInSubtree(categoryId: string): Promise<string[]>;

  /**
   * {@link listProductIdsInSubtree} over a set: the distinct ids of the products assigned to any of
   * `categoryIds` or to any category below one of them, in one read (issue #2680). Structural in
   * the same way. An empty set answers `[]`. **A required method**: an implementation of
   * `CatalogCategoryReadPort`, and a test double of it, must add it.
   */
  listProductIdsInSubtrees(categoryIds: readonly string[]): Promise<string[]>;

  /**
   * Ids of the products assigned to `categoryId` itself — not to anything below
   * it (feature 075 / D-87).
   *
   * The narrow sibling of {@link listProductIdsInSubtree}, and the two are not
   * interchangeable: a caller detaching products because one category left the
   * source tree must touch that category's own assignments and no descendant's,
   * because a descendant that is still mapped keeps its products.
   *
   * **Structural**, like the subtree walk: it filters neither `isActive` nor
   * `deletedAt`. The assignment is the fact being asked about, and a caller
   * removing one wants it gone whatever state the product is in.
   */
  listProductIdsInCategory(categoryId: string): Promise<string[]>;

  /**
   * Product ids assigned to each requested category **or to any live category
   * below it**, keyed by the requested id. Every id asked for is present, with
   * an empty set when nothing matches — so a criterion naming a deleted
   * category narrows to nothing rather than silently disappearing.
   *
   * **Not a batched {@link listProductIdsInSubtree}, and the two are not
   * interchangeable.** That one is structural, for a caller re-projecting
   * because a category changed. This one is a *selection*: the descendant walk
   * skips soft-deleted categories, because a rule that says "everything under
   * Footwear" must not keep publishing the products of a branch an operator
   * deleted. It is also **cycle-tolerant** — the walk carries a visited set per
   * root — where the structural read is a recursive CTE with no guard. The
   * write path forbids a cycle in `parent_category_id`; its guard is written to
   * tolerate a *pre-existing* one, so corrupt data is reachable here, and a
   * caller that assembled this from the structural read would hang.
   *
   * No channel scoping: the caller applies its own eligibility floor, which for
   * a feed is stricter than the storefront's.
   *
   * `product_feeds`' criteria compiler is the requirement (FR-025) — it must
   * evaluate category membership including descendants without learning the
   * shape of `product_categories` or of the tree. It reached this through a
   * composition root's closure over an unpublished container name until
   * `specs/110-instance-repository/` T118c.
   */
  expandCategoryProductIds(categoryIds: readonly string[]): Promise<Map<string, Set<string>>>;

  /**
   * How many **live** products sit in each of `categoryIds` — one grouped read,
   * not a count per id (feature 075 / D-87).
   *
   * Live means not soft-deleted: a deleted product is not in the category any
   * more in any sense an operator means, which is the filter the caller this
   * replaced had written into its own join. Categories with no live product are
   * omitted rather than returned as zero, so the caller decides what an absent
   * count renders as.
   */
  countLiveProductsByCategory(
    categoryIds: readonly string[],
  ): Promise<CatalogCategoryProductCount[]>;
  /**
   * Feature 214 — the effective URL key per channel language of each live category: its
   * Channel × language key, else its Channel key, else its Global key (`slug`). Every live category
   * is answered for every language of the channel, also one the channel does not show (a key is
   * stored whether or not it is shown; {@link servedOnChannel} answers that, issue #2680).
   * **Applies no reachability**: an inactive category, or one under an inactive ancestor, still has
   * keys here; a caller that links filters `isActive` and the ancestors itself. An unknown channel
   * answers an empty map. One statement per id chunk.
   *
   * categoryId → languageCode (the channel's spelling) → effective key.
   */
  effectiveUrlKeys(categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>>;
  /**
   * Feature 218 (`specs/218-filter-landing-pages/contracts/sources-and-events.md` §6) — for each
   * **reachable** category among the ids (live, active, every ancestor the same — the tree's rule),
   * its effective logical path (`/c/<key>`) per language of the channel. Only
   * the categories the channel shows are answered, by the rule of {@link servedOnChannel} (#2680).
   * Every other id, and every id on an unknown channel, is absent. Spec 214's `categoryStorefrontPaths`, wrapped: the
   * paths are exactly the ones the category route and its address source answer.
   *
   * categoryId → languageCode (the channel's spelling) → logical path.
   */
  reachableStorefrontPaths(categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>>;
}

/** One category's live product count — see `countLiveProductsByCategory`. */
export interface CatalogCategoryProductCount {
  categoryId: string;
  productCount: number;
}

// --- the bulk import surface -------------------------------------------------
//
// D-74. `import_export` used to apply a spreadsheet by holding this module's
// entity classes and writing them inside its own transaction — no Command, no
// audit row, and a within-run parent lookup that worked only because MikroORM
// flushes before a query its pending insert would change.
//
// The transaction never had to cross the boundary; it had to be on the other
// side of it. One POST is one entity and one owner, so the owner takes the
// whole operation — validation, within-run resolution, the transaction and the
// audit row — and the caller passes rows.

/**
 * One row of a categories import.
 *
 * Absent fields are left unchanged on an existing row; `parentSlug: null` means
 * root. Without `id`, `slug` addresses the row: a slug that exists is updated,
 * one that does not is created, and a slug introduced earlier in the same call
 * resolves as a parent for a later one. Slugs are compared after the URL-key
 * normalisation (NFC, lower case), so `Buty` names the category `buty`.
 */
export interface CategoryImportRow {
  /**
   * Feature 214 (ruling OQ-3) — when set, the row is matched by id: it must name a live category
   * (an unknown id is a row error), and a `slug` different from the category's renames its Global
   * URL key.
   */
  id?: string;
  /** The category's Global URL key (feature 214). */
  slug: string;
  parentSlug?: string | null;
  sortOrder?: number;
  /** Per-locale, merged into the stored JSONB rather than replacing it. */
  name?: Record<string, string>;
  isActive?: boolean;
  /**
   * Feature 214 — the row's Channel and Channel × language keys (`channelId` non-null), applied
   * through catalog's one key writer in **integration** mode: a key another category holds, or a
   * new key beyond the call's 1 000th, is not written and is reported as a `fieldErrors` entry under
   * its `column`; the row's other fields apply.
   */
  urlKeys?: readonly CategoryImportUrlKey[];
}

/** One scoped key of a {@link CategoryImportRow}, and the file column it came from. */
export interface CategoryImportUrlKey extends CategoryUrlKeyWrite {
  channelId: string;
  /** Echoed in `BulkImportReport.fieldErrors[].column`; absent → `urlKey@<channel id>[/<language>]`. */
  column?: string;
}

/** Feature 214 — one own Channel or Channel × language key of a category, as the categories export writes it. */
export interface CategoryUrlKeyExportRow {
  categoryId: string;
  channelId: string;
  /** `null` for the Channel key. */
  languageCode: string | null;
  key: string;
}

/**
 * One row of a products import.
 *
 * `sku` addresses an existing product; the import creates none, because a
 * product needs an attribute set, a type and a slug that a flat sheet does not
 * carry.
 */
export interface ProductImportRow {
  sku: string;
  status?: ProductStatus;
  visibility?: ProductVisibility;
  /**
   * Feature 174 (`contracts/import-profiles-and-csv.md` §2; FR-043, FR-110) — every scoped cell
   * of the row, Global included, already decoded with `decodeCsvScopedCell` and mapped through
   * the run's profile, channels by id. A (field, scope) the file has no column for is untouched;
   * refusals are per cell (the row's other cells apply) and reported in
   * `BulkImportReport.fieldErrors` under the cell's `column`.
   */
  cells?: ProductImportCell[];
}

/**
 * One cell of a {@link ProductImportRow}: a scoped write and the file column it came from.
 *
 * Spec 216 (research R-14) — `field` also takes any SEO column family (`seo:<field>`, a row of
 * `SEO_PRODUCT_FILE_COLUMNS`), so a column added to that table later reaches `importProducts` with
 * no type change. A parameter type only (write direction): `FieldPath`, which published answers
 * carry, is not widened.
 */
export interface ProductImportCell extends Omit<ProductScopedWriteCell, 'field'> {
  field: FieldPath | SeoColumnFamily;
  /** Echoed in `BulkImportReport.fieldErrors[].column`; absent → `<field>@<scope>`. */
  column?: string;
}

/** One own value of a {@link ScopedValuesExport} cell: deliberately empty, a text, or a non-text value. */
export type ScopedExportValue =
  | { kind: 'empty' }
  | { kind: 'text'; text: string }
  /** A minimum order quantity, a returnable flag, a number, date-less non-text or multiselect attribute value. */
  | { kind: 'value'; value: number | boolean | string[] };

/**
 * Feature 174 (`contracts/import-profiles-and-csv.md` §3; FR-043, FR-114) — the scoped columns of
 * a products export: one per (field, scope) at which any product holds an own value, and each
 * product's own values there. Fields: `name`, `description`, `status`, `urlKey`, every
 * `attribute:<key>`, and at C `minOrderQuantity` and `returnable`; scopes C and C×L (the Global
 * values are the products' own records). Orphans are not exported.
 */
export interface ScopedValuesExport {
  /** In a stable order: field, then channel code, then the channel scope before its languages. */
  columns: Array<{ field: FieldPath; channelId: string; channelCode: string; languageCode: string | null }>;
  /** Product id → column key ({@link scopedColumn}) → the own value there. A scope that inherits is absent (`INHERIT`). */
  values: Record<string, Record<string, ScopedExportValue>>;
  /**
   * Spec 216 (`contracts/ports.md` §4) — the Global SEO columns (`seo:<field>`) at which any product
   * holds an own Global value, in `SEO_PRODUCT_FILE_COLUMNS` position order; each product's value in
   * {@link values} under the column, absent where the product holds none (the file cell is empty,
   * never `INHERIT`). Absent while `seo` is off or the export asks for `columns: 'catalog'`.
   */
  globalColumns?: Array<{ field: SeoColumnFamily }>;
  /**
   * Spec 216 — every Channel and Channel × language SEO column (`seo:<field>@<channel code>[/<language>]`)
   * at which any product holds an own value, ordered by table position, channel code, then the channel
   * scope before its languages; values in {@link values}. SEO columns never enter {@link columns}.
   */
  seoScopedColumns?: Array<{ field: SeoColumnFamily; channelId: string; channelCode: string; languageCode: string | null }>;
}

/** The products-file column of a scope: `<field>@<channel code>` or `<field>@<channel code>/<language>`. */
export function scopedColumn(field: string, channelCode: string, languageCode: string | null): string {
  return languageCode === null ? `${field}@${channelCode}` : `${field}@${channelCode}/${languageCode}`;
}

/**
 * Container name: `catalogBulkImportPort`. Owner: `catalog`.
 *
 * All-or-nothing per call: one transaction, one audit row, no partial commits.
 * A rejected row leaves the whole call applying nothing, which is what makes a
 * corrected re-upload safe — see {@link BulkImportReport}.
 *
 * With `catalog` off the call answers 503 `MODULE_DISABLED`; the caller is
 * expected to decide presence before offering the surface at all.
 *
 * Whether `catalog` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CatalogBulkImportPort {
  /**
   * All-or-nothing per call (one `catalog.categories.import` Command): a row error — an unknown
   * `id` or `parentSlug`, a slug outside the URL-key grammar, a taken Global key on a new category —
   * applies nothing. Feature 214: keys go through catalog's one writer in integration mode, so a
   * taken scoped key, a taken Global key on a rename and a new key beyond the call's 1 000th are
   * `fieldErrors` entries (`CATEGORY_URL_KEY_TAKEN`, `CATEGORY_SLUG_TAKEN`, `limit_reached`) and the
   * rest applies. Each category whose keys changed announces `category.url_keys.updated.v1`, and
   * `category.updated.v1` too when its Global key changed.
   */
  importCategories(rows: readonly CategoryImportRow[]): Promise<BulkImportReport>;
  /**
   * Feature 214 — every live category's own Channel and Channel × language keys, for the categories
   * export's `urlKey@<channel code>[/<language>]` columns. A key of a language its channel no longer
   * offers is included; the caller has no column for it.
   */
  exportCategoryUrlKeys(): Promise<CategoryUrlKeyExportRow[]>;
  /**
   * Feature 174 (`contracts/import-profiles-and-csv.md` §2) — **per product**: each row applies in
   * its own Command `product.scoped_values.import` (one audit entry, `source: 'import_export'`), so
   * one row's failure leaves the others applied. An unknown SKU is a row error; each refused cell
   * a field error (the codes of `ProductScopedWriteRefusalCode`, or `URL_KEY_TAKEN` for a key
   * another product holds), the row's other cells applying. The integration allowlist of
   * `integrationWritableField` applies to the cells, widened for the products file by
   * `minOrderQuantity` and `returnable` at G and C (the CSV grammar covers every scoped product
   * value; multiselect attributes are `attribute:<key>` cells). `status` / `visibility` write
   * Global. A stored `''` Global description counts as none: an empty cell there writes nothing.
   * `dryRun` validates every row and cell the same way and writes nothing (URL keys are checked
   * for grammar only).
   */
  importProducts(
    rows: readonly ProductImportRow[],
    options?: {
      dryRun?: boolean;
      /**
       * Spec 216 (FR-010 – FR-013) — the run's profile allows SEO columns. `seo:<field>` cells are
       * written only with `writeSeo`, through `seo`'s write port inside the row's Command; with `seo`
       * absent they are refused `not_supported` and the rest applies. Without it every `seo:<field>`
       * cell is refused `not_supported`, as on the connector path.
       */
      writeSeo?: boolean;
    },
  ): Promise<BulkImportReport>;
  /**
   * Feature 174 (FR-043, FR-114) — the scoped columns of a products export, and their own values.
   * Spec 216 (`contracts/products-csv-seo.md` §6): `columns` chooses what the file carries — `all`
   * (default) the catalog columns and, while `seo` is present, the SEO columns
   * ({@link ScopedValuesExport.globalColumns}, {@link ScopedValuesExport.seoScopedColumns}); `catalog`
   * no SEO column; `seo` the SEO columns only (`columns` empty).
   */
  exportScopedValues(options?: { columns?: 'all' | 'catalog' | 'seo' }): Promise<ScopedValuesExport>;
  /**
   * Feature 172 (FR-041) — the keys of the Page Builder content attributes. A
   * products file may not carry a value under one: content is authored on the
   * product content screen only, so an importer refuses such a cell per row.
   */
  contentAttributeKeys(): Promise<string[]>;
}

// --- the attribute read model ------------------------------------------------

export interface CatalogAttributeOptionView {
  /** `custom_field_options` id. */
  id: string;
  value: string;
  label: Record<string, string>;
  labelDefault: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The composed attribute view (feature 061,
 * `contracts/catalog-attribute-view.md`): the `custom_fields` definition and
 * the `product_attributes` extension row, joined, shaped like the pre-061
 * `ProductAttribute` so consumer rewires stay mechanical.
 */
export interface CatalogAttributeView {
  /** Extension row id — the id the admin API has always exposed. */
  id: string;
  /** Backing `custom_field_definitions` id (host `product`). */
  customFieldDefinitionId: string;

  key: string;
  label: Record<string, string>;
  labelDefault: string;
  /** Legacy 8-value form, derived bijectively (feature 061 research §R7). */
  valueType: AttributeValueType;
  isRequired: boolean;
  options: CatalogAttributeOptionView[];

  isSearchable: boolean;
  isFilterable: boolean;
  isVariantAxis: boolean;
  displayAsSlider: boolean;
  isComparable: boolean;
  quickSearchable: boolean;
  isPromoRule: boolean;
  /** Whether the attribute may be used as a price-building rule in a Price List. */
  isPriceRule: boolean;
  filterPosition: number;
  isVisibleOnProductPage: boolean;
  /** Feature 174 (R15) — the scope flag; {@link scopeLevels} is what it derives with the value type. */
  scopable: boolean;
  scopeLevels: readonly ScopeLevel[];
  massEditable: boolean;
  /**
   * Feature 175 — the backing definition's admin access (`edit` when absent).
   * Optional so the hand-built views of other modules keep compiling.
   */
  adminAccess?: CustomFieldAdminAccess;

  createdAt: Date;
  updatedAt: Date;
}

export type CatalogAttributeFlag =
  | 'isSearchable'
  | 'isFilterable'
  | 'isVariantAxis'
  | 'isComparable'
  | 'quickSearchable'
  | 'isPromoRule'
  | 'isPriceRule'
  | 'massEditable'
  | 'isVisibleOnProductPage';

/**
 * Container name: `catalogAttributeReadPort`. Owner: `catalog`.
 *
 * The **only** sanctioned way any module — including `catalog`'s own route
 * serializers — reads product-attribute definitions (Principle I). `search`,
 * `comparisons`, `quick_order` and `pim_ergonode` all read it today by
 * importing the class.
 *
 * Freshness: the definitions half rides the custom-fields cache (invalidated
 * by every committed attribute Command, 5 s TTL fallback); the extension half
 * is a live query, so flag reads are always fresh.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `catalog` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CatalogAttributeReadPort {
  listAll(): Promise<CatalogAttributeView[]>;
  getByIdOrKey(idOrKey: string): Promise<CatalogAttributeView | null>;
  listByFlag(flag: CatalogAttributeFlag): Promise<CatalogAttributeView[]>;
  /** `attributeKey → optionValue → labels`, for label resolution on read. */
  optionLabelIndex(): Promise<Map<string, Map<string, CatalogAttributeOptionLabels>>>;
}

/** The two label forms an option carries: per-locale, and the fallback. */
export interface CatalogAttributeOptionLabels {
  label: Record<string, string>;
  labelDefault: string;
}

/** Which of the three quick-search predicates a hit satisfied; `sku` is the product's SKU or one of its variants'. */
export type CatalogQuickSearchField = 'sku' | 'name' | 'attribute';

export interface CatalogQuickSearchParams {
  /** The raw needle. Matched case-insensitively, as a substring. */
  q: string;
  limit: number;
  /**
   * The channel the caller resolved for this request. Required, and there is
   * no "all channels" spelling: a channel is always resolved (feature 053), so
   * an optional parameter here could only mean "the caller forgot", and the
   * answer to that must not be the cross-channel catalogue.
   */
  salesChannelId: string;
  /**
   * The organisation the buyer is shopping on behalf of. Required, and — like
   * `salesChannelId` — there is no anonymous spelling: every transacting
   * customer has an Organization (Constitution XI), and the alternative to
   * requiring one is a caller that forgets and gets the unrestricted
   * catalogue. A surface with no signed-in buyer must not call this port.
   *
   * See {@link CatalogQuickSearchPort} for what it restricts.
   */
  organizationId: string;
  /**
   * Feature 163 — the request's language tag (its first `Accept-Language`
   * pick). Resolved against the channel's own languages by
   * `resolveScopeLanguage`; absent means the channel's default language. A
   * product switched off at (channel, that language) is not a hit.
   */
  languageCode?: string | undefined;
}

export interface CatalogQuickSearchHit {
  productId: string;
  sku: string;
  slug: string;
  /**
   * Feature 174 (`contracts/readers.md` §2) — the name effective at the search's (channel,
   * language) along C×L → C → G; the Global name when the search names no channel.
   */
  name: string;
  status: ProductStatus;
  /** Issue #3558 — a `configurable` product is ordered as one of its variants. */
  type: ProductType;
  matchedOn: CatalogQuickSearchField[];
  /**
   * Issue #3855 — the variants of a `configurable` product whose SKU matched, in SKU order, at most
   * {@link CATALOG_QUICK_SEARCH_VARIANTS_MAX}. A variant is named only when its SKU says more than
   * the product's: a needle the product's own SKU contains names none, unless it is the variant's
   * whole SKU. Absent when none is named.
   */
  matchedVariants?: Array<{ variantId: string; sku: string }>;
}

/** The most variants of one product a quick-search hit names. */
export const CATALOG_QUICK_SEARCH_VARIANTS_MAX = 10;

/**
 * Container name: `catalogQuickSearchPort`. Owner: `catalog`.
 *
 * The buyer-facing type-ahead behind `quick_order`'s CSV-free entry path
 * (feature 039 FR-011/FR-013), published here because the predicate is a
 * catalogue question in every part: which products are active, which are
 * visible on the channel being shopped, and which attribute values are
 * searchable at all — the last decided by the `quickSearchable` flag this
 * module owns, over the `attribute_values` JSONB layout this module owns.
 *
 * It exists because `quick_order` was answering it with a hand-written knex
 * `select` against `products`, which filtered `status = 'active'` and nothing
 * else (issue #174). No import specifier, so `check:module-boundary` read
 * clean; and no channel predicate, so a signed-in buyer's type-ahead returned
 * every active product on the platform whatever channel they were shopping —
 * Constitution XII, in the one place no static check was looking.
 *
 * ## What it restricts, and how strictly
 *
 * Channel scoping is the same `sales_channel_products` membership filter this
 * module's own public listing applies, and it fails closed to the empty set.
 *
 * `visibility` and `allowed_organization_ids` are applied too, on the
 * **restrictive** reading of both columns. A row is disclosed when
 *
 *   - the buyer's `organizationId` appears in `allowed_organization_ids`; or
 *   - `allowed_organization_ids` is empty **and** `visibility` is not
 *     `organization_restricted`.
 *
 * Two consequences are deliberate. A non-empty allow-list restricts **whatever
 * the `visibility` column says** — `public` with an allow-list naming three
 * organisations is a state an operator can save today, and reading it as
 * "public wins" would let a type-ahead disclose exactly the rows the operator
 * named someone else on. And `organization_restricted` with an **empty**
 * allow-list is visible to nobody, rather than to everybody.
 * `logged_in_only` *is* disclosed, because `organizationId` is required: there
 * is no caller of this port that is not a signed-in buyer.
 *
 * A looser reading would differ on precisely those two rows, and only there.
 *
 * This is stricter than the rest of the module, and knowingly so. No other read
 * path in `catalog` enforces either column (the standing platform-wide gap),
 * but this surface requires a signed-in buyer, discloses SKU, slug and name for
 * every hit, and hands back an id that `POST /quick-order/build` accepts — so a
 * restriction an operator set on the product would otherwise be bypassed by
 * typing three characters. Closing the gap on the remaining surfaces is its own
 * change; leaving this one open until then is not the safe half of the choice.
 *
 * When `catalog` is off the call fails closed: `quick_order` declares `catalog`
 * in `dependencies`, and a type-ahead that cannot ask the catalogue has nothing
 * true to answer.
 *
 * Whether `catalog` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CatalogQuickSearchPort {
  quickSearch(params: CatalogQuickSearchParams): Promise<CatalogQuickSearchHit[]>;
}

/**
 * Scope flags for the **system** product attributes — the ones that are not
 * rows in `product_attributes` and therefore carry no DB-stored scope flags.
 *
 * Published as a **constant, not a port** (FR-013): `name` and `description`
 * are channel- and language-scoped because the product table stores them as
 * per-locale JSONB, which is a fact about the schema rather than about whether
 * a module is switched on. `search`'s indexer reads it to decide which
 * overrides to resolve.
 *
 * Adding another system attribute is a one-line change here plus a resolver
 * consumer. The reserved keys MUST NOT collide with `product_attributes.key`
 * — enforced at write time by the override-service validator.
 */
export const SYSTEM_ATTRIBUTE_SCOPES: Readonly<Record<string, AttributeScope>> = {
  name: { scopable: true },
  description: { scopable: true },
};

export type SystemAttributeKey = keyof typeof SYSTEM_ATTRIBUTE_SCOPES;

export function isSystemAttributeKey(key: string): key is SystemAttributeKey {
  return Object.prototype.hasOwnProperty.call(SYSTEM_ATTRIBUTE_SCOPES, key);
}

/**
 * Resolve the effective scope of an attribute given its key and (for
 * user-defined attributes) its scope flags. Returns the system-pinned scope
 * when the key is reserved; falls back to the row's flags otherwise; returns
 * `{ false, false }` when neither applies (the caller should treat that as
 * global-only).
 */
export function getAttributeScope(
  attributeKey: string,
  productAttributeRow?: { scopable: boolean } | null,
): AttributeScope {
  if (isSystemAttributeKey(attributeKey)) {
    // Keyed by `SystemAttributeKey`, so the lookup is non-undefined here; TS'
    // index signature still widens under `noUncheckedIndexedAccess`.
    return SYSTEM_ATTRIBUTE_SCOPES[attributeKey]!;
  }
  return { scopable: productAttributeRow?.scopable ?? false };
}

// --- the write surface -------------------------------------------------------

/** Optional metadata attaching an audit entry to an admin mutation. */
export interface CatalogAdminAuditContext {
  actorAdminUserId: string;
  impersonatedCustomerAccountId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

/**
 * An attribute option as the write path returns it.
 *
 * Distinct from `AttributeOption`, the API DTO above, on one axis: the two
 * timestamps are `Date`, not an ISO string. That is what an in-process call
 * hands back, and serialising them here would mean every consumer parsing them
 * again.
 */
export interface CatalogAttributeOptionResult {
  id: string;
  attributeId: string;
  value: string;
  label: Record<string, string>;
  labelDefault: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

/** What {@link CatalogAttributeCommandPort.addOption} appends. */
export interface CatalogAttributeOptionCreateInput {
  value: string;
  label?: Record<string, string>;
  labelDefault: string;
  isDefault?: boolean;
  sortOrder?: number;
}

/** What {@link CatalogAttributeCommandPort.updateOption} changes; the value is immutable. */
export interface CatalogAttributeOptionPatch {
  label?: Record<string, string>;
  labelDefault?: string;
  isDefault?: boolean;
  sortOrder?: number;
}

/**
 * {@link CatalogProductCommandPort.update}'s patch: the admin `PATCH` body without its `version`
 * and its `extensions` — a caller hands them as `options.expectedVersion` and
 * `options.extensions` (`specs/193-admin-form-extensions/` FR-127).
 */
export type CatalogProductUpdateInput = Omit<UpdateProductRequest, 'version' | 'extensions'>;

/**
 * {@link CatalogProductCommandPort.create}'s input: the admin create body without its
 * `extensions`, which a caller hands as `options.extensions` (`specs/193-admin-form-extensions/`
 * FR-127).
 */
export type CatalogProductCreateInput = Omit<CreateProductRequest, 'extensions'>;

/**
 * Container name: `catalogProductCommandPort`. Owner: `catalog`
 * (`specs/186-aggregate-ports/`, D-293, issue #1825).
 *
 * The Product aggregate's write port: each method runs one audited Command, the
 * one the admin route for the same operation runs, through the same service
 * method, with the ambient actor — an administrator inside an admin request (or
 * under `withSystemScopeActingFor`), the `system` actor under `withSystemScope`
 * in a worker. **No permission is checked** — the caller is the gate; never
 * resolve it for a customer-facing route. Call it after your own commit: each
 * call is a transaction of its own.
 *
 * What the route does beside its write happens here too, because it is the
 * shared service method's: `product.created.v1` / `.updated.v1` / `.archived.v1`
 * / `.deleted.v1` after the commit (the search index, the storefront page
 * revalidation and the webhooks react to them), the default sales channel a
 * created product is bound to, the variant writes' `product.updated.v1`
 * `['variants']`. **The completeness gate is not here** (feature 163, A-6): a
 * status change through `update` is never refused `SCOPE_INCOMPLETE` and answers
 * no warning, as the removed `catalogProductWritePort` and the imports never did.
 *
 * | Method | Command (audit action) | Admin route |
 * | --- | --- | --- |
 * | `create` | `product.create` | `POST /api/v1/admin/catalog/products` |
 * | `update` | `product.update` | `PATCH …/products/:id` |
 * | `archive` / `restore` | `product.archive` / `product.restore` | `POST …/:id/archive`, `…/:id/restore` |
 * | `delete` | `product.delete` | `DELETE …/products/:id` |
 * | `createVariant` / `updateVariant` / `deleteVariant` | `product_variant.create` / `.update` / `.delete` | `…/products/:productId/variants[/:variantId]` |
 * | `setCustomFieldValues` | `product.update` | `PATCH …/products/:id` with `attributeValues` only |
 * | `applyScopedValues` | `product.scoped_values.import` | — (the products import runs it; research R-19.1) |
 *
 * **Inputs and refusals are the admin route's**, as the platform's `HttpError`
 * with its `code` — `404 PRODUCT_NOT_FOUND` for an unknown, deleted or
 * malformed product id, `409 SKU_ALREADY_EXISTS`, `400 PRICE_SET_IN_PRICE_BOOKS`,
 * `400 ATTRIBUTE_VALUE_REJECTED` for an attribute outside the product's set, and so on.
 * The inputs are not parsed again: a typed caller's input is the route body's
 * type, and the service holds the rules a schema does not.
 *
 * **Options** ({@link AggregateCommandOptions}): `expectedVersion` is the
 * product's editor version (`products.scope_version`, which the admin `PATCH`
 * takes as `version`); `update` and `setCustomFieldValues` honour it, and a
 * product that has moved on is refused `409 VERSION_CONFLICT`. Every other
 * method ignores it. `source` is recorded as the audit entry's `callerSource`, beside the actor;
 * a code outside `aggregateCommandSourceSchema` is refused
 * `422 VALIDATION_FAILED` before anything is read or written. `extensions`
 * reach the method's Command: `create`, `update`, `setCustomFieldValues` and
 * `applyScopedValues` run hookable actions (`PRODUCT_HOOKABLE_ACTIONS`,
 * `specs/193-admin-form-extensions/` FR-112), where each key is handed to the
 * present hook module of that id; a key no present hook module on the action
 * claims — and every key on `archive`, `restore`, `delete` and the variant
 * methods, whose actions are not hookable — is refused
 * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
 *
 * **Not offered**: bundle slots, grouped items, product links, the gallery,
 * attachments, packaging units, URL keys and redirects (sub-entities with their
 * own Commands and admin screens); duplicate (an editor convenience); bulk edit
 * and bulk import (`catalogBulkImportPort`, a report-shaped capability port);
 * the scoped editor's save of one scope (`PUT …/scoped-values`, the operator's
 * atomic save — `applyScopedValues` is the integration write). Attribute
 * definitions are not part of the Product aggregate: {@link CatalogAttributeCommandPort}.
 *
 * **Owner off:** `catalog` declares `activation.nonDeactivatable`, so it never
 * enters an off state and the seam's fail-closed answer (503 `MODULE_DISABLED`)
 * cannot arise in practice.
 */
export interface CatalogProductCommandPort {
  /** `product.create`; the product is bound to the default sales channel unless it already has one. */
  create(req: CatalogProductCreateInput, options?: AggregateCommandOptions): Promise<CatalogProductRecord>;
  /**
   * `product.update` — the admin `PATCH`, **without its completeness gate** (feature 163, A-6:
   * integrations are never gated; research R-19.5): a status change is never refused
   * `SCOPE_INCOMPLETE` and answers no warnings. This narrows FR-008 ("the admin route's
   * refusals") for that one gate; every other refusal is the route's. A patch that changes
   * nothing writes and records nothing (the editor version still moves, as on the route).
   */
  update(id: string, req: CatalogProductUpdateInput, options?: AggregateCommandOptions): Promise<CatalogProductRecord>;
  /** `product.archive`; archiving an archived product records nothing and answers it unchanged. */
  archive(id: string, options?: AggregateCommandOptions): Promise<CatalogProductRecord>;
  /** `product.restore`; restoring a product that is not archived records nothing. */
  restore(id: string, options?: AggregateCommandOptions): Promise<CatalogProductRecord>;
  /** `product.delete` (soft); `409 PRODUCT_DELETE_BLOCKED` while an order or cart line names it. */
  delete(id: string, options?: AggregateCommandOptions): Promise<void>;
  /**
   * `product_variant.create`; `400 PRODUCT_TYPE_MISMATCH` unless the product is `configurable`.
   *
   * Issue #3579 — a value that is sent must be right: `400 ATTRIBUTE_VALUE_REJECTED` names in its
   * details the key that is no variant axis of the product (`not_variant_axis`) or the axis and the
   * value it does not have (`variant_value_not_allowed`). A text that is exactly one number is stored as the number on a number
   * axis, and a number as its text on a text axis. A missing axis is accepted, and so are the
   * values another variant has: two variants can exchange theirs in two writes. Both are marked in the
   * admin until it is resolved.
   */
  createVariant(
    productId: string,
    req: CreateVariantRequest,
    options?: AggregateCommandOptions,
  ): Promise<CatalogProductVariantRecord>;
  /** `product_variant.update`; `404 NOT_FOUND` for a variant that is not the product's. The values are checked as in `createVariant`; one that is stored may be sent again. */
  updateVariant(
    productId: string,
    variantId: string,
    req: UpdateVariantRequest,
    options?: AggregateCommandOptions,
  ): Promise<CatalogProductVariantRecord>;
  /** `product_variant.delete`; `404 NOT_FOUND` for a variant that is not the product's. */
  deleteVariant(productId: string, variantId: string, options?: AggregateCommandOptions): Promise<void>;
  /**
   * The product's custom-field values, which are its **attribute values** (`attribute_values`,
   * the `product` binding's value column). The owner loads the product, calls `merge` with its
   * current bag and stores what `merge` answers — keys it drops are removed — as one
   * `product.update` Command with the admin `PATCH`'s entry (research R-19.2).
   *
   * **Unlike the other hosts, the owner validates what `merge` answers**, with the rules of the
   * admin `PATCH`'s `attributeValues`: every changed key new to the product belongs to its
   * attribute set (`400 ATTRIBUTE_VALUE_REJECTED`), the set's required attributes keep a value
   * (`400 ATTRIBUTE_VALUES_REQUIRED`), no price key (`400 PRICE_SET_IN_PRICE_BOOKS`) and no
   * content attribute (`400 ATTRIBUTE_VALUE_REJECTED`). A key the product already holds outside
   * its set, such as one left behind by an attribute set swap, may still change.
   * `CustomFieldValuePort.validateAndMerge('product', …)` is not the validator: its `required`
   * rule spans every product attribute, not the product's set. A refusal `merge` throws
   * propagates unchanged and writes nothing.
   */
  setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options?: AggregateCommandOptions,
  ): Promise<CatalogProductRecord>;
  /**
   * A connector's scoped write (feature 174 v2, `contracts/pim-locale-mapping.md` §4) — one
   * Command `product.scoped_values.import` per call (one audit entry, `source` in it,
   * `product.updated.v1` after commit, `products.scope_version` bumped), per-cell tolerant (each
   * refused cell is reported with a `ProductScopedWriteRefusalCode`, the rest applied; a
   * call where every cell is refused writes, audits and bumps nothing). Each value is checked
   * against its field's own schema (the save's — lengths `PRODUCT_NAME_MAX`,
   * `PRODUCT_DESCRIPTION_MAX`, attribute value types and options) and `validateScopedWrite`
   * (`required_empty`, `not_emptyable`, `inherit_at_global`); every subject id must be the
   * product's. Never the completeness gate (A-6); URL keys through the URL-key service in
   * `integration` mode — a key another product holds is reported in `urlKeys`, a redirect is
   * never taken over (FR-093). Allowlist: `integrationWritableField`.
   *
   * A `urlKey` cell may name a channel the product is not on yet (issue #4033), so that a product
   * whose key is taken there gets one of its own first and then joins. Every other cell of such a
   * channel is refused `SCOPE_INVALID`.
   *
   * The call itself is refused — nothing written — with `404 PRODUCT_NOT_FOUND` for an unknown
   * or deleted product, and `422 VALIDATION_FAILED` `details.field = 'cells'` for more than
   * `PRODUCT_SCOPED_WRITE_CELLS_MAX` cells or the same (field, scope) twice.
   * `options.source` is the entry's `source` (`null` when absent); unlike the removed
   * `catalogProductScopeWritePort.applyScopes` it need not name a registered module, only match
   * `aggregateCommandSourceSchema` (research R-19.3).
   */
  applyScopedValues(
    id: string,
    input: ProductScopedWriteInput,
    options?: AggregateCommandOptions,
  ): Promise<ProductScopedWriteResult>;
}

/**
 * Container name: `catalogAttributeCommandPort`. Owner: `catalog`
 * (`specs/186-aggregate-ports/`, D-293, issue #1825).
 *
 * The write port of product-attribute **definitions** and their options — not part of the
 * Product aggregate and not a custom-field host, so a second port of `catalog`, beside
 * {@link CatalogProductCommandPort}. Reads stay on {@link CatalogAttributeReadPort}. Each
 * method runs the Command the admin route for the same operation runs, through the same
 * service method, with the ambient actor; **no permission is checked** — the caller is the
 * gate. Call it after your own commit.
 *
 * | Method | Command (audit action) | Admin route |
 * | --- | --- | --- |
 * | `create` | `catalog.attribute.create` | `POST /api/v1/admin/catalog/attributes` |
 * | `update` | `catalog.attribute.update` | `PATCH …/attributes/:idOrKey` |
 * | `delete` | `catalog.attribute.delete` | `DELETE …/attributes/:idOrKey` |
 * | `addOption` | `catalog.attribute_option.create` | `POST …/attributes/:attributeId/options` |
 * | `updateOption` | `catalog.attribute_option.update` | `PATCH …/options/:optionId` |
 * | `deleteOption` | `catalog.attribute_option.delete` | `DELETE …/options/:optionId` |
 *
 * Beside the write, as on the route: the definitions cache is invalidated after the commit,
 * and an `update` that flips `isSearchable` queues a full search reindex (best effort).
 * Refusals are the route's (`404 NOT_FOUND`, `409` while a set or a product uses what is
 * deleted). **Options**: `expectedVersion` is ignored (a definition has no version), `source`
 * is recorded on the entry, `extensions` is refused `422 COMMAND_EXTENSION_UNCLAIMED` (no
 * attribute action is hookable).
 *
 * **Owner off:** `catalog` declares `activation.nonDeactivatable`, so it never enters an off
 * state and the seam's fail-closed answer (503 `MODULE_DISABLED`) cannot arise in practice.
 */
export interface CatalogAttributeCommandPort {
  create(req: CreateAttributeRequest, options?: AggregateCommandOptions): Promise<CatalogAttributeView>;
  update(idOrKey: string, req: UpdateAttributeRequest, options?: AggregateCommandOptions): Promise<CatalogAttributeView>;
  delete(idOrKey: string, options?: AggregateCommandOptions): Promise<void>;
  addOption(
    attributeIdOrKey: string,
    input: CatalogAttributeOptionCreateInput,
    options?: AggregateCommandOptions,
  ): Promise<CatalogAttributeOptionResult>;
  updateOption(
    optionId: string,
    input: CatalogAttributeOptionPatch,
    options?: AggregateCommandOptions,
  ): Promise<CatalogAttributeOptionResult>;
  deleteOption(optionId: string, options?: AggregateCommandOptions): Promise<void>;
}

/*
 * Feature 174 (T083) — `catalogProductValueOverrideWritePort` (feature 089) is retired: a connector's
 * Channel and Channel × language values are cells of `catalogProductCommandPort.applyScopedValues`
 * (`ProductScopedWriteInput`, `contracts/pim-locale-mapping.md` §4).
 */

/** The patch `updateCategory` accepts. Absent keys are left alone. */
export interface UpdateCategoryInput {
  parentCategoryId?: string | null;
  name?: Record<string, string>;
  slug?: string;
  sortOrder?: number;
  /** Feature 013 / US5 — library asset rendered as the storefront main image. */
  mainImageAssetId?: string | null;
  /** Feature 055 — validated and merged against the definitions on write. */
  customFieldValues?: Record<string, unknown>;
  /**
   * Feature 068 — activation switch. `false` hides the category from every
   * customer-facing read while the admin tree keeps listing it.
   */
  isActive?: boolean;
}

/**
 * The three display-band thresholds a category may override. Absent keys are
 * left alone; an explicit `null` clears the override.
 */
export interface CategoryInventoryThresholdPatch {
  high?: number | null;
  medium?: number | null;
  low?: number | null;
}

/** {@link CatalogCategoryCommandPort.move}'s input: the category's place in the tree. */
export interface CategoryMoveInput {
  /** The new parent, or `null` for a root. */
  readonly parentId: string | null;
  /**
   * The category's `sortOrder` among its siblings — the integer the tree is
   * ordered by, not an index. Absent leaves it as it is.
   */
  readonly position?: number;
}

// ---------------------------------------------------------------------------
// Category domain events — `category.created.v1`, `category.deleted.v1`
// ---------------------------------------------------------------------------
//
// Raised by `catalog`'s Category Commands on commit (issue #1971), beside
// `category.updated.v1`, whose payload they mirror: the category id. The
// emitter also sends the `eventId` / `occurredAt` envelope every in-process
// event carries, which a subscriber's parse ignores.

/**
 * `category.created.v1` payload — a category was created (the admin create, or
 * `catalogCategoryCommandPort.create`). The storefront's `catalog:categories`
 * cache is flushed on it.
 */
export const categoryCreatedEventSchema = z.object({
  categoryId: z.string().uuid(),
});
export type CategoryCreatedEvent = z.infer<typeof categoryCreatedEventSchema>;

/**
 * `category.deleted.v1` payload — a category was soft-deleted (the admin
 * delete, or `catalogCategoryCommandPort.delete`). The storefront's
 * `catalog:categories` cache is flushed on it, and search re-indexes the
 * products assigned to the category, whose documents no longer carry its slug.
 */
export const categoryDeletedEventSchema = z.object({
  categoryId: z.string().uuid(),
});
export type CategoryDeletedEvent = z.infer<typeof categoryDeletedEventSchema>;

/**
 * `category.url_keys.updated.v1` payload — feature 214 (`contracts/ports-and-events.md` §5): a
 * key write changed one of the category's URL keys (the admin create and update, the command port's
 * `setUrlKeys`, the categories import, the upgrade's announcement). A write that changed the Global
 * key emits `category.updated.v1` as well. Internal: not offered to webhooks.
 */
export const categoryUrlKeysUpdatedEventSchema = z.object({
  categoryId: z.string().uuid(),
});
export type CategoryUrlKeysUpdatedEvent = z.infer<typeof categoryUrlKeysUpdatedEventSchema>;

/**
 * Container name: `catalogCategoryCommandPort`. Owner: `catalog`
 * (`specs/186-aggregate-ports/` US8, D-293, issue #1826).
 *
 * The Category aggregate's write port: each method runs one audited Command,
 * the one the admin route for the same operation runs, built by the same
 * factory, with the ambient actor — an administrator inside an admin request
 * (or under `withSystemScopeActingFor`), the `system` actor under
 * `withSystemScope` in a worker. **No permission is checked** — the caller is
 * the gate; never resolve it for a customer-facing route. Call it after your
 * own commit: each call is a transaction of its own.
 *
 * What the route does beside its write happens here too: `update`, `move` and
 * `setCustomFieldValues` emit `category.updated.v1` on commit, which re-indexes
 * the category's subtree in search and flushes the storefront's
 * `catalog:categories` cache (the navigation tree); `create` binds the new
 * category to the default sales channel inside its own transaction and emits
 * `category.created.v1` on commit; `delete` emits `category.deleted.v1` on
 * commit, which flushes the same cache and re-indexes the deleted category's
 * products in search ({@link categoryCreatedEventSchema},
 * {@link categoryDeletedEventSchema}).
 *
 * **Inputs and refusals are the admin route's**, as the platform's `HttpError`
 * with its `code`: `422 VALIDATION_FAILED` for an input outside the route's
 * schema, `404 NOT_FOUND` for an unknown, soft-deleted or malformed id or
 * parent, `409 CATEGORY_SLUG_TAKEN` (feature 214: the Global key is unique among all live
 * categories and their Channel and Channel × language keys), `409 CATEGORY_URL_KEY_TAKEN`,
 * `422 SCOPE_INVALID`, `409 CATEGORY_MOVE_CYCLE`,
 * `409 CATEGORY_HAS_CHILDREN`, `422 CUSTOM_FIELD_VALUE_INVALID`.
 *
 * **Options** ({@link AggregateCommandOptions}): `expectedVersion` is
 * **ignored** — a category has no `version` column and no admin route checks
 * one — but a value that is not a non-negative integer is refused
 * `422 VALIDATION_FAILED` before anything is read or written, as
 * {@link CatalogProductCommandPort} refuses it. `source` is recorded as the audit entry's `callerSource`, beside the actor; a code
 * outside `aggregateCommandSourceSchema` is refused `422 VALIDATION_FAILED`
 * before anything is read or written. `extensions` reaches the command hooks
 * of the action; no category action is declared hookable, so today every key
 * is refused `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
 *
 * **Not offered, deliberately**: the category page content
 * (`category.content.update`, the content editor's own write), the bulk
 * import (`catalogBulkImportPort.importCategories`, report-shaped), product
 * assignment (a Product operation), and channel membership (the kernel's
 * membership writer). Reads are {@link CatalogCategoryReadPort}'s.
 *
 * **Owner off:** `catalog` declares itself non-deactivatable, so the gate
 * cannot close in practice; it is registered anyway, and closed it would
 * answer 503 `MODULE_DISABLED`.
 */
export interface CatalogCategoryCommandPort {
  /**
   * `category.create` — the admin create. Custom-field values in the input are
   * validated with the administrator's rules inside the Command. The input is
   * parsed with the admin schema, so a connector moving here from the removed
   * `catalogCategoryWritePort` must send a slug that already passes the kebab-case
   * pattern (a slug cut to length can end in a hyphen and is refused).
   * Atomic with the default sales-channel bind: as on the admin route, the
   * bind runs inside the create's transaction, so a create that fails leaves
   * no category and no membership (issue #1970). Emits `category.created.v1`.
   */
  create(input: CreateCategoryRequest, options?: AggregateCommandOptions): Promise<CatalogCategoryRecord>;
  /**
   * `category.update` — the admin `PATCH`; an absent key is left as it is.
   * `customFieldValues` is a patch merged over the stored bag and validated
   * with the administrator's rules, as in the admin editor; a key whose value
   * is `undefined` counts as absent, and `null` clears the field. A slug in the
   * input must pass the admin schema's kebab-case pattern.
   */
  update(id: string, input: UpdateCategoryInput, options?: AggregateCommandOptions): Promise<CatalogCategoryRecord>;
  /**
   * `category.update` with the parent and, when given, the sort order — the
   * admin `PATCH` that moves a category in the tree; there is no dedicated
   * move action (research R-20.1). A parent under the category itself is
   * refused `409 CATEGORY_MOVE_CYCLE`.
   */
  move(id: string, input: CategoryMoveInput, options?: AggregateCommandOptions): Promise<CatalogCategoryRecord>;
  /**
   * `category.delete` — the admin soft delete. A category with live children
   * is refused `409 CATEGORY_HAS_CHILDREN`. Emits `category.deleted.v1`.
   */
  delete(id: string, options?: AggregateCommandOptions): Promise<void>;
  /**
   * `category.update` with the custom-field bag only (research R-20.2): the
   * owner loads the category, runs `merge` over a copy of the current bag and
   * stores its answer, in one Command. **The owner does not validate**: call
   * `CustomFieldValuePort.validateAndMerge` inside `merge`; a refusal it
   * throws propagates unchanged and writes nothing.
   */
  setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options?: AggregateCommandOptions,
  ): Promise<CatalogCategoryRecord>;
  /**
   * `category.inventory_thresholds.set` — the category's three inventory
   * display-band thresholds, as `inventory`'s threshold admin sets them
   * (research R-20.3). An absent key is left alone and `null` clears the
   * override; a patch that changes nothing writes and records nothing. A value
   * is an integer or an integer written as a string (`"5"`); a key other than
   * the three is ignored; a non-integer is refused `422 VALIDATION_FAILED`. Emits
   * no event: no product document carries the thresholds.
   */
  setInventoryThresholds(
    id: string,
    patch: CategoryInventoryThresholdPatch,
    options?: AggregateCommandOptions,
  ): Promise<CatalogCategoryRecord>;
  /**
   * Feature 214 — `category.url_keys.set`: the category's keys at the scopes named, in
   * **integration mode**: a key another category holds is not written and is reported; the rest is
   * written. One audited Command per call (ambient actor, no permission checked — the caller's own
   * gate), emits `category.url_keys.updated.v1` (and `category.updated.v1` for a Global key change).
   * Spec 213 observes the resulting address change through those events. An unknown channel or a
   * language it does not offer is refused `422 SCOPE_INVALID` for the whole call; a missing
   * category `404 NOT_FOUND`. At most 1 000 new keys per call (`limit_reached` beyond).
   * Integration mode never asks for confirmation: a key that shadows a url_redirects rule is
   * written and carries `warnings` (ruling OQ-4a). One outcome per write, in the order given.
   */
  setUrlKeys(
    id: string,
    writes: readonly CategoryUrlKeyWrite[],
    options?: AggregateCommandOptions,
  ): Promise<{ outcomes: CategoryUrlKeyWriteOutcome[] }>;
}

/**
 * Container name: `attributeSetService`. Owner: `catalog`.
 *
 * Already returns contract DTOs, so the port is the four methods
 * `pim_ergonode` calls and nothing else.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `catalog` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CatalogAttributeSetPort {
  listSets(): Promise<AttributeSet[]>;
  getSetDetail(id: string): Promise<AttributeSetDetail>;
  createSet(input: CreateAttributeSetRequest): Promise<AttributeSetDetail>;
  assignAttributes(id: string, input: AssignAttributesRequest): Promise<AttributeSetDetail>;
}

/**
 * Container name: `attachmentService`. Owner: `catalog`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `catalog` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CatalogAttachmentPort {
  listTypes(): Promise<AttachmentType[]>;
  createType(req: CreateAttachmentTypeRequest): Promise<AttachmentType>;
  listAttachments(productId: string): Promise<ProductAttachment[]>;
  createAttachment(productId: string, req: CreateAttachmentRequest): Promise<ProductAttachment>;
  updateAttachment(
    productId: string,
    attachmentId: string,
    req: UpdateAttachmentRequest,
  ): Promise<ProductAttachment>;
  deleteAttachment(productId: string, attachmentId: string): Promise<void>;
}

/** Whether a gallery write may silently move a conflicting label off another item. */
export interface CatalogGalleryWriteOptions {
  replaceConflictingLabels: boolean;
}

/**
 * One gallery item of a batch read, flattened to the three fields a caller
 * outside `catalog` builds an image list from: which product it belongs to,
 * which asset it points at, and where it sits in the operator's order.
 *
 * Deliberately not `GalleryItem`. The batch read exists for callers that walk a
 * page — or a whole sellable catalogue — and the label set, the timestamps and
 * the item id are all rows or columns those callers do not read; carrying them
 * would cost a second statement per batch for a field nobody looks at.
 */
/** A product's base image: its assets-library id and the url the library serves it at. */
export interface CatalogBaseImage {
  assetId: string;
  url: string;
}

export interface CatalogGalleryBatchItem {
  productId: string;
  assetId: string;
  position: number;
  /** Issue #377 — the variants the operator chose this image for; absent or empty: none in particular. */
  variantIds?: readonly string[];
}

/**
 * Container name: `galleryService`. Owner: `catalog`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `catalog` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CatalogGalleryPort {
  list(productId: string): Promise<GalleryItem[]>;
  /**
   * The gallery items of a **batch** of products, ordered by product and then
   * by the operator's position, in one statement.
   *
   * `list` cannot serve this caller and it is not a matter of taste: it takes a
   * single product, verifies it exists, and then runs two more queries, so a
   * page of 500 products costs 1500 round-trips where this costs one. That is
   * what kept a raw `select … from gallery_items` inside `product_feeds` — a
   * boundary crossing that names no import specifier and so compiled (feature
   * 075 / D-87).
   *
   * **A product id that resolves to nothing is data, not an error.** No row
   * comes back for it and the method does not throw: a caller holding an id
   * whose product has since been removed asks about the batch it has, not about
   * the batch it wishes it had. The two absences — "this product has an empty
   * gallery" and "this product is gone" — are therefore not distinguished here,
   * because both consumers render them identically (no image) and telling them
   * apart would need exactly the product-existence probe that makes `list`
   * unusable for a batch.
   *
   * Feature 163 (FR-076, owner decision MED-1 = A) — `channelId` is the channel the
   * caller serves (a feed's channel): an item hidden there is left out. `null` names no
   * channel and answers the global gallery.
   *
   * Feature 174 (`data-model.md` §6) — `hidden` resolves C×L → C → Global: an item hidden
   * at Global is left out of the global gallery too. `languageCode` (optional, additive) is
   * the caller's language in the channel; omitted or `null` = the Channel level.
   */
  listForProducts(
    productIds: readonly string[],
    channelId: string | null,
    languageCode?: string | null,
  ): Promise<CatalogGalleryBatchItem[]>;
  /**
   * The `base_image` url of each of a batch of products — `base_image` only,
   * with no fallback to `thumbnail` or to the first item by position.
   *
   * The returned map holds **one entry per requested id**, `null` where this
   * module has no `base_image` for it: the product carries no such label, the
   * product is gone, or the asset row behind the label no longer resolves. A
   * caller that renders a placeholder for all three (both of today's do) reads
   * one branch; the map's key set answering the request exactly is what lets it
   * index without re-checking membership.
   *
   * `catalog` answers this from its own `gallery_item_labels` and
   * `gallery_items` plus the asset read port it already holds, so a consumer
   * gets the url without joining `assets_library`'s table itself — which is the
   * third of the three reaches this method retires (feature 075 / D-87).
   *
   * Feature 163 (FR-076, owner decision MED-1 = A) — the base image **in `channelId`**
   * (the request's resolved channel): the channel's own holder of the role when it has
   * one, else the global holder; `null` when that holder is hidden there. `null` names
   * no channel and answers the global holder.
   *
   * Feature 174 (`data-model.md` §6b) — the holder resolves C×L → C → Global; an override
   * naming no item means no image holds the role there. `languageCode` as
   * {@link listForProducts}.
   */
  baseImageUrls(
    productIds: readonly string[],
    channelId: string | null,
    languageCode?: string | null,
  ): Promise<Map<string, string | null>>;
  /**
   * {@link baseImageUrls} with the image's assets-library id beside its url:
   * the same holder, the same one entry per requested id, `null` in the same
   * three cases. For a caller that reads the image's bytes through the assets
   * library rather than fetching its url (the comparison PDF).
   */
  baseImages(
    productIds: readonly string[],
    channelId: string | null,
    languageCode?: string | null,
  ): Promise<Map<string, CatalogBaseImage | null>>;
  /**
   * `specs/208-quote-line-editing/` (R-7) — the admin/listing thumbnail of each
   * of a batch of products: the gallery's `thumbnail`, else its `base_image`,
   * else its first item by position, else the first legacy `product_assets` row
   * by position (the chain the catalogue's own listings use). Unlike
   * {@link baseImageUrls} it falls back.
   *
   * The returned map holds **one entry per requested id**, as
   * {@link baseImageUrls}: `null` where the product has no image or is gone.
   * `channelId` and `languageCode` as {@link listForProducts}: an item hidden at
   * that scope is never a candidate; `null` answers the global gallery.
   *
   * **No policy.** It answers for any id, whatever the caller may see, so a
   * caller passes vetted ids only — never ids straight from a request body
   * without its own visibility check.
   */
  primaryImageUrls(
    productIds: readonly string[],
    channelId: string | null,
    languageCode?: string | null,
  ): Promise<Map<string, string | null>>;
  create(
    productId: string,
    req: CreateGalleryItemRequest,
    options: CatalogGalleryWriteOptions,
  ): Promise<GalleryItem>;
  delete(productId: string, itemId: string): Promise<void>;
  reorder(productId: string, orderedIds: string[]): Promise<void>;
}

/** One child line of a grouped product. */
export interface CatalogGroupedItemRow {
  id: string;
  parentProductId: string;
  childProductId: string;
  quantity: number;
  position: number;
}

/**
 * Container name: `groupedService`. Owner: `catalog`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `catalog` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CatalogGroupedPort {
  list(parentProductId: string): Promise<CatalogGroupedItemRow[]>;
  addItem(
    parentProductId: string,
    input: { childProductId: string; quantity: number; position?: number | undefined },
  ): Promise<CatalogGroupedItemRow>;
  updateItem(
    parentProductId: string,
    itemId: string,
    input: { quantity?: number | undefined; position?: number | undefined },
  ): Promise<CatalogGroupedItemRow>;
  removeItem(parentProductId: string, itemId: string): Promise<void>;
}

/** A link to create, as the bulk writer takes it. */
export interface CatalogCreateProductLinkInput {
  targetProductId: string;
  kind: ProductLinkKind;
  position?: number | undefined;
}

/**
 * Container name: `productLinkService`. Owner: `catalog`.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `catalog` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CatalogProductLinkPort {
  listForAdmin(sourceProductId: string, kind?: ProductLinkKind): Promise<CatalogProductLinkRow[]>;
  bulkCreate(
    sourceProductId: string,
    inputs: CatalogCreateProductLinkInput[],
  ): Promise<CatalogProductLinkRow[]>;
  removeLink(sourceProductId: string, linkId: string): Promise<void>;
}

/** One option inside a bundle slot, as the admin CRUD surface returns it. */
export interface CatalogBundleSlotOptionRow {
  id: string;
  slotId: string;
  optionProductId: string;
  defaultQuantity: number;
  position: number;
}

/** One bundle slot with its options. */
export interface CatalogBundleSlotRow {
  id: string;
  parentProductId: string;
  name: Record<string, string>;
  minQuantity: number;
  maxQuantity: number;
  position: number;
  options: CatalogBundleSlotOptionRow[];
}

/**
 * Container name: `bundleService`. Owner: `catalog`.
 *
 * `pim_pimcore` writes mappable bundle compositions through this seam
 * (feature 089 / FR-022) — never against catalog's tables.
 */
export interface CatalogBundlePort {
  listSlots(parentProductId: string): Promise<CatalogBundleSlotRow[]>;
  createSlot(
    parentProductId: string,
    input: {
      name: Record<string, string>;
      minQuantity?: number | undefined;
      maxQuantity: number;
      position?: number | undefined;
    },
  ): Promise<CatalogBundleSlotRow>;
  updateSlot(
    parentProductId: string,
    slotId: string,
    input: {
      name?: Record<string, string> | undefined;
      minQuantity?: number | undefined;
      maxQuantity?: number | undefined;
      position?: number | undefined;
    },
  ): Promise<CatalogBundleSlotRow>;
  deleteSlot(parentProductId: string, slotId: string): Promise<void>;
  addOption(
    parentProductId: string,
    slotId: string,
    input: {
      optionProductId: string;
      defaultQuantity?: number | undefined;
      position?: number | undefined;
    },
  ): Promise<CatalogBundleSlotOptionRow>;
  removeOption(parentProductId: string, slotId: string, optionId: string): Promise<void>;
}

/**
 * Container name: `packagingUnitService`. Owner: `catalog`.
 *
 * `pim_pimcore` writes mappable packaging units through this seam
 * (feature 089 / FR-026).
 */
export interface CatalogPackagingPort {
  list(productId: string): Promise<PackagingUnitDto[]>;
  create(productId: string, req: CreatePackagingUnitRequest): Promise<PackagingUnitDto>;
  update(
    productId: string,
    unitId: string,
    req: UpdatePackagingUnitRequest,
  ): Promise<PackagingUnitDto>;
  delete(productId: string, unitId: string): Promise<void>;
}

/** One attribute with its options, as the promotion rule builder renders it. */
export interface CatalogAttributeWithOptions {
  id: string;
  key: string;
  label: Record<string, string>;
  labelDefault: string;
  valueType: AttributeValueType;
  isPromoRule: boolean;
  options: Array<{ value: string; label: Record<string, string>; labelDefault: string }>;
}

/**
 * Container name: `catalogPromoAttributePort`. Owner: `catalog`.
 *
 * `promotions` builds its rule editor from these two answers, and reaches
 * `CatalogQueryService` — the storefront query service, 1400 lines — for them.
 * The port is the two questions.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`, so nothing
 * half-executes. Whether `catalog` has an off state at all is its manifest's
 * `activation` to say, not this line's: a module declaring
 * `nonDeactivatable` never enters one.
 */
export interface CatalogPromoAttributePort {
  promoRuleAttributeKeys(): Promise<string[]>;
  getAttributeWithOptions(key: string): Promise<CatalogAttributeWithOptions | null>;
}

// --- the sellable-product filter ---------------------------------------------
//
// Feature 075. This is the demand the header of this section recorded as
// deliberately unmet and the `product_feeds` shard escalated back: that module
// compiles its own selection DSL into a MikroORM `where` object and hands it to
// `em.find(Product, where as never)`. A port cannot take that argument — a query
// object is the ORM, not a contract.
//
// The answer is a filter that is **narrower than MikroORM on purpose**: six
// columns, one JSONB bag, twelve operators, two combinators, and nothing else.
// It expresses every leaf `product_feeds` compiles today and it cannot become a
// general query surface, because there is no node for a join, a relation, a raw
// fragment or a column this list does not name.
//
// The **eligibility floor and the keyset cursor live inside the port**, not in
// the caller's conjunction. That is the whole reason the port is shaped this way
// rather than as "take a predicate, return rows": feature 067's FR-026 makes the
// floor non-overridable, and a caller-composed `$and` is exactly how it could
// stop being — the floor's channel membership, a category criterion and the
// cursor all constrain `id`, one object spread away from being a single
// surviving key.

/** A scalar a filter condition compares against. */
export type CatalogProductFilterValue = string | number | boolean | Date | null;

/**
 * What a condition addresses.
 *
 * `column` names one of the six product columns a selection may filter on;
 * `attribute` addresses one key of `products.attribute_values`, the JSONB bag
 * that has held product attributes and product custom fields alike since
 * feature 061.
 */
export type CatalogProductFilterField =
  | { kind: 'column'; column: 'id' | 'sku' | 'type' | 'status' | 'createdAt' | 'updatedAt' }
  | { kind: 'attribute'; key: string };

/**
 * The operators a condition may use.
 *
 * `contains` and `startsWith` are patterns the **owner** builds, so a caller
 * never writes SQL `LIKE` syntax and the escaping rule has one home. Both match
 * case-insensitively, as the queries they replace already did.
 *
 * **Their value is matched literally.** `%`, `_` and the escape character are
 * characters, not wildcards: the owner escapes them before building the
 * pattern, so `contains "50%"` selects the products whose text carries the
 * three characters `5`, `0`, `%` and not every product with "50" followed by
 * anything. That is part of this shape rather than one provider's detail — a
 * caller passes the value as the operator's user typed it and never
 * pre-escapes, and any provider of {@link CatalogProductFilterPort} owes the
 * same semantics.
 */
export type CatalogProductFilterOperator =
  | 'eq'
  | 'ne'
  | 'in'
  | 'nin'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'startsWith'
  | 'isNull'
  | 'isNotNull';

export interface CatalogProductFilterCondition {
  kind: 'condition';
  field: CatalogProductFilterField;
  op: CatalogProductFilterOperator;
  /**
   * The comparison values. `in` / `nin` read all of them; a range is expressed
   * as two conditions under an `and` group; every other operator reads the
   * first; `isNull` and `isNotNull` read none.
   */
  values: readonly CatalogProductFilterValue[];
}

export interface CatalogProductFilterGroup {
  kind: 'group';
  op: 'and' | 'or';
  children: readonly CatalogProductFilter[];
}

/**
 * The two constants a compiler needs and an empty object cannot express.
 *
 * `all` constrains nothing; `none` can never be satisfied. They are named
 * rather than left to `{}`, because inside an `or` branch an empty predicate
 * collapses the branch instead of matching everything — a superset silently
 * becoming a subset, which is how a filter drops the rows it was meant to keep.
 *
 * Two interfaces rather than one with a two-value `kind`, so `kind` stays a
 * discriminant a translator can narrow the whole union on.
 */
export interface CatalogProductFilterAll {
  kind: 'all';
}
export interface CatalogProductFilterNone {
  kind: 'none';
}
export type CatalogProductFilterConstant = CatalogProductFilterAll | CatalogProductFilterNone;

export type CatalogProductFilter =
  | CatalogProductFilterCondition
  | CatalogProductFilterGroup
  | CatalogProductFilterAll
  | CatalogProductFilterNone;

/** One keyset page of the products a filter selects. */
export interface CatalogSellableProductQuery {
  /**
   * The only ids the query may consider — for a feed, the sales channel's
   * membership, resolved by the caller through the sanctioned bridge accessor
   * (Principle XII). Required, and an empty list selects nothing: this port has
   * no "every product in the platform" reading.
   */
  productIds: readonly string[];
  filter: CatalogProductFilter;
  /** Keyset cursor. Only ids strictly greater come back; `null` starts at the first. */
  afterId?: string | null;
  /** Page size. Defaults to 500, the size the feed pipeline already walks in. */
  limit?: number;
  /**
   * Feature 163 — where the products are sold: the feed's sales channel and
   * its language tag (resolved by `catalog` against the channel's own
   * languages; absent or unknown = the channel's default). When given, the
   * floor is **effective availability** there for the anonymous audience, now
   * (`isProductEffectivelyAvailable`: the scoped status at (channel, language),
   * the publication window and the channel's audience rule) instead of the
   * global `status` and audience columns — still not overridable by `filter`.
   */
  scope?: { channelId: string; languageTag?: string | null | undefined } | undefined;
}

/**
 * Container name: `catalogProductFilterPort`. Owner: `catalog`.
 *
 * **Sellable** is this module's floor and this module applies it: `status`
 * `active`, not archived, not soft-deleted, and **visible to
 * {@link ANONYMOUS_PRODUCT_AUDIENCE}** — `isProductVisibleTo`'s answer for a
 * caller with no session and no organisation, which is what a product feed's
 * reader is (issue #259). It is conjoined *with* the caller's filter here, so
 * no filter a caller can construct widens past it.
 *
 * The audience is fixed rather than a parameter because this port has one
 * consumer and that consumer is a feed: an operator ruled that a feed shows the
 * prices of the sales channel it is generated for and takes no organisation
 * into account, so there is no per-buyer reading of it to ask for. A caller
 * that needs another audience needs a different port, not a wider floor —
 * `visibility` said `public` alone until issue #259, and a `public` product
 * carrying a non-empty `allowed_organization_ids` went into a Google Shopping
 * feed for as long as that was the whole test.
 *
 * Rows come back as {@link CatalogProductRecord} in ascending id order, which
 * is what makes the cursor a keyset rather than an offset: a catalogue that
 * moves under a long walk cannot make the walk skip a row or repeat one.
 *
 * When `catalog` is off both methods fail closed. A feed assembled from a
 * catalogue the platform is refusing to serve is worse than a run that stops
 * and says why.
 *
 * Whether `catalog` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface CatalogProductFilterPort {
  listSellable(query: CatalogSellableProductQuery): Promise<CatalogProductRecord[]>;
  countSellable(query: Omit<CatalogSellableProductQuery, 'afterId' | 'limit'>): Promise<number>;
}

// ---------------------------------------------------------------------------
// Events offered to outbound webhooks
// ---------------------------------------------------------------------------
//
// The webhook delivery bridge serialises an event whole, so for these three
// **the event payload is the webhook payload** — a public, versioned contract.
// Each has a strict schema and `catalog` pushes exactly these names into
// `webhookEventRegistry`. Adding a field is a reviewed change here; removing or
// renaming one is a new `.v2` event offered beside the old.
//
// None of them carries an `organizationId`: a product belongs to the catalogue,
// not to an Organization. The delivery bridge therefore hands them to
// platform-wide subscriptions only — a subscription bound to one Organization
// never receives a product event. They carry identifiers and field names, never
// a value: a receiver that wants the product reads it through the API with the
// permissions of its own key.

const catalogWebhookEventEnvelopeShape = {
  eventId: z.string().min(1),
  occurredAt: isoDateTimeSchema,
};

/** The fixed names of the catalogue events offered to outbound webhooks. */
export const CATALOG_WEBHOOK_EVENTS = {
  PRODUCT_CREATED: 'product.created.v1',
  PRODUCT_UPDATED: 'product.updated.v1',
  PRODUCT_ARCHIVED: 'product.archived.v1',
} as const;

/** Payload of `product.created.v1` — a product row was created (also by duplication). */
export const ProductCreatedEventV1Schema = z
  .object({
    ...catalogWebhookEventEnvelopeShape,
    productId: uuidSchema,
    /** The SKU the product was created with. It is mutable afterwards; `productId` is the stable reference. */
    sku: z.string().min(1),
  })
  .strict();
export type ProductCreatedEventV1 = z.infer<typeof ProductCreatedEventV1Schema>;

/**
 * Payload of `product.updated.v1` — one per product write, also when a variant
 * of the product was created, changed or deleted (`changedFields` is then
 * `['variants']`).
 */
export const ProductUpdatedEventV1Schema = z
  .object({
    ...catalogWebhookEventEnvelopeShape,
    productId: uuidSchema,
    /**
     * The names of the product fields the write addressed — names only, never
     * values. An open list: a new product field adds a name. May be empty.
     */
    changedFields: z.array(z.string().min(1)),
  })
  .strict();
export type ProductUpdatedEventV1 = z.infer<typeof ProductUpdatedEventV1Schema>;

/**
 * Payload of `product.archived.v1` — the product was archived by the Archive action
 * (feature 163, FR-019; `POST …/products/:id/archive` or bulk `fields.archived`).
 * Emitted after the `product.updated.v1` `['archivedAt']` of the same action. A
 * status write never emits it: `inactive` is plain off.
 */
export const ProductArchivedEventV1Schema = z
  .object({
    ...catalogWebhookEventEnvelopeShape,
    productId: uuidSchema,
  })
  .strict();
export type ProductArchivedEventV1 = z.infer<typeof ProductArchivedEventV1Schema>;

/** The event types `catalog` offers to outbound webhooks, in the order they are offered. */
export const CATALOG_WEBHOOK_EVENT_TYPES = [
  CATALOG_WEBHOOK_EVENTS.PRODUCT_CREATED,
  CATALOG_WEBHOOK_EVENTS.PRODUCT_UPDATED,
  CATALOG_WEBHOOK_EVENTS.PRODUCT_ARCHIVED,
] as const;

/** The strict schema of each offered event's payload, by event type. */
export const CATALOG_WEBHOOK_EVENT_SCHEMAS = {
  [CATALOG_WEBHOOK_EVENTS.PRODUCT_CREATED]: ProductCreatedEventV1Schema,
  [CATALOG_WEBHOOK_EVENTS.PRODUCT_UPDATED]: ProductUpdatedEventV1Schema,
  [CATALOG_WEBHOOK_EVENTS.PRODUCT_ARCHIVED]: ProductArchivedEventV1Schema,
} as const;

/**
 * Container name: `catalogReturnableReadPort`. Owner: `catalog`.
 *
 * Whether any product of the shop may be returned (issue #905): one marked returnable itself or on
 * a sales channel, neither deleted nor archived. No product is until somebody marks it.
 *
 * **Owner off:** the seam fails closed.
 */
export interface CatalogReturnableReadPort {
  anyReturnable(): Promise<boolean>;
}
