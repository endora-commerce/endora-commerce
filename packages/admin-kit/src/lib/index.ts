/**
 * `@endora-commerce/admin-kit/lib` — The helpers an admin screen calls — the API client, the auth and module-presence
 * contexts, the permission predicate, the page-size preference, formatting and the one
 * `slugify`/fold owner.
 *
 * That sentence was written by Phase 1b and was **not true until P3**: the session cluster
 * stayed in `admin/src` and this barrel published none of it, which is a header describing a
 * package by what it was meant to hold. It holds it now.
 *
 * The membership is **derived, never designed**
 * (`specs/091-module-owned-admin-surfaces/contracts/admin-kit-surface.md` §1): every
 * `from '…'` specifier in the admin's module directories that resolves inside the admin
 * source root and outside the importing file's own module directory, plus the transitive
 * closure of those files, which is what has to live in one place for there to be one copy.
 *
 * The barrel is **explicit and holds no `export *`** (R2): a short published set reports
 * more findings than a complete one, and its obvious repair is to widen the barrel
 * silently. `check:admin-surface` refuses one and exits 2.
 *
 * Every binding here is the **only** copy in the process. `admin/src` keeps a re-export
 * shim at each old path, so a `@/…` specifier and this subpath name one module record —
 * proved by reference equality in `admin/test/kit/admin-kit-shims.test.ts`, not by a
 * structural comparison, which a second React context would pass.
 */
export { resolveIcon } from './admin-actions/icon-map.js';
export { preferredContentLanguage, useAdminName } from './admin-name.js';
export { pickLocalizedEntry } from './localized-entry.js';
export { ApiError, ApiNetworkError, apiBaseUrl, apiClient, getBlob, onUnauthorized, postMultipart, storefrontBaseUrl } from './api-client.js';
export type { BlobResponse } from './api-client.js';
export { toAbsoluteAssetUrl } from './asset-url.js';
export { AuthProvider, useAuth } from './auth.js';
export {
  useAdminPreference,
  useAdminPreferencesStatus,
  useListViewModePreference,
  usePageBuilderSettingsPanelPreference,
} from './admin-preferences/use-admin-preference.js';
export type { AdminPreferencesStatus, SidebarPreferenceKey } from './admin-preferences/use-admin-preference.js';
export type { AdminMe, AuthProviderProps, LoginErrorReason } from './auth.js';
// Issue #1450 (DS-22) — a slug, key or code proposed from the name.
export { deriveKey, useDerivedKey } from './derive-key.js';
export type { DerivedKeyField, DeriveKeyOptions, UseDerivedKeyOptions } from './derive-key.js';
// `specs/202-product-visibility-rules/` — the order and quote line refusal, read once.
export { productVisibilityLineRefusalOf, refusedLineKeys } from './product-visibility-refusal.js';
export type { ProductVisibilityLineRefusal } from './product-visibility-refusal.js';
export { defineEnumLabels } from './enum-labels.js';
export type { EnumLabels, EnumTranslate } from './enum-labels.js';
export { formatDate, formatDateTime } from './format.js';
export { RANGE_PRESETS, isDayRange, presetRange } from './range-presets.js';
export type { DayRange, RangePreset } from './range-presets.js';
export { formatMoney, formatNumber, formatPercent, localeForCurrency, type FormatMoneyOptions } from './money.js';
export { invoiceEmailNotSentReason, issueInvoiceNotice, sendInvoiceEmailMessage } from './invoice-email-outcome.js';
export type { Translate } from './invoice-email-outcome.js';
export {
  getModulePresence,
  ModulePresenceProvider,
  setModuleActivation,
  useModulePresence,
  useModulePresenceRefresh,
  useSurfaceFlagsKey,
} from './module-presence/index.js';
export type { ModulePresenceContextValue, ModulePresenceProviderProps } from './module-presence/index.js';
// Feature 193 (WP-C) — declared forms: the effective forms beside module presence, and the
// pure half of `DeclaredFormSection` (`specs/193-admin-form-extensions/contracts/field-slots.md` §3).
export {
  EffectiveFormsProvider,
  checkPlatformFieldFormat,
  clientFieldViolations,
  declaredFamilyMembers,
  declaredFormLayout,
  declaredFormSections,
  declaredFormSubmission,
  declaredFormTabs,
  effectiveTextOf,
  fieldValueChanged,
  getEffectiveForms,
  isEffectivelyRequired,
  mapDeclaredFormError,
  refusedFieldPath,
  requiredWhenConditionsOf,
  useEffectiveFieldRules,
  useEffectiveForm,
  useEffectiveForms,
} from './forms/index.js';
export type {
  ClientFieldRule,
  ClientFieldViolation,
  ClientFieldViolationsInput,
  DeclaredFamilyMembers,
  DeclaredFamilyMembersInput,
  DeclaredFormErrorMapping,
  DeclaredFormLayoutInput,
  DeclaredFormSubmission,
  DeclaredFormSubmissionInput,
  EffectiveForm,
  EffectiveFormsContextValue,
  EffectiveFormsProviderProps,
  EffectiveFormsStatus,
  SubmissionFieldState,
  SubmissionSlot,
} from './forms/index.js';
export { PAGE_SIZE_OPTIONS } from './page-size-options.js';
export type { PageSizeOption } from './page-size-options.js';
export { readableTextColor, statusBadgeStyle } from './status-color.js';
export { isSurfaceVisible, satisfiesPermission, satisfiesSurfaceSetting, useSurfaceVisibility } from './surface-visibility.js';
export type { GatedSurface, PermissionRequirement } from './surface-visibility.js';
export { normalize } from './text-normalization.js';
export { usePageSizePreference } from './use-page-size-preference.js';
export { confirmLeaveScreen, useUnsavedChangesPrompt } from './use-unsaved-changes-prompt.js';
export { useFocusFirstInvalid } from './use-focus-first-invalid.js';
// Issue #1447 (UX audit DS-14) — a detail screen's record, first load kept apart from a refresh.
export { useDetailResource } from './use-detail-resource.js';
export type { DetailResource } from './use-detail-resource.js';
export { useEditorRead, useScopeRead } from './use-editor-read.js';
export type { EditorRead, ScopeRead } from './use-editor-read.js';
// Issue #1446 (DS-13) — the `dirty` an unsaved-changes guard is armed with.
export { isDraftEqual } from './draft-equality.js';
// Feature 180 — the save session (`specs/180-one-save-zone-editors/contracts/save-participation.md`).
export {
  INERT_SAVE_SESSION,
  SaveSessionProvider,
  useSaveParticipant,
  useSaveSession,
} from '../save-session/SaveSessionProvider.js';
export type {
  SaveParticipant,
  SaveParticipantSpec,
  SaveSessionProviderProps,
  SaveSessionValue,
} from '../save-session/SaveSessionProvider.js';
export { hasIssues, runSave } from '../save-session/run-save.js';
export type {
  ParticipantIssues,
  RunSaveOptions,
  SaveContext,
  SaveOutcome,
  SaveOutcomePart,
  SavePart,
  SavePartResult,
} from '../save-session/run-save.js';
export type { ParticipantStatus, SaveParticipantHandlers } from '../save-session/session-store.js';
export type { UnsavedChangesPromptOptions } from './use-unsaved-changes-prompt.js';
export { cn } from './utils.js';
export { randomUUID } from './uuid.js';
export { readReturnTo, RETURN_TO_PARAM, withReturnTo } from './return-to.js';
