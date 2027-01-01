/**
 * Resolving a setting's name, its description and its group's heading.
 *
 * The Settings screen is generic: it lists every setting every module declares,
 * and the API sends the strings each manifest declared — English, whatever the
 * administrator's language. A module's own bundle is the place its translated
 * copy already lives, so the screen looks there first, by convention:
 *
 *   settingLabels.<setting code>.name
 *   settingLabels.<setting code>.description   (never from another language, #1522)
 *   settingLabels.<setting code>.options.<option value>
 *   settingGroups.<group code>.name          (not for a group an operator renamed, #3869)
 *
 * The code is embedded whole, dots included, so `seo.default_robots` is read
 * from `settingLabels.seo.default_robots.name`. The declared string is the last
 * resort, which makes this opt-in per key: a module that ships none of these
 * keys renders exactly as it did before.
 *
 * The namespace is known up front and is not scanned for. The bundle endpoint
 * serves a module's bundle under its manifest id, and `ownerModule` is the
 * `moduleCode` of the settings block that declared the row — the same id for
 * every module that declares a setting. Reading only that namespace is also
 * what stops one module renaming another's setting. An owner that is not a
 * module (`manual`, for a group an operator created) has no namespace, finds
 * nothing and keeps its stored name.
 *
 * `resolve` is called directly rather than through `useTranslation`'s `t`: a
 * missing key here is the ordinary case and not a defect, and `t` reports every
 * miss on the development console.
 */
import { useMemo } from 'react';
import { resolve, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { Bundle, TranslationLanguage } from '@endora-commerce/admin-kit/i18n';

/** `settingLabels.<setting code>.name` */
export function settingNameKey(settingCode: string): string {
  return `settingLabels.${settingCode}.name`;
}

/** `settingLabels.<setting code>.description` */
export function settingDescriptionKey(settingCode: string): string {
  return `settingLabels.${settingCode}.description`;
}

/** `settingLabels.<setting code>.options.<option value>` — issue #1479 (UX audit SHELL-02). */
export function settingOptionKey(settingCode: string, optionValue: string): string {
  return `settingLabels.${settingCode}.options.${optionValue}`;
}

/** `settingLabels.<setting code>.notice.<notice code>` — issue #930. */
export function settingNoticeKey(settingCode: string, noticeCode: string): string {
  return `settingLabels.${settingCode}.notice.${noticeCode}`;
}

/** `settingLabels.<setting code>.confirmation.<confirmation code>` — issue #349, E-349-1. */
export function settingConfirmationKey(settingCode: string, confirmationCode: string): string {
  return `settingLabels.${settingCode}.confirmation.${confirmationCode}`;
}

/** `settingLabels.<setting code>.confirmed.<confirmation code>` — said after an accepted save. */
export function settingConfirmedKey(settingCode: string, confirmationCode: string): string {
  return `settingLabels.${settingCode}.confirmed.${confirmationCode}`;
}

/** `settingGroups.<group code>.name` */
export function settingGroupNameKey(groupCode: string): string {
  return `settingGroups.${groupCode}.name`;
}

/** What the translation provider holds for the current administrator. */
export interface SettingLabelSource {
  readonly language: TranslationLanguage;
  readonly bundle: Bundle;
  readonly fallbackBundle?: Bundle | undefined;
}

/** The fields of a setting row the resolver reads. */
export interface LabelledSetting {
  readonly code: string;
  readonly ownerModule: string;
  readonly name: string;
  readonly description?: string | null | undefined;
}

/** The fields of a setting group the resolver reads. */
export interface LabelledSettingGroup {
  readonly code: string;
  readonly ownerModule: string;
  readonly name: string;
  /** The module's declared name, present while `name` is one an operator gave (issue #3869). */
  readonly declaredName?: string | undefined;
}

/** The owner's copy for `key`: the requested language, then English, or `null`. */
function fromOwnerBundle(
  ownerModule: string,
  key: string,
  source: SettingLabelSource,
  params?: Record<string, string | number>,
): string | null {
  const result = resolve({
    scope: ownerModule,
    key,
    language: source.language,
    bundle: source.bundle,
    ...(source.fallbackBundle !== undefined ? { fallbackBundle: source.fallbackBundle } : {}),
    ...(params !== undefined ? { params } : {}),
  });
  return result.outcome === 'placeholder' ? null : result.value;
}

export function resolveSettingName(setting: LabelledSetting, source: SettingLabelSource): string {
  return fromOwnerBundle(setting.ownerModule, settingNameKey(setting.code), source) ?? setting.name;
}

/**
 * The description in the administrator's language, or `null`.
 *
 * Issue #1522 (UX audit SHELL-23) — unlike the name, a description never falls
 * back to another language. A name is needed to find and operate the row, so a
 * missing Polish name still shows the English one; a description is a hint,
 * and an English paragraph under a Polish label is noise. So for a language
 * other than English only the owner's bundle in that language counts. In
 * English the owner's bundle comes first, then the manifest's declared
 * sentence, which is English by construction. `check:bundle-pairing` is what
 * reports a Polish key the owner forgot.
 */
export function resolveSettingDescription(
  setting: LabelledSetting,
  source: SettingLabelSource,
): string | null {
  const result = resolve({
    scope: setting.ownerModule,
    key: settingDescriptionKey(setting.code),
    language: source.language,
    bundle: source.bundle,
  });
  if (result.outcome !== 'placeholder') return result.value;
  return source.language === DESCRIPTION_SOURCE_LANGUAGE ? (setting.description ?? null) : null;
}

/** The language a manifest declares its settings' strings in. */
const DESCRIPTION_SOURCE_LANGUAGE: TranslationLanguage = 'en';

/**
 * Issue #1479 (UX audit SHELL-02) — an enum setting's option in the
 * administrator's language. An option the owner's bundles do not name is shown
 * as its value — the rule `defineEnumLabels` (issue #1434) fixes for every
 * enum in the admin: an ugly code is true, a missing-key placeholder is
 * neither. A static map does not fit here, because the options arrive from
 * whichever manifest declared the setting, so the owner's bundle is the map.
 */
export function resolveSettingOption(
  setting: LabelledSetting,
  optionValue: string,
  source: SettingLabelSource,
): string {
  return fromOwnerBundle(setting.ownerModule, settingOptionKey(setting.code, optionValue), source) ?? optionValue;
}

/**
 * Issue #930 — the owning module's notice that the stored value is not in
 * force, in the administrator's language, else the API's English sentence.
 * `null` when the read carried no notice.
 */
export function resolveSettingNotice(
  setting: LabelledSetting & { readonly notice?:
      | { code: string; message: string; params?: Record<string, string | number> | undefined }
      | undefined },
  source: SettingLabelSource,
): string | null {
  if (!setting.notice) return null;
  return (
    fromOwnerBundle(
      setting.ownerModule,
      settingNoticeKey(setting.code, setting.notice.code),
      source,
      setting.notice.params,
    ) ??
    setting.notice.message
  );
}

/**
 * Issue #349, E-349-1 — the owning module's question before a write, in the
 * administrator's language with the read's `params`, else the API's English
 * sentence. `null` when the read carried no confirmation.
 */
export function resolveSettingConfirmation(
  setting: LabelledSetting & {
    readonly confirmation?:
      | { code: string; message: string; params?: Record<string, string | number> | undefined }
      | undefined;
  },
  source: SettingLabelSource,
): string | null {
  if (!setting.confirmation) return null;
  return (
    fromOwnerBundle(
      setting.ownerModule,
      settingConfirmationKey(setting.code, setting.confirmation.code),
      source,
      setting.confirmation.params,
    ) ?? setting.confirmation.message
  );
}

/**
 * After a save whose confirmation was accepted: what is now happening, in the
 * owner's words and without a count. `null` when the owner's bundles say
 * nothing — there is no API fallback, so a module opts in by shipping the key.
 */
export function resolveSettingConfirmed(
  setting: LabelledSetting & { readonly confirmation?: { code: string } | undefined },
  source: SettingLabelSource,
): string | null {
  if (!setting.confirmation) return null;
  return fromOwnerBundle(
    setting.ownerModule,
    settingConfirmedKey(setting.code, setting.confirmation.code),
    source,
  );
}

export function resolveSettingGroupName(
  group: LabelledSettingGroup,
  source: SettingLabelSource,
): string {
  return group.declaredName === undefined ? resolveModuleGroupName(group, source) : group.name;
}

/** What the group is called without an operator's rename. */
export function resolveModuleGroupName(group: LabelledSettingGroup, source: SettingLabelSource): string {
  return (
    fromOwnerBundle(group.ownerModule, settingGroupNameKey(group.code), source) ?? group.declaredName ?? group.name
  );
}

export interface SettingLabels {
  settingName(setting: LabelledSetting): string;
  settingDescription(setting: LabelledSetting): string | null;
  settingOption(setting: LabelledSetting, optionValue: string): string;
  settingNotice(
    setting: LabelledSetting & { readonly notice?:
      | { code: string; message: string; params?: Record<string, string | number> | undefined }
      | undefined },
  ): string | null;
  settingConfirmation(
    setting: LabelledSetting & {
      readonly confirmation?:
        | { code: string; message: string; params?: Record<string, string | number> | undefined }
        | undefined;
    },
  ): string | null;
  settingConfirmed(
    setting: LabelledSetting & { readonly confirmation?: { code: string } | undefined },
  ): string | null;
  groupName(group: LabelledSettingGroup): string;
  moduleGroupName(group: LabelledSettingGroup): string;
}

/** The resolvers bound to the current administrator's language and bundles. */
export function useSettingLabels(): SettingLabels {
  const { language, bundle, fallbackBundle } = useTranslationContext();
  return useMemo<SettingLabels>(() => {
    const source: SettingLabelSource = { language, bundle, fallbackBundle };
    return {
      settingName: (setting) => resolveSettingName(setting, source),
      settingDescription: (setting) => resolveSettingDescription(setting, source),
      settingOption: (setting, optionValue) => resolveSettingOption(setting, optionValue, source),
      settingNotice: (setting) => resolveSettingNotice(setting, source),
      settingConfirmation: (setting) => resolveSettingConfirmation(setting, source),
      settingConfirmed: (setting) => resolveSettingConfirmed(setting, source),
      groupName: (group) => resolveSettingGroupName(group, source),
      moduleGroupName: (group) => resolveModuleGroupName(group, source),
    };
  }, [language, bundle, fallbackBundle]);
}
