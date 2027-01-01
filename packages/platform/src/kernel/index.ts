/**
 * The kernel (feature 072) — the platform's module-facing surface.
 * Peer of `events/`, `tenancy/`, `http/`, `db/`; becomes the `./kernel` subpath
 * of `@endora-commerce/platform` in F4 (D-160.1 — one host package, not five
 * mirroring the five directories).
 *
 * **That subpath is the boundary a future `@endora-commerce/kernel` would
 * take.** D-160.6 answered the meta-package *no* on measurement rather than on
 * possibility — over the five publishable directories the graph holds one
 * breakable cycle, and the median module needs four of the five — and it kept
 * the split available in the direction it is cheap: one package becomes five by
 * re-pointing a subpath, while five published packages become one only by
 * breaking every dependent. So this barrel is a package boundary in waiting,
 * and it carries **this directory's** symbols and nothing else. A symbol from
 * `http/`, `events/`, `tenancy/` or `commands/` re-exported here to save a
 * consumer one import line spends that option for a convenience.
 *
 * **What is on it is decided by `contracts/host-package.md` §1.3, not by what
 * happens to be here** (T042c). Until T042c the barrel was an accumulation:
 * 126 names, of which modules took **six** — `ModuleContext`, `lazyPort`, the
 * two public-origin readers and two settings errors — while every other module
 * reach into this directory went by relative path and will become a bare
 * specifier when its module moves. Publishing the rest of the directory
 * alongside them would have made `@endora-commerce/platform` owe a major
 * version for `ManifestReconciler` (§1.3 row 46, **A**, on the barrel since
 * feature 072), for the container the host builds once, and for
 * `AuditLogService`, whose class D-160.10 replaced with {@link AuditPort}
 * precisely so the platform does not freeze into a contract the shape
 * Principle XIII routes around.
 *
 * So the rule is: a symbol is here when §1.3 records a module taking it from a
 * file it marks **P**, or when it is the argument, return or thrown shape of a
 * published method — a `@throws` a caller cannot name is a method a caller
 * cannot call. Everything else is reachable by relative path, which the two
 * composition roots and the tests have and a packaged module does not.
 * `test/unit/kernel/published-surface.test.ts` is the two-way ratchet, and it
 * carries the reason each removed name is not published.
 *
 * Three groups deserve naming here because a future author will look for them:
 *
 *  - **the composition machinery** — `createRootContainer`, `composeModules`,
 *    `registerValues`, `createModuleContext`, `registerRequestScopeHook`,
 *    `requiredModulesFrom` and the errors they raise. D-45 gives a module one
 *    registration pass and one boot phase, both run by the host; no module
 *    builds a container or composes a module list.
 *  - **the seams a `ModuleContext` already exposes** — `registerPort`
 *    (`ctx.di.providePort`), `defineModuleWorker` / `subscribeForModule` /
 *    `pauseWorkersFor` / `resumeWorkersFor` (`ctx.worker`, `ctx.subscribe`),
 *    `moduleLogger` (`ctx.log`). Publishing the function re-opens by bare
 *    specifier the seam the context closed, which is `check:subscribe-seam`'s
 *    argument in reverse.
 *  - **the three classes §1.4d/§1.4e make ports** — `SettingsService`,
 *    `SalesChannelMembershipService` and `SalesChannelResolverService` are
 *    reached through `settingsReadPort`, `salesChannelMembershipPort` and
 *    `salesChannelResolutionPort`; their error and mutation shapes stay,
 *    because those are what a caller of the port catches and passes.
 *
 * Also not here, and classified **A** outright by §1.3: the registry cache,
 * `ModuleRegistration`, `activationDeclarationsFrom`, and anything under `db/`,
 * `overlay/` or `packages/`.
 *
 * The boundary rule, enforced by `scripts/check-kernel-boundary.ts`: a module
 * may declare an ORM relation into the kernel, never into another module, and
 * the kernel never relates into a module.
 */

export { type ModuleContext } from './module-context.js';
export { lazyPort } from './lazy-port.js';
/** Issue #3915 — what `ctx.erasurePass` takes and answers. */
export { erasureCaller, type ErasureCaller } from './erasure-pass.js';
export type { ErasurePass, ErasurePassAccounts, ErasurePassHandle, ErasurePassOutcome, ErasurePassPage, ErasurePassRun } from './erasure-pass.js';

/**
 * The public origin of this backend, and the error the second one throws when a
 * production deployment has none (issue #218). The root's boot-time refusal,
 * `assertPublicApiBaseUrlConfigured`, is not published: it is the host's.
 */
export {
  PublicApiBaseUrlNotConfiguredError,
  configuredPublicApiBaseUrl,
  resolvePublicApiBaseUrl,
} from './public-api-base-url.js';

/** Where a sales channel's shop is, for the links a module sends out (issue #3206). */
export {
  createStorefrontAddressResolver,
  storefrontAddressFor,
} from './storefront-address.js';

/**
 * The Admin UI's base address (issue #185): `null` when unset or malformed, so
 * a module that mails an administrator omits the link rather than breaking it.
 * The boot-time refusal of a malformed value, `assertAdminBaseUrlWellFormed`,
 * is the host's and is not published.
 */
export { configuredAdminBaseUrl } from './admin-base-url.js';

export { effectiveState, toModulePresenceDto } from './lifecycle/effective-state.js';
/**
 * `specs/192-organization-merge/` — what a merge **host**'s Commands call
 * (`recordMergeService`, registered by the root). A type only: a participant
 * needs nothing from here beyond `ctx.merge` and the contract types.
 */
export type { RecordMergeService, RecordMergeBeginInput } from './merge/service.js';
// Feature 132 — the derived capability families. A module reads them through
// `effectiveState`; these are the shapes those reads answer in.
export type {
  CapabilityRegistry,
  ExclusiveCapabilityDeclaration,
  ModuleCapabilityDeclaration,
} from './lifecycle/capability-registry.js';
/**
 * The **P** half of `plugin-helpers` (§1.4c). `rethrowIfModuleDisabled` and
 * `ModuleDisabledError` are mandated by composition-checklist item 7, and
 * `requireModuleEnabled` is the sanctioned call for an entry point with no port
 * and no request. The four worker/subscriber wrappers are not here — a composed
 * module uses `ctx.worker` and `ctx.subscribe`.
 */
export {
  ModuleDisabledError,
  rethrowIfModuleDisabled,
  requireModuleEnabled,
} from './lifecycle/plugin-helpers.js';

/**
 * The platform's structured-logger shape: `ctx.log`, the optional worker
 * logger, and every `log` a module is handed or holds.
 *
 * The **type** is published and the destination machinery around it is not —
 * `attachPlatformLogger` and `moduleLogger` are the host's, and a module that
 * could call the second would re-open by bare specifier the attribution seam
 * `ModuleContext` closed. A module needs the name because it declares fields
 * and constructor parameters of this shape; it needs none of the rest.
 *
 * It was published under the name `WorkerLogger` from
 * `lifecycle/plugin-helpers.js`, an identical interface declared a second time
 * because nothing had noticed the first. Naming a consumer rather than a shape
 * is what made a second declaration look reasonable — `ctx.log` is not a
 * worker's — and the two spellings then diverged into a third name, an alias
 * called `ModuleLifecycleLogger`, colliding with the unrelated hook logger
 * `@endora-commerce/contracts` publishes under exactly that name.
 */
export { type PlatformLogger } from './logging.js';

/**
 * The one scope entry a module opens for itself (§1.3 row 13, 27 reaches). The
 * platform-scope family below it is the host's: a module never asks which scope
 * it is in, and the balance counter is a harness assertion.
 */
export { currentRequestMeta, enterSystemScope } from './scope.js';

/**
 * How a route gate tells the request scope which actor it accepted. A module
 * that publishes a gate deciding *who* a request runs as — `auth` does — calls
 * it after putting that actor on the request, so authorization and tenant scope
 * cannot name two different actors. It derives through the composition's own
 * mapping and takes no context, so it is not a way to choose one.
 */
export { scopeRequestToActor } from './request-scope-hook.js';

/** The gate of a route that serves whoever a token or a password names, not whoever is signed in (#3397). */
export { runAsAnonymous } from './request-scope-hook.js';

/**
 * The audit seam (D-160.10). `AuditLogService` is the host's implementation and
 * is deliberately **not** published: Principle XIII routes a domain write
 * through `CommandBus.run`, which makes the bus the audit log's caller, and
 * freezing the writer class into the platform contract would owe third-party
 * packages a major version to change the shape the principle routes around.
 */
export {
  type AuditPort,
  type RecordAuditInput,
  type AuditLogFilter,
  type AuditLogFacets,
  type AuditLogPosition,
} from './ports/audit.js';
export { AuditLogEntry } from './audit/audit-log-entry.entity.js';

/**
 * A record's own history read out of the audit log (issue #1031): the page, its
 * cursor, the reach, who acted, and the owner's stored values put in the place
 * of the names an entry carries. The owner authorises the record first and
 * decides what its entries show.
 */
export {
  readRecordHistory,
  withoutCustomFields,
  type RecordHistoryDeps,
  type RecordHistoryInput,
  type RecordHistoryStates,
  type RecordValueChange,
  type ServedRecordHistoryEntry,
} from './audit/record-history.js';
/** What such a history serves of the entries themselves: codes and the names of what changed. */
export { recordedNamesOnly } from './audit/recorded-names.js';
/** What such a store keeps of a change: only what differs, a long text or list shortened. */
export { changedRecordValues } from './audit/record-values.js';

/**
 * Erasing an anonymised subject's audit history in place (issue #844) — the
 * one exception to the audit log being append-only. A separate port beside
 * {@link AuditPort}, registered as the platform-owned `auditRedactionService`;
 * `AuditRedactionService` is the host's implementation and, like the writer,
 * is not published.
 */
export {
  AUDIT_REDACTED_ACTION,
  AUDIT_REDACTION_MAX_IDS_PER_TARGET,
  type AuditRedactionPort,
  type AuditRedactionInput,
  type AuditRedactionResult,
  type AuditRedactionTarget,
} from './ports/audit-redaction.js';

export {
  InProcessCacheRegistry,
  inProcessCaches,
  type InProcessCacheLayer,
} from './cache/in-process-cache-registry.js';

export {
  subscribeWhenReady,
  type HandshakeAwareSubscriber,
} from './cache/subscribe-when-ready.js';

// Spec 206 (FR-014) — `_i18n` hands the enabled translation languages to the
// request-language ladder.
// WP-6 adds the predicate a route applies to a `?language=` code; issue #2457
// the language a message composed outside a request is worded in; issue #2605
// the enabled languages as a list.
export {
  enabledTranslationLanguages,
  isEnabledTranslationLanguage,
  messageLanguageOf,
  registerTranslationLanguageProvider,
  type TranslationLanguageProvider,
} from './i18n/request-language.js';

// Issue #3121 — the office's copies of an e-mail to a customer.
export { sendOfficeEmailCopies, type OfficeEmailCopies } from './office-email-copies.js';

export {
  hashPassword,
  verifyPassword,
  verifyPasswordOrDummy,
} from './crypto/password-hasher.js';

/**
 * The throttle on repeated wrong credentials, as a mechanism without an owner:
 * a module that holds credentials builds one over its own accounts with a
 * profile of its own codes, audit actions and key prefix.
 */
export {
  ABANDONED_AFTER_SECONDS,
  ACCOUNT_POLICY,
  ADDRESS_POLICY,
  AuthenticationAttemptThrottle,
  DEFAULT_STORE_DEADLINE_MS,
  addressOrigin,
  type AttemptCounterStore,
  type AttemptPolicy,
  type AttemptThrottleProfile,
  type AuthenticationAttemptThrottleOptions,
  type ThrottledAttempt,
  type ThrottledCheckResult,
  type ThrottledCredentialState,
} from './authentication/attempt-throttle.js';

export { SalesChannel } from './sales-channels/sales-channel.entity.js';
/**
 * The channel cache as a module reads it. `toCachedChannel`, `CachedChannel`
 * and the LRU TTL are how it is *filled*, which is the kernel's own half.
 */
export {
  SalesChannelsCache,
  SALES_CHANNELS_CACHE_KEY_PREFIX,
  SALES_CHANNELS_CACHE_NAMESPACE,
  type SalesChannelsCacheInvalidation,
} from './sales-channels/sales-channels-cache.js';
/**
 * Feature 154 — the invalidating half of the per-Organization permitted-channel
 * cache, for the one module write that moves every Organization's set at once
 * (a channel delete). The cache itself is the kernel's.
 */
export { type SalesChannelAccessCacheInvalidation } from './sales-channels/sales-channel-access-cache.js';
// `SalesChannelResolverService` itself is **not** published (§1.4e): a consumer
// resolves `salesChannelResolutionPort` and types on `SalesChannelResolutionPort`.
// `parseHostMap` is the host-map parser a composition root calls, and
// `ResolverError` is the refusal shape the port's `resolveActive` returns.
export {
  parseHostMap,
  type ResolverError,
} from './sales-channels/sales-channel-resolver.service.js';
export { NoSystemDefaultChannel } from './sales-channels/no-system-default-channel.error.js';
// `SalesChannelMembershipService` itself is **not** published (§1.4e): a
// consumer resolves `salesChannelMembershipPort` and types on
// `SalesChannelMembershipPort`. The mutation types stay — they are
// parameter and return shapes of that port's own methods.
export {
  type MembershipMutationOptions,
  type MembershipMutationResult,
  type MembershipBatchResult,
} from './sales-channels/sales-channel-membership.service.js';
// The governor contribution: types only. The registry class is the
// host's; the write token is opaque and nothing published constructs one. A module resolves the
// registry as `salesChannelMembershipGovernors` from a boot hook.
export {
  type ChannelMembershipGovernance,
  type ChannelMembershipGovernor,
  type ChannelMembershipGovernorRegistryPort,
  type GovernorWriteToken,
} from './sales-channels/membership-governors.js';
// The admission-check contribution, resolved as `salesChannelMembershipAdmissionChecks`: types only.
export {
  type ChannelMembershipAdmissionCheck,
  type ChannelMembershipAdmissionRegistryPort,
  type MembershipAdmissionRefusal,
  type MembershipAdmissionRequest,
} from './sales-channels/membership-admission.js';
// `registerSalesChannelResolverMiddleware` is the host's: the root registers
// the middleware, a module reads the channel it resolved.
export {
  getResolvedChannel,
  currentSalesChannel,
} from './sales-channels/sales-channel-resolver.middleware.js';
export {
  productIdsInRequestChannel,
  outOfRequestChannel,
} from './sales-channels/request-channel-assortment.js';

export { Setting } from './settings/setting.entity.js';
export { SettingGroup } from './settings/setting-group.entity.js';
export { SettingValue } from './settings/setting-value.entity.js';
// `SettingsService` itself is **not** published (§1.4d): a consumer resolves
// `settingsReadPort` and types on `SettingsReadPort`. The four errors stay —
// they are what a caller of that port catches, and the port's doc block names
// each one in a `@throws`.
export {
  SettingNotRegistered,
  SettingOutOfScopeForChannel,
  SettingValueShapeMismatch,
  SettingsChannelIdInvalid,
} from './settings/settings.service.js';
// The settings cache's *invalidation* seam and its key namespace. `SettingsCache`
// itself is the store the kernel reads through (§1.4d); a module goes through
// `settingsReadPort`.
export {
  SETTINGS_CACHE_KEY_PREFIX,
  SETTINGS_CACHE_NAMESPACE,
  type SettingsCacheInvalidation,
} from './settings/settings-cache.js';
// A module writes a secret — for the location it stores it at, once or through
// a sealer for several — and asks whether one is set; decrypting is the store's,
// and the envelope shape with it.
export {
  createSecretValueSealer,
  encryptSecretValue,
  secretValueIsSet,
  type SecretValueLocation,
  type SecretValueSealer,
  SecretKeyMissing,
  SecretKeyInvalid,
} from './settings/secret-value-codec.js';
// Re-encrypting the stored `secret` settings under the current key: the body of
// `settings reencrypt-secrets`, which the settings module declares and the
// kernel's tables hold the values for.
export {
  reencryptSecretSettings,
  type SecretSettingsReencryptionOptions,
  type SecretSettingsReencryptionOutcome,
} from './settings/secret-reencryption.js';
// A current key plus the previous keys a reader still accepts, for every
// module that stores AES-256-GCM ciphertext, and the shared half of each
// module's `reencrypt-secrets` command.
export {
  ENCRYPTION_KEY_ID_RE,
  EncryptionKeyInvalid,
  EncryptionKeyRing,
  EncryptionKeyUnknown,
  parseEncryptionKeyList,
  unreadableReason,
  type AesGcmCiphertext,
  type EncryptionKeyRingInput,
  type KeyedCiphertext,
} from './crypto/encryption-key-ring.js';
export {
  formatReencryptionReport,
  parseReencryptionArgs,
  reencryptInBatches,
  reencryptionHelp,
  type ReencryptionArgs,
  type ReencryptionCounts,
  type ReencryptionReport,
  type ReencryptionVerdict,
  type ReencryptInBatchesOptions,
} from './crypto/reencryption.js';

export {
  deferRequireAdmin,
  deferRequireAdminAny,
  isAdminGuard,
  markAdminGuard,
  type AdminPermissionChecker,
  type RequireAdminAnyFactory,
  type RequireAdminFactory,
} from './ports/require-admin.js';
export { type OrganizationReadPort, type OrganizationSnapshot } from './ports/organizations.js';
export { type RequireCustomerGuard } from './ports/require-customer.js';
export { type SettingsReadOptions, type SettingsReadPort, type SettingsReadResult } from './ports/settings.js';
export {
  type ResolvedChannel,
  type SalesChannelAccessPort,
  type SalesChannelMembershipPort,
  type SalesChannelResolutionPort,
} from './ports/sales-channel.js';

/**
 * Declared extension columns on core tables (`specs/178-extensible-columns/`).
 *
 * An installed module package declares additive `x_<moduleId>_*` columns on an
 * extensible host table with `defineColumnExtension`, exports the declaration
 * from its `./backend` subpath as `schemaExtensions`, and reads and writes the
 * columns only through `extensionColumns` — inside a Command or a command hook.
 * The platform generates the DDL, records it in its ledger and verifies it.
 */
export { defineColumnExtension } from './schema-extensions/define.js';
export { columnExtensionPatchSchema, columnExtensionSchema } from './schema-extensions/zod.js';
export { extensionColumns, type ExtensionColumnsAccessor } from './schema-extensions/accessor.js';
export type {
  ExtensionAttributeMap,
  ExtensionJsonValue,
  SchemaExtensionReads,
} from './schema-extensions/reads.js';
export {
  ExtensionHostRowNotFoundError,
  ExtensionProjectionWriteError,
  ExtensionValueCorruptError,
  ExtensionWriteOutsideCommandError,
  SchemaExtensionInvalidError,
} from './schema-extensions/errors.js';
/**
 * Side-table extensions on host read ports (`specs/187-side-table-extensions/`
 * B1). A module that declares a side table in its manifest `extends` registers
 * one bulk loader per host with `ctx.entityExtensionLoaders`; the entry is the
 * shape it writes.
 */
export type { EntityExtensionLoaderEntry } from './entity-extensions/loaders.js';
/**
 * …and the reads service a host module's read port hands its records to
 * (`entityExtensionReads`), through `lazyEntityExtensionReads` so a read
 * without `include` resolves nothing.
 */
export { lazyEntityExtensionReads, type EntityExtensionReads } from './entity-extensions/reads.js';
/**
 * Admin form extensions (`specs/193-admin-form-extensions/` WP-B). An owner
 * hands `ctx.fieldSets` its field sets' writers and `ctx.fieldFormats` its
 * module formats' validators — the shapes below are what it writes. A slot
 * module writes its value through `fieldSlotHook`, whose entries it hands
 * `ctx.commandHooks`. The registry itself is the root's, on `./composition`.
 */
export type {
  FieldFormatRegistration,
  FieldProjection,
  FieldScopedProjection,
  FieldSetRegistration,
  FieldSetWriter,
} from './forms/types.js';
export {
  fieldSlotHook,
  fieldSlotInputInvalid,
  type FieldSlotHookSpec,
  /** `fieldSlotHook`'s `projects`: the replacement pattern's projection onto core fields (issue #2080). */
  type FieldSlotProjections,
  type FieldSlotProjection,
} from './forms/field-slot-hook.js';
/**
 * …and what `custom_fields`, the owner of the operator layout layer, asks of
 * the root's form registry, resolved as `formRegistry` (WP-L1).
 */
export type { FormLayoutRegistry, FormLayoutRekey } from './forms/registry.js';
/**
 * …and what a field set's owner asks of it before a write it has not made yet:
 * which keys the actor may not change (`specs/193-admin-form-extensions/`
 * T107, issue #2094). Types only, as above.
 */
export type { FieldWritePermissionReader } from './forms/registry.js';
export type { ForbiddenField } from './forms/field-rule-check.js';
/**
 * `specs/188-policy-points/` WP-A — what an owner hands `ctx.policyPoint` and
 * gets back, what a contributor hands `ctx.policyParticipants`, the trace an
 * evaluation returns, the participant frame accessor, and the errors a module
 * may meet at composition or at evaluation (`contracts/policy-points-api.md`
 * §2). The registry is the host's (`./composition`).
 */
export type {
  PolicyEvaluation,
  PolicyEvaluator,
  PolicyParticipantContext,
  PolicyParticipantEntry,
  PolicyPointOptions,
  PolicyTraceEntry,
} from './policies/types.js';
export { currentPolicyParticipant, PolicyParticipantWriteError } from './policies/frame.js';
export {
  DuplicatePolicyParticipantError,
  DuplicatePolicyPointError,
  InvalidPolicyParticipantGrantError,
  OverrideOnCommutativePointError,
  PackagePolicyParticipantNotGrantedError,
  PolicyEvaluationError,
  PolicyOrderContradictionError,
  PolicyOrderOnCommutativePointError,
  PolicyPointNotInManifestError,
  UndeclaredPolicyParticipantError,
  UndeclaredPolicyPointError,
  UnorderedPolicyParticipantsError,
} from './policies/errors.js';
export type {
  ColumnExtension,
  ColumnExtensionInput,
  ColumnExtensionPatch,
  ColumnExtensionValues,
  ColumnIndex,
  ColumnSpec,
  ColumnType,
  ExtensibleHostTable,
} from './schema-extensions/types.js';
