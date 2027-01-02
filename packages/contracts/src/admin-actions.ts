// Module-Contributed Admin Actions — feature 020 contract surface.
//
// Modules declare zero-or-more actions inline in their manifest's
// `actions` field. Each action becomes a row in the platform's
// command-palette Actions group at install time. This file defines:
//
//   1. The closed allowlist of icon names a module may reference (kept
//      small on purpose — adding a new icon is a one-line PR reviewed
//      alongside the action that needs it).
//   2. The Zod schema for a single declared action.
//   3. The `actions` array shape attached to ModuleManifestSchema, with
//      a `superRefine` rejecting duplicate ids within a single module.
//   4. The HTTP query and response envelope for
//      `GET /api/v1/admin/admin-actions`.
//
// Permission codes are NOT format-constrained — the codebase uses a mix
// of colon (`catalog:write`) and dot (`cms.write`) notation; this
// feature passes whatever the module declares verbatim to the existing
// hasPermission() check (research §R8).

import { z } from 'zod';
import { SurfaceSettingConditionSchema } from './settings.js';

// ---------------------------------------------------------------------------
// Closed allowlist of icon names. Each entry corresponds 1:1 to a
// lucide-react component name. The admin shell maps strings to
// components in admin/src/lib/admin-actions/icon-map.ts.
// ---------------------------------------------------------------------------

export const KnownIconNameSchema = z.enum([
  // generic
  'Plus',
  'Sparkles',
  'Settings',
  'Search',
  'Boxes',
  'Layers',
  'Menu',
  // create / write
  'PlusCircle',
  'PlusSquare',
  'FilePlus',
  'FolderPlus',
  // import / upload
  'Upload',
  'FileUp',
  'CloudUpload',
  // export / download
  'Download',
  'FileDown',
  // documents
  'FileText',
  'BookOpen',
  // syndication
  'Rss',
  // commerce
  'Package',
  'Tag',
  'ShoppingCart',
  'Receipt',
  // Feature 076 (D-83 item 8) — `payment_methods`' landing action. The same
  // icon the sidebar already renders for `/payment-methods`.
  'CreditCard',
  // people
  'Users',
  'UserPlus',
  // workflows
  'Inbox',
  'ListChecks',
  'ClipboardList',
  // media
  'Image',
  'Video',
  // navigation
  'LayoutDashboard',
  'PanelLeft',
  // security
  'KeyRound',
  // Feature 091 (Phase 4, batch four) — `admin_roles`' sidebar entry and
  // palette action, which became module declarations and therefore have to name
  // their icon rather than import it. The allowlist is what a nav entry's
  // `icon` is validated against too, so the glyph `AppShell.tsx` rendered by
  // hand joins it here instead of the entry silently changing to a name that
  // happened to be on the list.
  'ShieldCheck',
  // Feature 080 (D-163.1) — the six icons the dashboard's recent-activity
  // renderings used before they became manifest declarations. They were
  // lucide imports inside `admin/src/modules/home/activity-render.ts`, which
  // is the hand-maintained table that ruling retires; a declared icon has to
  // come from this allowlist like every other, so they join it here.
  'Edit',
  'Archive',
  'Box',
  'Truck',
  'CircleDollarSign',
  'Activity',
  // Feature 091 (Phase 4, batch two) — `analytics`' sidebar entry, which became
  // a module declaration and therefore has to name its icon rather than import
  // it. The allowlist is what a nav entry's `icon` is validated against too, so
  // the glyph `AppShell.tsx` rendered by hand joins it here instead of the
  // entry silently changing to a name that happened to be on the list.
  'LineChart',
  // Feature 091 (Phase 4, batch six) — `pwa`' sidebar entry, which became a
  // module declaration and therefore has to name its icon rather than import
  // it. Same rule as the two entries above and the same reason for adding a
  // name rather than reusing one: the entry keeps the glyph `AppShell.tsx`
  // drew for it, so nothing an operator sees moves with the declaration.
  'Smartphone',
  // Feature 091 (Phase 4, the plan's batch 6) — `webhooks`' and `comparisons`'
  // sidebar entries and palette actions, for the same reason: the two glyphs
  // `AppShell.tsx` imported from `lucide-react` by hand have to be nameable now
  // that the declarations are the modules' own. `api_keys` needed nothing —
  // `KeyRound` is already above, because `credentials`' row renders it too.
  //
  // The batch numbers collide and the members do not: !1214 shipped `pwa` as
  // "batch six" while `plan.md`'s batch 6 is this set. Both entries stand.
  'Webhook',
  'Scale',
  // Feature 092 (`specs/092-pimcore-pim-sync/`) — `pim_pimcore`'s sidebar entry.
  // The glyph `pim_ergonode`'s hand-written NAV row already renders for the
  // connector directly above it; a module declaration has to name its icon
  // rather than import it, so the name joins the allowlist here instead of the
  // entry degrading to one that happens to be on it already.
  'PlugZap',
  // Feature 091 (Phase 4, the plan's batch 7) — `promotions`' two sidebar
  // entries and its two palette rows, which become module declarations here and
  // therefore have to name their icon rather than import it. Both rows drew the
  // same glyph by hand in `AppShell.tsx`, so one name keeps both exactly as they
  // were; the alternative is the entry degrading to a name that happens to be on
  // the list already. `payment_methods`, `customer_accounts` and `product_feeds`
  // need nothing — `CreditCard`, `Users` and `Rss` are all above, each added by
  // an earlier palette action of that same module.
  'PercentDiamond',
  // Feature 091 (Phase 4, batch 8) — `megamenu`'s sidebar entry, which becomes a
  // module declaration here and therefore has to name its icon rather than
  // import it. `AppShell.tsx` drew `Newspaper` for it by hand, beside the four
  // `/cms/*` rows and the three `/blog/*` ones; keeping the glyph means adding
  // the name, and the alternative is the entry silently degrading to a name that
  // happens to be on the list. The batch's other five need nothing — `Search`,
  // `Receipt`, `Truck`, `CreditCard` and `Package` are all above.
  'Newspaper',
  // Feature 091 (Phase 4, batch 10) — `dictionaries`' two sidebar entries and
  // the two palette actions that replace its hand-written *Navigate* rows, and
  // `settings`' cache row. All three glyphs were imported into `AppShell.tsx`
  // from `lucide-react` by hand; a module declaration has to name its icon
  // rather than import it, so the names join the allowlist here instead of the
  // entries degrading to names that happen to be on it already. The batch's
  // other rows need nothing — `Languages` covers `/dictionary`, `ListChecks` is
  // already above for `catalog`'s bulk-operations row, and `Settings` and
  // `KeyRound` have been there since the first palette actions of the two
  // modules that render them.
  'Languages',
  'Eraser',
  // Feature 091 (Phase 4, batch 13) — four of `inventory`'s five sidebar
  // entries. `AppShell.tsx` imported all four from `lucide-react` by hand
  // (`Warehouse as WarehouseIcon`, `TrendingDown`, `Bell as BellOutline`,
  // `PackageOpen`), and a module declaration has to *name* its icon rather than
  // import it, so the names join the allowlist here instead of four rows
  // silently degrading to names that happen to be on it already — which for
  // this batch would have been four operator-visible glyph changes bought for
  // nothing. The batch's other rows need nothing: `Box` covers the stock
  // roster, `CircleDollarSign` `/price-lists`, and `PlugZap` `/pim-ergonode` —
  // `pim_pimcore` added that last one for the row directly below it.
  'Warehouse',
  'TrendingDown',
  'Bell',
  'PackageOpen',
  // Feature 091 (Phase 4, batch 14) — `organizations`' sidebar entry and the
  // palette action that replaces its hand-written *Navigate* row, and
  // `sales_channels`' sidebar entry and the palette action that replaces its
  // row. `AppShell.tsx` imported both glyphs from `lucide-react` by hand, and a
  // module declaration has to *name* its icon rather than import it, so the
  // names join the allowlist here instead of four declarations degrading to
  // names that happen to be on it already — which would be two operator-visible
  // glyph changes bought for nothing. `customers`' two rows and its two
  // existing actions need nothing: `Users` has been above since the first
  // palette actions of that module.
  'Building2',
  'Store',
  // Feature 091 (Phase 4, batch 15) — `orders`' three sidebar entries.
  // `AppShell.tsx` imported the glyph from `lucide-react` by hand, and a module
  // declaration has to *name* its icon rather than import it, so the name joins
  // the allowlist here instead of three declarations degrading to one that
  // happens to be on it already — `ShoppingCart`, which this module's own
  // `open-orders` action names, is a different glyph the sidebar has never
  // rendered. The batch's other seven rows need nothing: `Package`, `Boxes`,
  // `Tag` and `FileText` cover `catalog`'s five, and `ListChecks` — the
  // bulk-operations glyph — has been above since feature 020.
  'ClipboardCheck',
  // `specs/143-crm-sales-opportunities/` (US22, §CAL-A) — `crm`'s Calendar
  // sidebar entry and palette action. The list held no calendar glyph — the
  // nearest were `ClipboardList` and `ListChecks` — so the name joins it here
  // instead of the entry borrowing one that happens to be on it already.
  'CalendarDays',
  // `specs/224-crm-stalled-opportunities/` — `crm`'s *Stalled opportunities* palette action. The
  // list held no glyph for time standing still, so the name joins it rather than borrowing one.
  'Hourglass',
  // `specs/180-off-platform-complaints/` (US7) — `returns`' *Return and complaint
  // terms* palette action (contracts/settings-emails-events.md §8). The list held
  // no glyph for terms one accepts — `ClipboardCheck` is `orders`' — so the name
  // joins it here instead of the action borrowing another module's glyph.
  'FileCheck',
  // `specs/193-admin-form-extensions/` (FR-072, issue #2113) — `_lifecycle`'s
  // *Form extensions* sidebar entry and palette action. It drew `ClipboardList`,
  // the glyph `custom_fields`' *Form layout* draws, so two screens about one
  // form read as one; the puzzle piece names what this one lists — what modules
  // plug into each form — and no other entry draws it.
  'Puzzle',
  // `specs/213-url-redirects/` (research R-17) — `url_redirects`' palette actions and sidebar
  // entry. A redirect sends a visitor on to another address; no glyph on the list said that.
  'Signpost',
  // `specs/212-staff-announcements/` — `staff_announcements`' sidebar entries and
  // palette actions (contracts/admin-ui.md §2). No glyph on the list says
  // "announcement" — `Bell` is the notification centre's — so the name joins it.
  'Megaphone',
  // `specs/215-product-reviews/` (contracts/admin-surfaces.md §1) — `product_reviews`' sidebar entries
  // and palette actions: the star of a rating for the moderation queue, the flag of an abuse report
  // for the reported reviews. Neither glyph was on the list.
  'Star',
  'Flag',
]);
export type KnownIconName = z.infer<typeof KnownIconNameSchema>;

// ---------------------------------------------------------------------------
// Field-level patterns
// ---------------------------------------------------------------------------

const actionIdRe = /^[a-z][a-z0-9-]*$/;
const translationKeyRe = /^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)*$/;
const adminRouteRe = /^\/[A-Za-z0-9/_-]*$/;
/** A registered admin API path, `:param` segments included — never the bare prefix. */
const entryApiRouteRe = /^\/api\/v1\/admin(\/[A-Za-z0-9_:.-]+)+$/;
/** One permission code an action names — capped at the `module_actions` column's historical 64. */
const permissionCodeSchema = z.string().min(1).max(64);

// ---------------------------------------------------------------------------
// Manifest-side action declaration
// ---------------------------------------------------------------------------

/**
 * Issue #3964 — who, by customer reach, is offered an action. One value today:
 * `'all-customers'`, an action offered only to an administrator who sees every
 * customer (their scope is not limited to some organizations), for a screen
 * whose routes refuse everybody else. The set is closed for authors; a host
 * meeting a value it does not know (a module newer than the host) leaves that
 * action out — see {@link ModuleActionsManifestSchema}.
 */
export const MODULE_ACTION_AUDIENCES = ['all-customers'] as const;
export const ModuleActionAudienceSchema = z.enum(MODULE_ACTION_AUDIENCES);
export type ModuleActionAudience = z.infer<typeof ModuleActionAudienceSchema>;

export const ModuleActionSchema = z.object({
  id: z
    .string()
    .min(2)
    .max(64)
    .regex(actionIdRe, 'Action id must be lowercase slug (letters, digits, dashes; leading letter)'),
  labelKey: z.string().min(1).max(255).regex(translationKeyRe, 'Translation key must be dot-separated camelCase namespaces'),
  descriptionKey: z
    .string()
    .min(1)
    .max(255)
    .regex(translationKeyRe, 'Translation key must be dot-separated camelCase namespaces')
    .optional(),
  icon: KnownIconNameSchema,
  targetRoute: z
    .string()
    .min(2)
    .max(255)
    .regex(adminRouteRe, 'Admin route must be a leading-slash ASCII path'),
  /**
   * Who is offered the action: one permission code, or a non-empty list of
   * codes **any one of which** suffices (issue #3451 — an entry two codes open,
   * either alone, which two actions would show twice to a role holding both).
   * Absent means ungated. An empty list is refused, so it can never read as
   * "no gate". The codebase mixes colon and dot notation; both are accepted by
   * design.
   *
   * A reader meets either shape: normalise with `[value].flat()`.
   */
  requiredPermission: z
    .union([permissionCodeSchema, z.array(permissionCodeSchema).min(1)])
    .optional(),
  /**
   * Issue #1088 — the admin API route the target screen **opens on**, the
   * request whose gate decides whether the screen renders at all. Declared only
   * where the SPA placement does not name it: the outbox is a tab of
   * `/platform/command-hooks`, and its entry request is
   * `GET /api/v1/admin/command-outbox`. Nothing reads it at runtime —
   * `check:action-route-permissions` compares `requiredPermission` against this
   * route instead of reconstructing one from `targetRoute`, and reports a
   * declaration no registration answers. The method follows the target: GET,
   * or the write verbs for a `/new` create form.
   */
  entryApiRoute: z
    .string()
    .max(255)
    .regex(entryApiRouteRe, 'Entry API route must be a path under /api/v1/admin/')
    .optional(),
  /**
   * Search words matched in **every** admin language. English, like every
   * other default a manifest carries; a word an operator types in their own
   * language belongs under {@link keywordsKey}, not here.
   */
  keywords: z.array(z.string().trim().min(1).max(64)).max(10).default([]),
  /**
   * Issue #560 — a bundle key, relative to the module's namespace exactly as
   * `labelKey` is, whose value is a comma-separated list of the search words
   * an operator types **in that language** (`parseBundleKeywords`). The server
   * resolves it in the requested language and serves it alongside `keywords`,
   * so the palette finds `nowe poświadczenie` for a Polish admin without a
   * Polish word standing in the manifest.
   */
  keywordsKey: z
    .string()
    .min(1)
    .max(255)
    .regex(translationKeyRe, 'Translation key must be dot-separated camelCase namespaces')
    .optional(),
  weight: z.number().int().min(0).max(9999).default(100),
  /**
   * `specs/209-quote-led-crm/` R-11 — offer the action only while the surface flag `code` equals
   * `equals` (a boolean setting declared `surfaceFlag: true`; unknown, it reads as its declared
   * default, `false`). A display rule: the target route enforces the setting itself.
   */
  whenSetting: SurfaceSettingConditionSchema.optional(),
  /**
   * Issue #3964 — offer the action only to an administrator whose customer
   * reach is not restricted (`'all-customers'`). Absent, the action is offered
   * by permission alone. A display rule that hides an entry and protects
   * nothing: the target route has to refuse such an administrator on its own.
   * The palette leaves the action out when the reach cannot be read.
   */
  audience: ModuleActionAudienceSchema.optional(),
});
export type ModuleAction = z.infer<typeof ModuleActionSchema>;

/**
 * Read the value of an action's `keywordsKey` bundle entry: a comma-separated
 * list, each word trimmed, empty entries dropped. One reader, shared by the
 * server that serves the words and the test that holds every bundle to it.
 */
export function parseBundleKeywords(value: string): string[] {
  return value
    .split(',')
    .map((word) => word.trim())
    .filter((word) => word.length > 0);
}

/**
 * Issue #3964 — an action whose `audience` this host does not know is left out
 * before the array is validated, so a module newer than the host boots with
 * that one entry missing from the palette rather than failing its manifest. An
 * action's own schema ({@link ModuleActionSchema}) and the `ModuleAction` type
 * still refuse the value, which is what an author meets.
 */
function withoutUnknownAudiences(actions: unknown): unknown {
  if (!Array.isArray(actions)) return actions;
  return actions.filter((action: unknown) => {
    if (typeof action !== 'object' || action === null || !('audience' in action)) return true;
    const audience = (action as { audience?: unknown }).audience;
    return audience === undefined || ModuleActionAudienceSchema.safeParse(audience).success;
  });
}

/**
 * Top-level `actions` array on a module's manifest. Enforces
 * within-module id uniqueness — duplicates fail the install with a
 * clear, indexed error rather than silently dropping one (FR-005).
 * An action with an `audience` this host does not know is left out
 * (issue #3964, {@link withoutUnknownAudiences}).
 */
export const ModuleActionsManifestSchema = z.preprocess(
  withoutUnknownAudiences,
  z
    .array(ModuleActionSchema)
    .max(50, 'A single module cannot declare more than 50 actions')
    .superRefine((actions, ctx) => {
      const seen = new Map<string, number>();
      for (let i = 0; i < actions.length; i++) {
        const action = actions[i];
        if (!action) continue;
        const id = action.id;
        const prev = seen.get(id);
        if (prev !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [i, 'id'],
            message: `Duplicate action id "${id}" — first seen at index ${prev}`,
          });
        } else {
          seen.set(id, i);
        }
      }
    }),
);
export type ModuleActionsManifest = z.infer<typeof ModuleActionsManifestSchema>;

// ---------------------------------------------------------------------------
// HTTP — GET /api/v1/admin/admin-actions
// ---------------------------------------------------------------------------

// Any translation language by form (spec 206, WP-6); whether it is **enabled**
// is the route's runtime check, the rule the bundle route applies (feature 019,
// spec 206 B-1).

import { TranslationLanguageSchema } from './platform-language.js';

export const GetAdminActionsQuerySchema = z.object({
  language: TranslationLanguageSchema,
});
export type GetAdminActionsQuery = z.infer<typeof GetAdminActionsQuerySchema>;

/**
 * Per-row view returned by the endpoint. Labels and descriptions are
 * already resolved into the requested language by the server; the
 * admin renders them verbatim. `keywords` is the manifest's list followed
 * by the words its `keywordsKey` resolves to in the requested language
 * (issue #560), de-duplicated — the admin applies its own
 * diacritic-insensitive normalize at filter time.
 */
export const AdminActionViewSchema = z.object({
  moduleId: z.string(),
  actionId: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  icon: KnownIconNameSchema,
  targetRoute: z.string(),
  keywords: z.array(z.string()),
  weight: z.number().int(),
});
export type AdminActionView = z.infer<typeof AdminActionViewSchema>;

export const GetAdminActionsResponseSchema = z.object({
  data: z.array(AdminActionViewSchema),
  meta: z.object({
    language: TranslationLanguageSchema,
    total: z.number().int().nonnegative(),
    /** MAX(version) across the visible rows; 0 when `data` is empty. */
    registryVersion: z.number().int().nonnegative(),
  }),
});
export type GetAdminActionsResponse = z.infer<typeof GetAdminActionsResponseSchema>;
