// Settings module — feature 004 contract surface.
// Holds three logical sections in one file (matching the convention used by
// every other module in @endora-commerce/contracts):
//   (1) Setting value-type Zod registry.
//   (2) Module manifest schemas — the cross-module registration contract that
//       any backend module may use to declare its setting groups and settings
//       (see specs/004-settings-module/contracts/settings-004.contract.md, A).
//   (3) Admin HTTP request/response schemas (section C).

import { z } from 'zod';

// ---------------------------------------------------------------------------
// (1) Value types
// ---------------------------------------------------------------------------

export const SettingValueTypeSchema = z.enum([
  'string',
  'number',
  'boolean',
  'json',
  'string_list',
  'secret',
  // Feature 058 — references a saved credential configuration by its code,
  // constrained to one configuration type (see `configurationType` below).
  'credential_ref',
]);
export type SettingValueType = z.infer<typeof SettingValueTypeSchema>;

/**
 * Returns the Zod schema corresponding to a setting's declared `valueType`.
 * Callers supplying their own narrower schema to `SettingsService.get<T>()`
 * still get the looser per-type validation through this helper at write time.
 *
 * `secret` accepts a plain string on write (the backend encrypts before
 * persisting — feature 043 / FR-021); read endpoints never return it.
 */
export function valueSchemaForType(t: SettingValueType): z.ZodType<unknown> {
  switch (t) {
    case 'string':
      return z.string();
    case 'number':
      return z.number();
    case 'boolean':
      return z.boolean();
    case 'json':
      return z.unknown();
    case 'string_list':
      return z.array(z.string());
    case 'secret':
      return z.string();
    case 'credential_ref':
      // The stored value is a configuration code (or '' when not configured).
      return z.string();
  }
}

/** The longest key a reference setting's value may hold. */
export const REFERENCE_KEY_MAX_LENGTH = 200;
/** The most entries a reference `string_list` setting's value may hold. */
export const REFERENCE_LIST_MAX_ENTRIES = 50;

/**
 * A key as it is stored: what the operator chose, so never padded and never
 * blank. Whitespace around a key would make two spellings of one record.
 */
const referenceKeySchema = z
  .string()
  .max(REFERENCE_KEY_MAX_LENGTH)
  .refine((key) => key.trim() === key, { message: 'A key has no leading or trailing whitespace.' });

/**
 * An ordered list of distinct, non-empty keys. A duplicate is refused and named
 * at its own position, because the list is an order the operator chose and a
 * repeated key has no place in it.
 */
const referenceListSchema = z
  .array(referenceKeySchema.refine((key) => key !== '', { message: 'A key is not empty.' }))
  .max(REFERENCE_LIST_MAX_ENTRIES)
  .superRefine((keys, ctx) => {
    const seen = new Set<string>();
    keys.forEach((key, index) => {
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', path: [index], message: `Duplicate key "${key}".` });
      }
      seen.add(key);
    });
  });

/**
 * The write schema of one declared setting: {@link valueSchemaForType}, narrowed
 * for a **reference setting** — a `string` or `string_list` whose manifest
 * declares `referenceSource` (`specs/208-quote-line-editing/` Q-11, Q-17). Its
 * value names records of another module by their stable key: a `string` holds
 * one key of at most 200 characters (`''` = none), and a `string_list` an
 * ordered list of at most 50 distinct, non-empty keys. A key is never padded
 * with whitespace, nor whitespace only.
 */
export function valueSchemaForSetting(setting: {
  readonly valueType: SettingValueType;
  readonly referenceSource?: string | null;
}): z.ZodType<unknown> {
  if (setting.referenceSource) {
    if (setting.valueType === 'string') return referenceKeySchema;
    if (setting.valueType === 'string_list') return referenceListSchema;
  }
  return valueSchemaForType(setting.valueType);
}

/** `<module>.<kind>`, e.g. `catalog.attribute`. */
const referenceSourceRe = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

const isReferenceCarrier = (t: SettingValueType): boolean => t === 'string' || t === 'string_list';

// ---------------------------------------------------------------------------
// (2) Module manifest
// ---------------------------------------------------------------------------

const groupCodeRe = /^[a-z][a-z0-9_]{0,118}[a-z0-9]$/;
/**
 * Setting code shape. Exported because feature 073's module activation block
 * (`ModuleActivationSchema` in `modules.ts`) declares the code of an ordinary
 * Setting row and must validate it identically.
 */
export const settingCodeRe = /^[a-z][a-z0-9_][a-z0-9_.]*[a-z0-9]$/;
const moduleCodeRe = /^[a-z][a-z0-9_]{0,118}[a-z0-9]$/;

export const GroupManifestEntrySchema = z.object({
  code: z.string().regex(groupCodeRe),
  name: z.string().min(1).max(200),
  /**
   * Sales-channel scope by `sales_channels.code`. Omit (or empty) to mean
   * "applies to all channels" (R-5 / FR-004).
   */
  salesChannelCodes: z.array(z.string()).optional(),
  /**
   * Reserved for the built-in `general` group only — other modules MUST NOT
   * set this to `true`. The reconciler refuses such manifests at boot.
   */
  isSystemProtected: z.boolean().optional(),
});
export type GroupManifestEntry = z.infer<typeof GroupManifestEntrySchema>;

/**
 * The declared default of every surface flag, pinned by `SettingManifestEntrySchema`, and so the
 * value a flag is judged by wherever it is unknown (maintainer review of `specs/209-quote-led-crm/`,
 * 2026-12-12): a surface conditioned on `equals: false` behaves as before the flag existed, and one
 * conditioned on `equals: true` stays hidden until the flag is known to be on.
 */
export const SURFACE_FLAG_DEFAULT = false;

export const SettingManifestEntrySchema = z
  .object({
    code: z.string().regex(settingCodeRe),
    name: z.string().min(1).max(200),
    description: z.string().max(2000).optional(),
    /** Defaults to `'general'` when omitted. */
    groupCode: z.string().optional(),
    valueType: SettingValueTypeSchema,
    defaultValue: z.unknown(),
    /**
     * Stored `default_value`s this manifest's current `defaultValue`
     * supersedes (feature 078, D-95.3).
     *
     * `ManifestReconciler` refuses a `defaultValue` change as breaking, because
     * a silent default change alters behaviour for every deployment that never
     * overrode it. Declaring the prior value is how a module says which change
     * is intended and bounded: a stored default equal to one of these is
     * updated to the new one at boot, and anything else still throws
     * `BreakingChangeRejected`. Same shape, and the same self-healing argument,
     * as the sanctioned `string` → `secret` valueType upgrade.
     */
    previousDefaultValues: z.array(z.unknown()).optional(),
    salesChannelCodes: z.array(z.string()).optional(),
    /**
     * Closed list of allowed values for a `string` setting. When present the
     * setting behaves like an enum: the admin renders a dropdown instead of a
     * free-text input and the backend rejects any value outside the list. Only
     * valid for `valueType: 'string'`; the `defaultValue` must be one of the
     * options.
     */
    enumOptions: z.array(z.string().min(1)).min(1).optional(),
    /**
     * Feature 058 — the configuration type a `credential_ref` setting is
     * constrained to (e.g. `'llm'`). REQUIRED when `valueType === 'credential_ref'`
     * and forbidden otherwise. The admin renders a picker of matching
     * configurations; the backend never interprets provider meaning.
     */
    configurationType: z.string().min(1).optional(),
    /**
     * `specs/208-quote-line-editing/` (Q-11, Q-17) — makes a `string` or
     * `string_list` setting a **reference setting**: its value names records of
     * another module by their stable key, and `referenceSource` names that
     * source as `<module>.<kind>` (e.g. `'catalog.attribute'`). A `string` holds
     * one key (`''` = none); a `string_list` an ordered list of distinct keys.
     * Only valid with those two value types. The admin edits the value through
     * the `settings.setting.input` zone, which the source module contributes
     * to; `settings` never reads meaning into the source.
     */
    referenceSource: z.string().regex(referenceSourceRe).max(64).optional(),
    /**
     * An opaque narrowing the source's control interprets (e.g.
     * `'single_select'`). Only valid together with `referenceSource`.
     */
    referenceFilter: z.string().min(1).max(64).optional(),
    /**
     * When true, the setting is registered and remains fully readable/writable
     * through its owning module's dedicated surface (e.g. the PWA settings
     * page), but is excluded from the generic admin Settings screen so it is
     * managed in exactly one place. A group whose settings are all hidden does
     * not appear in the generic Settings list at all.
     */
    hidden: z.boolean().optional(),
    /**
     * When true, the generic admin Settings screen edits the value in a
     * multi-line field and line breaks are stored exactly as typed. Only valid
     * for `valueType: 'string'` without `enumOptions`: it describes free text,
     * and a closed list is edited in a dropdown. Absent or `false` is the
     * single-line field every `string` setting had before the flag existed.
     */
    multiline: z.boolean().optional(),
    /**
     * A permission code the generic Settings routes require, **in addition to**
     * `settings:read`, to read this setting: `GET /api/v1/admin/settings/:code`
     * answers 403 without it, and the list leaves the setting out. Name a code
     * the owning module already enforces on its own surface for the same
     * setting. Nothing is inferred: absent, `settings:read` alone is enough.
     *
     * A code the permission catalogue does not know refuses the boot.
     */
    readPermission: z.string().min(1).optional(),
    /**
     * A permission code the generic Settings routes require, **in addition to**
     * `settings:write`, to change this setting: `PUT …/:code/value` and
     * `DELETE …/:code/values` answer 403 without it, and the list returns the
     * setting with `editable: false`. Reading it is decided by
     * {@link readPermission} alone. Absent, `settings:write` alone is enough.
     *
     * A code the permission catalogue does not know refuses the boot.
     */
    writePermission: z.string().min(1).optional(),
    /**
     * `specs/209-quote-led-crm/` R-11 — publish this setting's **global** value to every admin
     * session as a surface flag, so a nav entry, palette action, zone or record-tab contribution
     * can be shown or hidden by it (`whenSetting`). Booleans only. The value travels on the
     * authenticated presence payload (`AdminModulePresenceResponse.surfaceFlags`), so declare it
     * only for a setting every administrator may know the value of. A display rule only: the
     * routes behind a conditioned surface still enforce the setting themselves.
     *
     * Its `defaultValue` must be `false` ({@link SURFACE_FLAG_DEFAULT}): a session that does not
     * know the flag — no payload yet, a failed read, a backend that predates flags — judges a
     * condition on it by that default, so a surface flag names what an operator switches **on**.
     */
    surfaceFlag: z.boolean().optional(),
  })
  .refine((s) => s.valueType !== 'secret' || s.defaultValue === '', {
    message:
      "A 'secret' setting's defaultValue must be the empty string — manifests can never ship a real credential.",
    path: ['defaultValue'],
  })
  .refine((s) => s.enumOptions === undefined || s.valueType === 'string', {
    message: "enumOptions is only supported for valueType 'string'.",
    path: ['enumOptions'],
  })
  .refine((s) => (s.valueType === 'credential_ref') === (s.configurationType !== undefined), {
    message:
      "configurationType is required for valueType 'credential_ref' and forbidden otherwise.",
    path: ['configurationType'],
  })
  .refine((s) => s.referenceSource === undefined || isReferenceCarrier(s.valueType), {
    message: "referenceSource is only supported for valueType 'string' and 'string_list'.",
    path: ['referenceSource'],
  })
  .refine((s) => s.referenceFilter === undefined || s.referenceSource !== undefined, {
    message: 'referenceFilter is only supported together with referenceSource.',
    path: ['referenceFilter'],
  })
  .refine(
    (s) =>
      s.enumOptions === undefined ||
      (typeof s.defaultValue === 'string' && s.enumOptions.includes(s.defaultValue)),
    {
      message: 'An enum setting defaultValue must be one of its enumOptions.',
      path: ['defaultValue'],
    },
  )
  .refine((s) => s.multiline !== true || (s.valueType === 'string' && s.enumOptions === undefined), {
    message: "multiline is only supported for valueType 'string' without enumOptions.",
    path: ['multiline'],
  })
  .refine((s) => s.surfaceFlag !== true || s.valueType === 'boolean', {
    message: "surfaceFlag is only supported for valueType 'boolean'.",
    path: ['surfaceFlag'],
  })
  .refine((s) => s.surfaceFlag !== true || s.valueType !== 'boolean' || s.defaultValue === SURFACE_FLAG_DEFAULT, {
    message:
      'A surfaceFlag setting must declare defaultValue: false — a session that does not know the flag judges ' +
      'every whenSetting on it by that default.',
    path: ['defaultValue'],
  });
export type SettingManifestEntry = z.infer<typeof SettingManifestEntrySchema>;

export const ModuleSettingsManifestSchema = z.object({
  moduleCode: z.string().regex(moduleCodeRe),
  groups: z.array(GroupManifestEntrySchema).default([]),
  settings: z.array(SettingManifestEntrySchema).default([]),
});
export type ModuleSettingsManifest = z.infer<typeof ModuleSettingsManifestSchema>;

// ---------------------------------------------------------------------------
// Surface flags — `specs/209-quote-led-crm/` R-11
// ---------------------------------------------------------------------------

/**
 * The surface flags an admin session reads: setting code → global value, for the settings
 * declared `surfaceFlag: true` by a present module and only those. A flag the record lacks
 * (undeclared, owner absent, read failed) — or a session with no record at all (presence not
 * loaded or failed, a backend that predates flags) — reads as its declared default,
 * {@link SURFACE_FLAG_DEFAULT}, on the admin and in the palette alike.
 */
export const SurfaceFlagsSchema = z.record(z.string().regex(settingCodeRe), z.boolean());
export type SurfaceFlags = z.infer<typeof SurfaceFlagsSchema>;

/**
 * A condition on one surface flag — `whenSetting` on a nav entry, a palette action, a zone or
 * record-tab contribution. The surface is visible while the flag's value — its declared default,
 * `false`, when the flag is unknown — equals `equals`.
 */
export const SurfaceSettingConditionSchema = z
  .object({
    code: z.string().regex(settingCodeRe),
    equals: z.boolean(),
  })
  .strict();
export type SurfaceSettingCondition = z.infer<typeof SurfaceSettingConditionSchema>;

/** The part of a module manifest {@link declaredSurfaceFlags} reads. */
export interface SurfaceFlagManifestSource {
  readonly id: string;
  readonly settings?:
    | { readonly settings: readonly Pick<SettingManifestEntry, 'code' | 'valueType' | 'surfaceFlag'>[] }
    | undefined;
}

/** Every setting declared `surfaceFlag: true` (booleans only), as code → declaring module. */
export function declaredSurfaceFlags(
  manifests: readonly SurfaceFlagManifestSource[],
): ReadonlyMap<string, string> {
  const declared = new Map<string, string>();
  for (const manifest of manifests) {
    for (const setting of manifest.settings?.settings ?? []) {
      if (setting.surfaceFlag === true && setting.valueType === 'boolean') declared.set(setting.code, manifest.id);
    }
  }
  return declared;
}

/**
 * Does `condition` hold under `flags`? The flag's value is compared with `equals`; a flag `flags`
 * does not carry — or no `flags` at all — reads as {@link SURFACE_FLAG_DEFAULT}. `flags` is the
 * record the presence payload carries or a reader of it. The one predicate: the palette's server
 * filter (`admin_actions`) and the admin's `useSurfaceVisibility` both call it.
 */
export function surfaceConditionHolds(
  condition: SurfaceSettingCondition | null | undefined,
  flags: Readonly<SurfaceFlags> | ((code: string) => boolean | undefined) | null | undefined,
): boolean {
  if (condition == null) return true;
  return surfaceFlagValue(condition.code, flags) === condition.equals;
}

function surfaceFlagValue(
  code: string,
  flags: Readonly<SurfaceFlags> | ((code: string) => boolean | undefined) | null | undefined,
): boolean {
  if (flags == null) return SURFACE_FLAG_DEFAULT;
  if (typeof flags === 'function') return flags(code) ?? SURFACE_FLAG_DEFAULT;
  return Object.prototype.hasOwnProperty.call(flags, code) ? (flags[code] ?? SURFACE_FLAG_DEFAULT) : SURFACE_FLAG_DEFAULT;
}

/**
 * The declared surface flags' current global values, read per call — the same reading the
 * module-presence payload serves the admin (`specs/209-quote-led-crm/` R-11). Registered by
 * `_lifecycle`. A flag whose read failed is left out (logged by the provider), so a condition
 * on it is judged by the flag's declared default.
 *
 * Container name: `surfaceFlagsReadPort`. Owner: `_lifecycle`.
 */
export interface SurfaceFlagsReadPort {
  read(): Promise<SurfaceFlags>;
}

/** One `whenSetting` written somewhere, and where — for the refusal's message. */
export interface SurfaceConditionUse {
  readonly code: string;
  /** Who wrote it: `<module> <surface kind> <id or route>`, or `<file>:<line>`. */
  readonly site: string;
}

export interface WhenSettingRefusal {
  readonly kind: 'whenSetting-undeclared';
  readonly code: string;
  readonly site: string;
  readonly message: string;
}

/**
 * Refuse a `whenSetting` naming a setting no manifest declares `surfaceFlag: true`. The payload
 * never carries such a flag, so the condition would be judged by the default for ever — the
 * surface always shown or never, whatever the setting says, silently; the composition refuses
 * it instead.
 */
export function refuseUndeclaredWhenSettings(
  uses: readonly SurfaceConditionUse[],
  declared: ReadonlySet<string> | ReadonlyMap<string, string>,
): WhenSettingRefusal[] {
  return uses
    .filter((use) => !declared.has(use.code))
    .map((use) => ({
      kind: 'whenSetting-undeclared' as const,
      code: use.code,
      site: use.site,
      message:
        `${use.site} is conditioned on the setting '${use.code}', which no module declares as a ` +
        'boolean with surfaceFlag: true; the payload never carries it, so the surface would follow its default ' +
        "(false) for ever. Declare the flag in " +
        "the owning module's settings manifest, or remove the condition.",
    }));
}

/**
 * Identity-with-validation helper for module authors. Modules export a single
 * constant with `defineModuleSettingsManifest({...})`; this gives them full
 * TypeScript inference and the reconciler can ingest the value directly.
 */
export function defineModuleSettingsManifest(
  m: ModuleSettingsManifest,
): ModuleSettingsManifest {
  return ModuleSettingsManifestSchema.parse(m);
}

// ---------------------------------------------------------------------------
// (3) Admin HTTP
// ---------------------------------------------------------------------------

export const SettingValueByChannelSchema = z.object({
  salesChannelId: z.uuid(),
  salesChannelCode: z.string(),
  value: z.unknown(),
  /**
   * Secret settings only (feature 043 / FR-021): `value` is redacted to
   * `null` on every read; `isSet` tells the UI whether a value exists.
   * Absent for non-secret settings.
   */
  isSet: z.boolean().optional(),
  updatedAt: z.iso.datetime(),
});

/**
 * Issue #930 — the module that declared a setting says that what is stored is
 * not what is in force, so the Settings screen does not show a setting as "on"
 * while it does nothing. `code` is a token the screen looks up in the owner's
 * bundle (`settingLabels.<setting code>.notice.<code>`); `message` is the
 * English sentence it falls back to.
 */
export const SettingNoticeSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  /** What the translated sentence interpolates, a sales channel's name say. */
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  /**
   * Issue #3898 — an admin screen the notice leads to, as a path inside the admin (`/orders/…`);
   * the Settings screen renders the sentence as a link to it. Never another origin.
   */
  href: z
    .string()
    .max(200)
    .regex(/^\/(?![/\\])/, 'an admin path')
    .optional(),
});
export type SettingNotice = z.infer<typeof SettingNoticeSchema>;

/**
 * Issue #349, E-349-1 — the module that declared a setting says what writing
 * `whenValue` would do, so the Settings screen asks before it saves that value:
 * switching `mfa.admin.totp_enforced` on signs out every administrator without
 * a second factor. `code` is a token the screen looks up in the owner's bundle
 * (`settingLabels.<setting code>.confirmation.<code>`), interpolated with
 * `params`; `message` is the English sentence it falls back to.
 */
export const SettingWriteConfirmationSchema = z.object({
  whenValue: z.unknown(),
  code: z.string().min(1),
  message: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export type SettingWriteConfirmation = z.infer<typeof SettingWriteConfirmationSchema>;

export const SettingDtoSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  valueType: SettingValueTypeSchema,
  ownerModule: z.string(),
  salesChannelCodes: z.array(z.string()),
  /**
   * Closed list of allowed values for an enum-style `string` setting (manifest
   * `enumOptions`). Empty/absent for ordinary free-text settings; when present
   * the admin renders a dropdown bound to these values.
   */
  enumOptions: z.array(z.string()).nullish(),
  /**
   * Feature 058 — for a `credential_ref` setting, the configuration type the
   * reference is constrained to (e.g. `'llm'`); the admin filters the config
   * picker by this. Null/absent for every other value type.
   */
  configurationType: z.string().nullish(),
  /**
   * `specs/208-quote-line-editing/` (Q-11, Q-17) — for a reference setting (a
   * `string` or `string_list` whose manifest declares it), the source its keys
   * name (e.g. `'catalog.attribute'`); the admin mounts the
   * `settings.setting.input` zone with it. Null/absent for every other setting.
   */
  referenceSource: z.string().nullish(),
  /** For a reference setting, the narrowing its source's control applies. Null/absent otherwise. */
  referenceFilter: z.string().nullish(),
  /**
   * `true` for a `string` setting its manifest declares `multiline`: the admin
   * renders a multi-line field and preserves line breaks. Absent or `false`
   * for every other setting, and absent from a backend that predates the flag.
   */
  multiline: z.boolean().optional(),
  /**
   * Manifest-declared default value (immutable; surfaces in `defaultValue`).
   */
  defaultValue: z.unknown(),
  /**
   * Platform-wide global override the admin has set, or `null` when the
   * admin has not customised it. Resolver chain when reading a value:
   *   per-channel SettingValue row → globalValue (when non-null) → defaultValue.
   * "All channels" admin writes update this field only and leave per-channel
   * rows untouched.
   */
  globalValue: z.unknown().nullable(),
  /**
   * Secret settings only (feature 043 / FR-021): `defaultValue` and
   * `globalValue` are redacted to `null` on every read; this flag tells the
   * UI whether a global override exists. Absent for non-secret settings.
   */
  globalValueIsSet: z.boolean().optional(),
  valuesByChannel: z.array(SettingValueByChannelSchema),
  /**
   * Server-computed effective version (= `max(setting.updatedAt,
   * max(values.updatedAt))`). Echo back as `expectedVersion` on PUT
   * /:code/value to detect concurrent edits — matches the ETag header
   * returned by the detail endpoint.
   */
  version: z.iso.datetime(),
  /**
   * Feature 073 — `false` when the owning module is not effectively present.
   * The value is still read (off is not uninstall: the stored configuration
   * survives), but every write against it is refused (FR-033). Classified per
   * setting rather than per group because the module's own activation control
   * stays writable while it is off, so a group-level filter would either hide
   * the control or render the whole group.
   */
  editable: z.boolean().optional(),
  /**
   * Feature 073 — this setting **is** its module's activation control: the
   * single exception that stays writable while the module is off, and the one
   * setting the ordinary write path refuses (the audited Command owns it).
   */
  activationControl: z.boolean().optional(),
  /**
   * The owning module's permission code the caller lacks to change this
   * setting (its manifest's `writePermission`). Present only then, and
   * `editable` is `false` with it; the Settings screen names the code so the
   * operator knows what to grant.
   */
  missingWritePermission: z.string().optional(),
  /**
   * Issue #930 — present only while the owning module says the stored value is
   * not in force (see {@link SettingNoticeSchema}). Absent otherwise.
   */
  notice: SettingNoticeSchema.optional(),
  /**
   * Issue #349, E-349-1 — present only while the owning module asks for a
   * confirmation before a write of `whenValue` (see
   * {@link SettingWriteConfirmationSchema}). Absent otherwise.
   */
  confirmation: SettingWriteConfirmationSchema.optional(),
});
export type SettingDto = z.infer<typeof SettingDtoSchema>;

export const SettingGroupDtoSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  /**
   * The name the owning module declares, sent only while an operator's own `name` stands in its
   * place (issue #3869). Then `name` is shown as it is, in every language. Renaming the group to
   * this name gives the module's names back.
   */
  declaredName: z.string().optional(),
  isSystemProtected: z.boolean(),
  ownerModule: z.string(),
  salesChannelCodes: z.array(z.string()),
  settings: z.array(SettingDtoSchema),
});
export type SettingGroupDto = z.infer<typeof SettingGroupDtoSchema>;

export const SettingsListResponseSchema = z.object({
  groups: z.array(SettingGroupDtoSchema),
});
export type SettingsListResponse = z.infer<typeof SettingsListResponseSchema>;

/**
 * A setting group without its settings — the reply to `POST
 * /api/v1/admin/settings/groups` and `PATCH /api/v1/admin/settings/groups/:code`
 * (issue #599).
 */
export const SettingGroupSummaryDtoSchema = SettingGroupDtoSchema.omit({ settings: true });
export type SettingGroupSummaryDto = z.infer<typeof SettingGroupSummaryDtoSchema>;

/** One row of `GET /api/v1/admin/settings/groups`: the group, how many settings it holds, and when it last changed. */
export const SettingGroupRowDtoSchema = SettingGroupSummaryDtoSchema.extend({
  settingCount: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export type SettingGroupRowDto = z.infer<typeof SettingGroupRowDtoSchema>;

/** `GET /api/v1/admin/settings/groups` — every group, without its settings (issue #599). */
export const SettingGroupRowsResponseSchema = z.object({
  groups: z.array(SettingGroupRowDtoSchema),
});
export type SettingGroupRowsResponse = z.infer<typeof SettingGroupRowsResponseSchema>;

export const SettingsListQuerySchema = z.object({
  groupCode: z.string().optional(),
});

export const SetValueAllRequestSchema = z.object({
  scope: z.literal('all'),
  value: z.unknown(),
});

export const SetValueSubsetRequestSchema = z.object({
  scope: z.literal('subset'),
  salesChannelCodes: z.array(z.string()).min(1),
  value: z.unknown(),
});

export const SetValueRequestSchema = z.discriminatedUnion('scope', [
  SetValueAllRequestSchema,
  SetValueSubsetRequestSchema,
]);
export type SetValueRequest = z.infer<typeof SetValueRequestSchema>;

export const ResetValueQuerySchema = z.object({
  /** Comma-separated list; omit to reset for every channel. */
  salesChannelCodes: z.string().optional(),
});

export const GroupCreateRequestSchema = z.object({
  code: z.string().regex(groupCodeRe),
  name: z.string().min(1).max(200),
  salesChannelCodes: z.array(z.string()).optional(),
});

export const GroupUpdateRequestSchema = z.object({
  /** Empty gives a module's group its own names back (issue #3869); an operator's group refuses it. */
  name: z.string().trim().max(200).optional(),
  salesChannelCodes: z.array(z.string()).optional(),
});

export const SettingDetailResponseSchema = SettingDtoSchema;
export type SettingDetailResponse = z.infer<typeof SettingDetailResponseSchema>;

// ---------------------------------------------------------------------------
// (4) Storefront shop-information surface
// ---------------------------------------------------------------------------

/**
 * Public shop / company contact information resolved for the active sales
 * channel. Backs the storefront footer, the 404 "need help?" block and the
 * contact form. Every text field is a string; an unset (or not-yet-registered)
 * setting resolves to an empty string (`logoUrl` to `null`, `socialProfiles`
 * to `[]`) so the storefront can decide what to render. The contact-form recipient list is intentionally omitted — it is
 * an internal routing concern, not public information.
 */
export const ShopInfoSchema = z.object({
  name: z.string(),
  address: z.string(),
  contactEmail: z.string(),
  supportEmail: z.string(),
  phone: z.string(),
  /**
   * The public URL of the asset `shop.logo_asset_id` names, or `null` while it
   * is unset or unresolvable (feature 163, FR-035).
   */
  logoUrl: z.string().nullable(),
  /** `shop.social_profiles` — `https:` URLs only, for `sameAs` (feature 163, FR-035). */
  socialProfiles: z.array(z.string()),
});
export type ShopInfo = z.infer<typeof ShopInfoSchema>;

export const ShopInfoResponseSchema = z.object({ data: ShopInfoSchema });
export type ShopInfoResponse = z.infer<typeof ShopInfoResponseSchema>;

// ---------------------------------------------------------------------------
// (5) Cache administration (maintenance)
// ---------------------------------------------------------------------------

/**
 * A clearable cache namespace surfaced in the admin "Clear cache" page. `key`
 * is the stable identifier the client sends back to clear it; `label` and
 * `description` are human-readable (English defaults — the admin localises via
 * the `settings.cache.namespace.<key>.*` i18n keys).
 */
export const CacheNamespaceDtoSchema = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string(),
});
export type CacheNamespaceDto = z.infer<typeof CacheNamespaceDtoSchema>;

export const CacheNamespacesResponseSchema = z.object({
  data: z.array(CacheNamespaceDtoSchema),
  /** False when no Redis cache is wired (clearing is a no-op). */
  cacheEnabled: z.boolean(),
});
export type CacheNamespacesResponse = z.infer<typeof CacheNamespacesResponseSchema>;

export const ClearCacheRequestSchema = z.object({
  /** Namespace keys to clear, or the literal `"all"` for every namespace. */
  namespaces: z.union([z.literal('all'), z.array(z.string()).min(1)]),
});
export type ClearCacheRequest = z.infer<typeof ClearCacheRequestSchema>;

export const ClearedCacheNamespaceSchema = z.object({
  key: z.string(),
  deletedKeysCount: z.number().int().nonnegative(),
});

export const ClearCacheResultSchema = z.object({
  data: z.object({
    cleared: z.array(ClearedCacheNamespaceSchema),
    totalDeletedKeys: z.number().int().nonnegative(),
  }),
});
export type ClearCacheResult = z.infer<typeof ClearCacheResultSchema>;

// ---------------------------------------------------------------------------
// (6) Storefront home-page configuration
// ---------------------------------------------------------------------------

/**
 * Resolved storefront home-page configuration for the active sales channel.
 * `cmsPageSlug` is the CMS page slug an operator chose as the home page, or
 * null when none is configured (the storefront then renders its built-in
 * landing page).
 */
export const HomepageConfigSchema = z.object({
  cmsPageSlug: z.string().nullable(),
});
export type HomepageConfig = z.infer<typeof HomepageConfigSchema>;

export const HomepageConfigResponseSchema = z.object({ data: HomepageConfigSchema });
export type HomepageConfigResponse = z.infer<typeof HomepageConfigResponseSchema>;

// ---------------------------------------------------------------------------
// Time-zone names, and the reporting time zone (owner decisions 2026-10-27, #465)
// ---------------------------------------------------------------------------

/**
 * The reporting time zone: the calendar in which a report counts a day, a
 * month or any other range of days. A setting of the `analytics` module, so
 * that no single reporting module owns it — Projects and CRM analytics read
 * it (#474). An IANA name; default `UTC`. Read it through
 * {@link ReportingTimeZonePort}, never by code: `analytics` can be switched
 * off, and a reader then counts in `UTC`.
 */
export const ANALYTICS_REPORTING_TIME_ZONE_SETTING = 'analytics.reporting_time_zone';

/**
 * Container name: `reportingTimeZonePort`. Owner: `analytics`. Gated — a
 * reader decides `analytics`' presence first and counts in `UTC` without it
 * (a `degrades-without` edge).
 */
export interface ReportingTimeZonePort {
  /** `analytics.reporting_time_zone`, platform-wide. */
  timeZone(): Promise<string>;
}

let knownTimeZones: Set<string> | null = null;

/**
 * Whether `value` is a time zone the runtime knows — an IANA name from
 * `Intl.supportedValuesOf('timeZone')`, or `UTC`. A time-zone setting is held
 * to this on write, because a zone the runtime does not know makes every
 * calendar computation in it throw.
 */
export function isIanaTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value === 'UTC') return true;
  knownTimeZones ??= new Set(Intl.supportedValuesOf('timeZone'));
  return knownTimeZones.has(value);
}

// ---------------------------------------------------------------------------
// --- ports -----------------------------------------------------------------
//
// The in-process **write** surface `settings` publishes (feature 075, Phase P).
//
// The read side is deliberately absent: `settingsReadPort` is a *kernel* port
// (`src/kernel/settings/settings.service.ts`), because every module reads its
// own settings and the kernel applies the channel-scope rules. Only the write
// path crosses a module boundary, and it does so from six modules — the four
// payment gateways, `search` and `transactional_emails` — each of which hosts
// an admin screen over settings it owns.
// ---------------------------------------------------------------------------

/** Who made a settings write, for the audit entry. */
export interface SettingsAdminAuditContext {
  actorAdminUserId: string | null;
  requestId?: string | null;
}

/**
 * What a write did. `affectedChannelIds` is what the caller re-reads, and
 * `newVersion` is the optimistic-lock token for the next write.
 *
 * `setting` is deliberately **not** here. The service returns the `Setting`
 * entity on it, no cross-module caller reads it, and publishing an ORM row
 * would be exactly the substitution this feature exists to remove.
 */
export interface SettingsSetValueResult {
  affectedChannelIds: string[];
  newVersion: string;
}

/** What a per-channel reset did: the channels whose own value it removed. */
export interface SettingsResetValuesResult {
  resetChannelIds: string[];
  newVersion: string;
}

/**
 * Container name: `settingsAdminService`. Owner: `settings`.
 *
 * Two writes, and the difference between them is the whole channel-scoping
 * story (Constitution XII): a value set for all channels and a value set for a
 * named subset are different operations with different audit entries, not one
 * operation with an optional argument.
 *
 * `expectedVersion` is `null` for a first write and the previous
 * `newVersion` afterwards; a mismatch is a 409, on this side of the port.
 *
 * When `settings` is off the write fails closed. There is no degrade to
 * design: a configuration screen that reported success while storing nothing
 * is worse than one that refuses.
 *
 * Whether `settings` has an off state at all is its manifest's `activation` to
 * say, not this line's: a module declaring `nonDeactivatable` never enters one.
 */
export interface SettingsAdminPort {
  setValueForAllChannels(
    code: string,
    rawValue: unknown,
    expectedVersion: string | null,
    actor: SettingsAdminAuditContext,
  ): Promise<SettingsSetValueResult>;
  setValueForSubset(
    code: string,
    channelCodes: string[],
    rawValue: unknown,
    expectedVersion: string | null,
    actor: SettingsAdminAuditContext,
  ): Promise<SettingsSetValueResult>;
  /**
   * Removes the named channels' own value, so they inherit the platform-wide
   * value again (issue #1588). The platform-wide value is never touched — that
   * is a different operation, and an empty subset is refused rather than read
   * as "all channels".
   */
  resetValuesForSubset(
    code: string,
    channelCodes: string[],
    actor: SettingsAdminAuditContext,
  ): Promise<SettingsResetValuesResult>;
}

// ---------------------------------------------------------------------------
// Write validation, contributed by the owning module (feature 078, D-95.2)
// ---------------------------------------------------------------------------

/**
 * The division of labour, and it is the whole reason this seam exists:
 *
 * > `settings` answers "what would every channel's value be after this write".
 * > The module that declared the setting answers "is that legal".
 *
 * `settings` owns three-tier resolution (per-channel row → `globalValue` →
 * manifest `defaultValue`) and must keep owning it — a validator that
 * re-derived it would drift from it. The owning module owns the semantics, and
 * `settings` must never learn them.
 */
export interface SettingWriteChannelProjection {
  readonly salesChannelId: string;
  readonly salesChannelCode: string;
  readonly salesChannelName: string;
  /** This channel's effective value **after** the proposed write would commit. */
  readonly value: unknown;
}

export interface SettingWriteValidationInput {
  readonly code: string;
  /** The module that declared the setting. */
  readonly ownerModuleId: string;
  /**
   * The value the write proposes, after the type and option checks and before
   * it is stored.
   *
   * It travels beside the projection because the projection can leave it out
   * entirely: a platform-wide write reaches no channel that carries a row of
   * its own, so when every channel does, the proposed value is no channel's
   * post-write value — and a rule about the value itself, a size limit for
   * one, would never see what is about to be stored. A rule about how
   * channels' values relate reads the projection; a rule about the value reads
   * this.
   */
  readonly proposedValue: unknown;
  /**
   * Every value the setting holds **before** the write: the platform-wide
   * value in force (the stored global value, else the manifest default) and
   * each channel's own row. A rule about what a write newly introduces — an
   * asset id the caller may not see (issue #544) — reads this, so re-saving a
   * value already stored is not judged as adding it. `settings` always sends
   * it; absent reads as "nothing is stored".
   */
  readonly currentValues?: readonly unknown[];
  /** Every sales channel in the platform, active or not, with its post-write value. */
  readonly projection: readonly SettingWriteChannelProjection[];
  /** Channel ids the write targets; empty for a platform-wide (`scope: 'all'`) write. */
  readonly targetedChannelIds: readonly string[];
  /**
   * The write's own transaction, handed **only** to a validator that declares
   * `transactional: true`: a MikroORM `EntityManager`, typed `unknown` here because contracts take
   * no ORM dependency. Such a validator runs inside the Command that stores the value, so a
   * transaction-scoped lock it takes on `em` (`pg_advisory_xact_lock`) is held until the value
   * commits, and its reads see what the write sees (`specs/213-url-redirects/` T136, review N6:
   * `url_redirects.case_sensitive` against a concurrent rule save). Absent for every other
   * validator, which runs before the Command and reads on its own.
   */
  readonly em?: unknown;
}

export interface SettingWriteValidator {
  /** The module contributing the validator — used for the presence filter. */
  readonly contributorModuleId: string;
  /**
   * Exact setting codes this validator answers for. No wildcards, deliberately:
   * a prefix or glob makes it impossible to tell from the registry which module
   * answers for a given code, which is the question the presence filter and
   * every future debugging session ask.
   */
  readonly codes: readonly string[];
  /**
   * Opt in to running inside the write's transaction (`SettingWriteValidationInput.em`). Leave it
   * unset unless the rule needs a lock held until the value commits: a transactional validator
   * holds the write's transaction and its connection for as long as it runs, so one that resolves
   * a host or reads on another connection must not set it. Unset, the validator runs before the
   * Command, as it always has.
   */
  readonly transactional?: boolean;
  /** Throws an `HttpError` to refuse. Resolving is acceptance. */
  validate(input: SettingWriteValidationInput): Promise<void>;
}

// ---------------------------------------------------------------------------
// Read notices, contributed by the owning module (issue #930)
// ---------------------------------------------------------------------------

export interface SettingNoticeInput {
  readonly code: string;
  /** The module that declared the setting. */
  readonly ownerModuleId: string;
  /**
   * The platform-wide value in force before any per-channel row: the stored
   * global value, else the manifest default. `null` for a `secret` setting,
   * whose value never leaves `settings`.
   */
  readonly value: unknown;
  /** The reader's language, for a name the notice carries in `params`. */
  readonly language?: string;
}

export interface SettingNoticeProvider {
  /** The module contributing the provider — used for the presence filter. */
  readonly contributorModuleId: string;
  /** Exact setting codes, for the reason {@link SettingWriteValidator.codes} gives. */
  readonly codes: readonly string[];
  /** A notice to show beside the setting, or `null` when there is nothing to say. */
  notice(input: SettingNoticeInput): Promise<SettingNotice | null>;
  /**
   * Issue #349, E-349-1 — what to ask before a write, given the value in force
   * now, or `null` when there is nothing to ask. Optional: most providers only
   * comment on what is stored.
   */
  confirmation?(input: SettingNoticeInput): Promise<SettingWriteConfirmation | null>;
}

/**
 * Container name: `settingNoticeRegistry`. Owner: `settings`. A contribution
 * seam like {@link SettingWriteValidatorRegistryPort}: pushed into once from a
 * boot hook, and filtered by contributor presence.
 */
export interface SettingNoticeRegistryPort {
  register(provider: SettingNoticeProvider): void;
  /** Providers for `code`, filtered by contributor presence. */
  forCode(code: string): readonly SettingNoticeProvider[];
  /** The first notice a present provider gives for the setting, or `null`. */
  noticeFor(input: SettingNoticeInput): Promise<SettingNotice | null>;
  /** The first write confirmation a present provider gives for the setting, or `null`. */
  confirmationFor(input: SettingNoticeInput): Promise<SettingWriteConfirmation | null>;
}

/**
 * The payload `settings` emits as `settings.value_changed`, after a value
 * write or reset has committed. In-process and best-effort, like every
 * EventBus event.
 */
export interface SettingsValueChangedPayload {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly settingCode: string;
  /** Channels whose own row the write set or reset; empty for a platform-wide write. */
  readonly salesChannelIds: readonly string[];
  /** Whether the platform-wide value was set or reset. */
  readonly globalValueUpdated: boolean;
  readonly valueType: string;
  /**
   * Issue #349, E-349-1 — the administrator who made the write, and the id of
   * the session they made it from, so a consequence that ends other sessions
   * can spare that one. `null` / absent for a write with no administrator
   * behind it (a boot reconciler, a seed).
   */
  readonly actorAdminUserId?: string | null;
  readonly actorSessionId?: string | null;
}

/** What re-encrypting one store did. */
export interface SecretReencryptionOutcome {
  /** The id of the key the values are under now. */
  readonly keyId: string;
  readonly counts: { readonly reencrypted: number; readonly alreadyCurrent: number; readonly unreadable: number };
  /** One line per value no configured key opens: where it is stored and why, never the value. */
  readonly unreadable: readonly string[];
}

/** Values a module keeps encrypted under `SETTINGS_SECRET_ENCRYPTION_KEY`, outside the settings. */
export interface SecretReencryptionStore {
  readonly contributorModuleId: string;
  /** What is stored, as a plural noun for the command's report, in English. */
  readonly subject: string;
  /**
   * Re-encrypts every value that is not under the current key, reading those under a previous one. A value
   * no configured key opens is counted and left as stored. With `dryRun` it writes nothing.
   */
  reencrypt(options: { readonly dryRun: boolean; readonly batchSize: number }): Promise<SecretReencryptionOutcome>;
}

/**
 * Container name: `secretReencryptionRegistry`. Owner: `settings`. A contribution seam like
 * {@link SettingWriteValidatorRegistryPort}: pushed into once from a boot hook. `settings
 * reencrypt-secrets` re-encrypts every store whose module is present, after the secret settings.
 */
export interface SecretReencryptionRegistryPort {
  register(store: SecretReencryptionStore): void;
}

/**
 * Container name: `secretReencryptionCommand`. Owner: `settings`. The body of `settings
 * reencrypt-secrets`, for a module whose own command of that name stands in for it (issue #3721).
 */
export interface SecretReencryptionCommandPort {
  /** Takes the command's arguments, prints its report and answers its exit code. */
  run(context: {
    readonly argv: readonly string[];
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
  }): Promise<number>;
}

/**
 * Container name: `settingWriteValidatorRegistry`. Owner: `settings`.
 *
 * An ordinary registration rather than a gated port, because it is a
 * contribution seam: a module pushes a validator into it once, from a boot
 * hook, and reads nothing back.
 */
export interface SettingWriteValidatorRegistryPort {
  register(validator: SettingWriteValidator): void;
  /** Validators for `code`, filtered by contributor presence. */
  forCode(code: string): readonly SettingWriteValidator[];
}
