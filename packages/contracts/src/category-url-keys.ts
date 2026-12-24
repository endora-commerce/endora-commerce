import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import { normaliseUrlKey } from './product-url-keys.js';
import { storefrontPagePath, type ChannelUrlFacts } from './storefront-language-path.js';

/**
 * Feature 214 (`specs/214-category-url-keys/`, issue #2670) — category URL keys at Global
 * (`categories.slug`), Channel and Channel × language, the one seam a category address is composed
 * by, and the admin, resolve and port shapes that carry them.
 *
 * The effective key of a category at (channel, language) is its Channel × language key, else its
 * Channel key, else its Global key. A key text names at most one live category: among Global keys
 * everywhere, among a channel's keys on that channel, and never another category's Global key
 * (research R-3). Categories, products, CMS pages and blog posts live under different first path
 * segments, so no key is checked against another entity's (FR-006).
 *
 * Kept apart from `catalog.ts` so the category URL-key work edits its own file; like
 * `product-url-keys.ts` it imports nothing from the catalogue contracts.
 */

// --- Key grammar ---------------------------------------------------------------

/** The longest category URL key (`varchar(160)`, the width of `categories.slug`). */
export const CATEGORY_URL_KEY_MAX = 160;

/** The key grammar shared by the Global, Channel and Channel × language keys (FR-003, I-4). */
export const categoryUrlKeySchema = z
  .string()
  .min(1)
  .max(CATEGORY_URL_KEY_MAX)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be kebab-case');
export type CategoryUrlKey = z.infer<typeof categoryUrlKeySchema>;

/** NFC, then lower case — what every category key writer does before {@link categoryUrlKeySchema}. */
export function normaliseCategoryUrlKey(raw: string): string {
  return normaliseUrlKey(raw);
}

/** The most `channelUrlKeys` entries one admin create or update carries (channels × (languages + 1)). */
export const CATEGORY_CHANNEL_URL_KEYS_MAX = 2000;
/** The most keys one `confirmRedirectShadows` list names (ruling OQ-4a). */
export const CATEGORY_CONFIRM_REDIRECT_SHADOWS_MAX = 200;
/** The most new keys one integration call reserves; the rest are `limit_reached`. */
export const CATEGORY_URL_KEYS_PER_RUN_MAX = 1000;

const languageCodeSchema = z.string().min(1).max(16);

/** `{ inherit: true }` — the write encoding's "remove the own key". */
const inheritKeySchema = z.object({ inherit: z.literal(true) }).strict();

/**
 * One own key at a scope, as the admin create and update send it (`channelUrlKeys`).
 * `languageCode` absent or `null` = the Channel key; `key` `{ inherit: true }` removes the own key;
 * `null` is refused — a key is never null.
 */
export const categoryChannelUrlKeyWriteSchema = z
  .object({
    channelId: uuidSchema,
    languageCode: languageCodeSchema.nullable().optional(),
    key: z.union([categoryUrlKeySchema, inheritKeySchema]),
  })
  .strict();
export type CategoryChannelUrlKeyWrite = z.infer<typeof categoryChannelUrlKeyWriteSchema>;

/** The `channelUrlKeys` list of the admin create and update request. */
export const categoryChannelUrlKeysSchema = z.array(categoryChannelUrlKeyWriteSchema).max(CATEGORY_CHANNEL_URL_KEYS_MAX);

/**
 * Ruling OQ-4a — the normalised keys whose shadowing of a URL redirects rule the operator confirmed
 * (`409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` asked first).
 */
export const categoryConfirmRedirectShadowsSchema = z.array(categoryUrlKeySchema).max(CATEGORY_CONFIRM_REDIRECT_SHADOWS_MAX);

// --- The URL seam (storefront-api §1) ------------------------------------------------

/**
 * The unprefixed category path, `/c/<encoded key>`, which the storefront localises. **A consumer's
 * way to link a category**: `categoryLogicalPath(node.urlKey)` for a tree node (`CategoryNode`) or a
 * product detail's `categories[]` entry — the reads carry the key, not a path. With
 * {@link categoryPath}, **the only places a category URL is composed.**
 */
export function categoryLogicalPath(key: string): string {
  return `/c/${encodeURIComponent(key)}`;
}

export interface CategoryPathInput {
  /** The effective key at (channel, language). */
  key: string;
  /** The content language the URL is for — already resolved against the channel. */
  languageCode: string;
  /** The channel's URL-language facts: its languages, default and prefix setting. */
  channel: ChannelUrlFacts;
}

/** The category path under the language's prefix — canonical, alternates, redirect targets, sitemaps. */
export function categoryPath(input: CategoryPathInput): string {
  return storefrontPagePath({
    path: categoryLogicalPath(input.key),
    languageCode: input.languageCode,
    channel: input.channel,
  });
}

// --- Public resolve — GET /api/v1/catalog/categories/resolve/:key (storefront-api §2) ----

/**
 * The category page's own URLs, ready-made by catalog with {@link categoryPath}: the canonical at
 * the request's (channel, language), one alternate per channel language, and `x-default` — the
 * logical path of the effective key at the channel's default language.
 */
export const categoryPagePathsSchema = z.object({
  canonical: z.string(),
  alternates: z.array(z.object({ languageCode: languageCodeSchema, path: z.string() })),
  xDefault: z.string(),
});
export type CategoryPagePaths = z.infer<typeof categoryPagePathsSchema>;

export const categoryKeyResolutionSchema = z.discriminatedUnion('kind', [
  /** `key` is the effective key at (channel, language); `globalKey` narrows the listing. */
  z.object({
    kind: z.literal('category'),
    categoryId: uuidSchema,
    key: z.string(),
    globalKey: z.string(),
    paths: categoryPagePathsSchema,
  }),
  /**
   * `permanent: true` — another current key of the category at (C, L), a case variant of one, or a
   * spelling the upgrade respelled (308); `false` — the effective key of another channel language
   * (307, the mapping depends on key data that can change hands).
   */
  z.object({
    kind: z.literal('redirect'),
    key: z.string(),
    languageCode: languageCodeSchema,
    path: z.string(),
    permanent: z.boolean(),
  }),
]);
export type CategoryKeyResolution = z.infer<typeof categoryKeyResolutionSchema>;

// --- Admin read — GET /api/v1/admin/catalog/categories/:id/url-keys (admin-api §2) ---------

export const categoryUrlKeySourceSchema = z.enum(['channel_language', 'channel', 'global']);
export type CategoryUrlKeySource = z.infer<typeof categoryUrlKeySourceSchema>;

/** Why the upgrade changed a slug (research R-8). */
export const categoryUpgradeRenameReasonSchema = z.enum(['grammar', 'duplicate', 'grammar_and_duplicate']);
export type CategoryUpgradeRenameReason = z.infer<typeof categoryUpgradeRenameReasonSchema>;

/** One row of `category_upgrade_slug_renames` for the category (ruling OQ-1, OQ-5). */
export const categoryUpgradeRenameSchema = z.object({
  /** The record row; addresses `POST …/former-spellings/:renameId/disable` and its `…/disable/undo`. */
  id: uuidSchema,
  oldSlug: z.string(),
  newSlug: z.string(),
  renamedAt: isoDateTimeSchema,
  reason: categoryUpgradeRenameReasonSchema,
  /** Review S1 — the storefront's order between this category and another holder was undefined. */
  tie: z.boolean(),
  /**
   * The other category of a tie, which the category panel names (coordinator ruling Q1,
   * 2026-12-21; US3 scenario 4). `category` is that category as it is now — its names and Global
   * key — and `null` once it was deleted. The field is `null` when `tie` is false or the record
   * predates the ruling; additive, so a response without it still parses.
   */
  tieWith: z
    .object({
      categoryId: uuidSchema,
      category: z.object({ name: z.record(z.string(), z.string()), slug: z.string() }).nullable(),
    })
    .nullable()
    .optional(),
  /** The old spelling answers a 308 to this category (research R-21). */
  legacyRedirect: z.boolean(),
  /**
   * Where the old spelling leads now: one entry per sales channel, at that channel's default
   * language (delta review F4); empty when `legacyRedirect` is false.
   */
  legacyRedirectPaths: z.array(z.object({ channelId: uuidSchema, languageCode: languageCodeSchema, path: z.string() })),
  /**
   * FR-030 — when an operator switched the old spelling's redirect off; `null` while it redirects,
   * and for a spelling the upgrade itself left without one. Additive, so a response without it
   * still parses.
   */
  legacyRedirectDisabledAt: isoDateTimeSchema.nullable().optional(),
  /**
   * FR-030 — the switch-off can be undone (`POST …/former-spellings/:renameId/disable/undo`): the
   * row keeps the disable's revert record. `false` while it redirects, once undone, and for a
   * spelling the upgrade itself left without a redirect. Additive, like the field above.
   */
  legacyRedirectUndoable: z.boolean().optional(),
});
export type CategoryUpgradeRename = z.infer<typeof categoryUpgradeRenameSchema>;

export const categoryUrlKeysResponseSchema = z.object({
  data: z.object({
    /** `categories.slug` — the Global key. */
    globalKey: z.string(),
    /** The own Channel (`languageCode: null`) and Channel × language keys. */
    channelKeys: z.array(
      z.object({
        channelId: uuidSchema,
        languageCode: languageCodeSchema.nullable(),
        key: z.string(),
        /** `false`: the channel no longer offers that language ("No longer applies"); the row still reserves its key. */
        applies: z.boolean(),
      }),
    ),
    /** Every sales channel (by code) × each of its languages (channel order). */
    effective: z.array(
      z.object({
        channelId: uuidSchema,
        channelCode: z.string(),
        languageCode: languageCodeSchema,
        key: z.string(),
        source: categoryUrlKeySourceSchema,
        /** {@link categoryPath} at this (channel, language). */
        path: z.string(),
      }),
    ),
    /** Ruling OQ-1 — what the upgrade changed on this category; usually empty. */
    upgradeRenames: z.array(categoryUpgradeRenameSchema),
  }),
});
export type CategoryUrlKeysResponse = z.infer<typeof categoryUrlKeysResponseSchema>;

// --- Admin write — POST …/categories/:id/former-spellings/:renameId/disable/undo (FR-030) ---

/**
 * The undo of a former spelling's switch-off, in the shape of the other admin undo routes
 * (`bulkOperationUndoResponseSchema`): the undo state, how many rows it restored, and the rows it
 * left alone. The route answers `409 VERSION_CONFLICT` instead of a body that restored nothing, so
 * a `200` carries `reverted: 1` and no conflict.
 */
export const categoryFormerSpellingUndoResponseSchema = z.object({
  data: z.object({
    undoStatus: z.enum(['none', 'reverted', 'partially_reverted']),
    reverted: z.number().int().nonnegative(),
    conflicts: z.array(z.object({ recordId: z.string(), reason: z.string() })),
  }),
});
export type CategoryFormerSpellingUndoResponse = z.infer<typeof categoryFormerSpellingUndoResponseSchema>;

// --- Refusal details (admin-api §3) ----------------------------------------------------

/**
 * One conflict: where the key is held. `channelId` `null` = the holder's Global key;
 * `languageCode` `null` = a Channel key or the Global key. Categories have no admin visibility
 * restriction, so the holder is always named.
 */
export const categoryUrlKeyConflictSchema = z.object({
  channelId: uuidSchema.nullable(),
  languageCode: languageCodeSchema.nullable(),
  key: z.string(),
  heldByCategoryId: uuidSchema,
  heldByCategoryName: z.string(),
});
export type CategoryUrlKeyConflict = z.infer<typeof categoryUrlKeyConflictSchema>;

/** `409 CATEGORY_SLUG_TAKEN` details — `slug` kept for clients written before feature 214. */
export const categorySlugTakenDetailsSchema = z.object({
  slug: z.string(),
  conflicts: z.array(categoryUrlKeyConflictSchema),
});
export type CategorySlugTakenDetails = z.infer<typeof categorySlugTakenDetailsSchema>;

/** `409 CATEGORY_URL_KEY_TAKEN` details. */
export const categoryUrlKeyTakenDetailsSchema = z.object({
  conflicts: z.array(categoryUrlKeyConflictSchema),
});
export type CategoryUrlKeyTakenDetails = z.infer<typeof categoryUrlKeyTakenDetailsSchema>;

/** spec 213's `url_redirect_rules.applies` values. */
export const redirectRuleAppliesSchema = z.enum(['always', 'if_not_found']);
export type RedirectRuleApplies = z.infer<typeof redirectRuleAppliesSchema>;

/**
 * `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` details (ruling OQ-4a): each address the write would
 * make live that is the exact source of an enabled URL redirects rule. No rule target or name.
 * `channelCode` names the channel to the operator: one path can be shadowed on several channels.
 *
 * `applies` is the rule's own value. An `always` rule still gives way to the category on a channel
 * closed to anonymous visitors, or when its target is not public (spec 213's lazy tier); catalog
 * cannot see the second case, so a consumer states that exception rather than promising a redirect.
 */
export const categoryUrlKeyShadowsRedirectDetailsSchema = z.object({
  shadows: z.array(
    z.object({
      channelId: uuidSchema,
      channelCode: z.string(),
      languageCode: languageCodeSchema.nullable(),
      key: z.string(),
      path: z.string(),
      ruleId: uuidSchema,
      applies: redirectRuleAppliesSchema,
    }),
  ),
});
export type CategoryUrlKeyShadowsRedirectDetails = z.infer<typeof categoryUrlKeyShadowsRedirectDetailsSchema>;

// --- Port and import write (ports-and-events §2, §3) -------------------------------------

/**
 * One key write by an integration (`catalogCategoryCommandPort.setUrlKeys`, the categories file).
 * `channelId` `null` = the Global key (`key` must then be non-null); `key` `null` = inherit
 * (remove the own key).
 */
export interface CategoryUrlKeyWrite {
  channelId: string | null;
  languageCode: string | null;
  key: string | null;
}

const outcomeAddress = { channelId: uuidSchema.nullable(), languageCode: languageCodeSchema.nullable() };

/** Per key write of {@link CategoryUrlKeyWrite}: written, or not written with the reason. */
export const categoryUrlKeyWriteOutcomeSchema = z.union([
  z.object({
    ...outcomeAddress,
    key: z.string().nullable(),
    written: z.literal(true),
    /** Ruling OQ-4a — present only while url_redirects is present and the address is a rule's source. */
    warnings: z
      .array(z.object({ kind: z.literal('shadows_redirect'), ruleId: uuidSchema, applies: redirectRuleAppliesSchema }))
      .optional(),
  }),
  z.object({
    ...outcomeAddress,
    key: z.string(),
    written: z.literal(false),
    issue: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('current'), heldByCategoryId: uuidSchema }),
      z.object({ kind: z.literal('limit_reached') }),
    ]),
  }),
]);
export type CategoryUrlKeyWriteOutcome = z.infer<typeof categoryUrlKeyWriteOutcomeSchema>;

/**
 * Whether a stored slug names this category: by its Global key, or by a slug the 0.117.0 upgrade
 * replaced (issue #3087). A former slug is outside the key grammar, so it is never another
 * category's Global key.
 */
export function categoryHasSlug(
  category: { readonly slug: string; readonly formerSlugs?: readonly string[] | undefined },
  slug: string,
): boolean {
  return category.slug === slug || (category.formerSlugs?.includes(slug) ?? false);
}
