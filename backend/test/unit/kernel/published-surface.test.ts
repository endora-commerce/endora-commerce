/**
 * The platform's published surface, as a two-way ratchet (feature 080, T042c
 * for `kernel` / `http` / `events`; T042f for `tenancy` and `commands`).
 *
 * `specs/080-f4-real-scope/contracts/host-package.md` §1.3 classifies every
 * platform file a module reaches as **P** (the host publishes it), **A**
 * (accidental reach — host-internal, harness-only or orchestrator-only) or
 * **O** (the module is reaching for a class where a port exists). §2.1 turns
 * that classification into an `exports` map with five subpaths, one per
 * publishable directory, each resolving to that directory's barrel. So the
 * barrels *are* the classification, and until the package exists nothing in the
 * repository holds them to it: a name added to `kernel/index.ts` becomes public
 * API of `@endora-commerce/platform` with no review step that knows it did.
 *
 * That is not hypothetical. `ManifestReconciler` sat on the kernel barrel from
 * feature 072 until T042c while §1.3 row 46 classified it **A**, and
 * `AuditLogService` sat there while Principle XIII routes every domain write
 * around it (D-160.10). Neither was noticed by a check, a type or a review.
 *
 * **T042c covered three of the five subpaths and T042f covers the other two.**
 * That gap was not cosmetic: `check:platform-surface` (T042d) judges every
 * module reach against these barrels, so for `tenancy` and `commands` its
 * authority was a barrel nothing held to §1.3 — it said so in its own header
 * and this file is the retiring condition. All five are here now, which is the
 * only reason a set comparison over any one of them means anything.
 *
 * **The ratchet is two-way and deliberately duplicates nothing.** The expected
 * sets below are the *only* place the published surface is written down — the
 * barrel is source, not a second copy — so a name that appears in one and not
 * the other fails, in both directions:
 *
 *  - a symbol exported by a barrel and absent from its set fails, which is what
 *    makes "`AuditLogService` came back" red;
 *  - a symbol in a set and absent from the barrel fails, so a set entry cannot
 *    outlive the export it describes.
 *
 * {@link NOT_PUBLISHED} is the other half and is the one a future author reads:
 * every name T042c took *off* a barrel, with the reason it is not published.
 * A name removed with no reason is a name someone re-adds.
 */

import { describe, expect, it } from 'vitest';
import { planInstance } from '@endora-commerce/cli';
import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  barrelKeyOf,
  HOST_INTERNAL_SUBPATHS as HOST_INTERNAL_SUBPATH_REASONS,
  parseBarrel,
  PUBLISHED_SUBPATHS,
} from '../../../scripts/lib/platform-surface.js';
import { nodeWorkspaceFs, workspaceMembers } from '../../../scripts/lib/workspace-packages.js';
import { previousBackendWiring } from '../../helpers/previous-wiring.js';
import {
  platformPackageNameOf,
  platformSourceRootOf,
  platformSubpathsOf,
} from '../../../scripts/lib/platform-root.js';

/**
 * The platform's own sources, which since the relocation are
 * `@endora-commerce/platform`'s and not `backend/src`'s. The five barrels this
 * file holds to `host-package.md` §1.3 moved with them; `backend/src/<subpath>/`
 * now holds re-export shims, and reading one as a barrel would parse
 * `export * from` and report the published surface as unreadable.
 */
const SRC = fileURLToPath(new URL('../../../../packages/platform/src/', import.meta.url));

/**
 * Every name a barrel re-exports, from its source text.
 *
 * Deliberately a parse of the file rather than a dynamic `import()` of it:
 * `import()` cannot see a type-only export at all, and more than half of a
 * port-based surface is types. It would report a green over a surface it is
 * blind to.
 *
 * **The parse is `scripts/lib/platform-surface.ts`', not this file's** (feature
 * 080, T042d). It was a regular expression here until `check:platform-surface`
 * needed the same answer — and two independently written parses of "what does
 * `kernel/index.ts` export" are two answers, whose disagreement would be
 * invisible: this file would hold the barrel to §1.3 while the check judged
 * module reaches against a different reading of it. The shared parse is the
 * compiler's, so it also sees the three shapes the regular expression silently
 * dropped (`export *`, `export * as`, and an `export { … }` with no `from`),
 * and it reports them rather than returning a short list.
 */
function barrelExports(relativePath: string): string[] {
  const parsed = parseBarrel(readFileSync(join(SRC, relativePath), 'utf8'), relativePath);
  expect(parsed.unreadable, `${relativePath} holds a re-export the parse cannot enumerate`).toEqual(
    [],
  );
  return parsed.published.map((symbol) => symbol.name);
}

/**
 * `src/kernel/index.ts` — the `./kernel` subpath.
 *
 * Grouped by the source file, because that is the granularity §1.3 classifies
 * at and the granularity a reviewer can check. Every group cites its row, and a
 * group whose file is **P** still lists only the symbols a module takes plus
 * the parameter, return and error types of the port methods it publishes: a
 * published method whose thrown error or argument shape is unpublished is a
 * method a consumer cannot call (§8's "the errors and parameter types stay
 * published").
 */
const PUBLISHED_KERNEL_SURFACE: Readonly<Record<string, readonly string[]>> = {
  /** Row 6 — what 66 modules take through the barrel today. */
  'module-context.js': ['ModuleContext'],
  'lazy-port.js': ['lazyPort'],
  /** Issue #3915 — the argument and the answer of `ctx.erasurePass`, and whose pass an owner's port is called by. */
  'erasure-pass.js': [
    'erasureCaller',
    'ErasureCaller',
    'ErasurePass',
    'ErasurePassAccounts',
    'ErasurePassHandle',
    'ErasurePassOutcome',
    'ErasurePassPage',
    'ErasurePassRun',
  ],
  /**
   * Row 6's "+4" includes both readers; the error is what
   * `resolvePublicApiBaseUrl` throws in production (issue #218), so a caller
   * cannot handle the refusal without it.
   */
  'public-api-base-url.js': [
    'PublicApiBaseUrlNotConfiguredError',
    'configuredPublicApiBaseUrl',
    'resolvePublicApiBaseUrl',
  ],
  /** Issue #3206 — where links to a channel's shop start; eight modules build such links. */
  'storefront-address.js': ['createStorefrontAddressResolver', 'storefrontAddressFor'],
  /** Issue #3121 — the shop's office copies of an e-mail to a customer; two modules send them. */
  'office-email-copies.js': ['OfficeEmailCopies', 'sendOfficeEmailCopies'],
  /**
   * Issue #185 — the Admin UI's base address, the platform's input every module
   * that mails an administrator links into the admin through. The boot-time
   * refusal beside it, `assertAdminBaseUrlWellFormed`, is the host's and not published.
   */
  'admin-base-url.js': ['configuredAdminBaseUrl'],
  /** Row 11. */
  'lifecycle/effective-state.js': ['effectiveState', 'toModulePresenceDto'],
  /**
   * `specs/192-organization-merge/` — the service a merge host's Commands call,
   * resolved as `recordMergeService`. Types only: the implementation, the
   * registry and the runner are the host's (`./composition`).
   */
  'merge/service.js': ['RecordMergeService', 'RecordMergeBeginInput'],
  /**
   * Feature 132 — the three shapes `effectiveState`'s capability readers answer
   * in. Types only, and published for the reason the group header states: a
   * published method whose return shape is unpublished is a method a consumer
   * cannot call. `pim_connector`, `erp_connector` and `invoice_ledger` each ask
   * `exclusiveCapability(key)` for the code they refuse with, so
   * `ExclusiveCapabilityDeclaration` is a return type a module names; the other
   * two are the members of the registry that one is read out of. The derivation
   * itself, `capabilityRegistryFrom`, is **not** here — it is the composition
   * root's, on `./composition`, beside `activationDeclarationsFrom`.
   */
  'lifecycle/capability-registry.js': [
    'CapabilityRegistry',
    'ExclusiveCapabilityDeclaration',
    'ModuleCapabilityDeclaration',
  ],
  /** Row 7, the **P** half of the by-symbol split (§1.4c). */
  'lifecycle/plugin-helpers.js': [
    'ModuleDisabledError',
    'rethrowIfModuleDisabled',
    'requireModuleEnabled',
  ],
  /**
   * The platform's structured-logger shape. It was published off
   * `lifecycle/plugin-helpers.js` as `WorkerLogger`, a second declaration of
   * this interface: same three methods, same signatures, and neither file knew
   * about the other. Publishing the shape from the file that documents and
   * produces it is what stopped the two from drifting a third time — the second
   * drift was an alias called `ModuleLifecycleLogger`, colliding with an
   * unrelated `@endora-commerce/contracts` export of that name.
   *
   * The type alone. `attachPlatformLogger`, `platformLogger`, `moduleLogger`
   * and `currentPlatformLogger` stay below: the destination and the attribution
   * are the host's, and `ctx.log` is the seam that gives a module the value.
   */
  'logging.js': ['PlatformLogger'],
  /**
   * Row 13. `currentRequestMeta` — spec 206 (research R16): `_i18n` reads the
   * request path to word a reply on the admin API at instance scope.
   */
  'scope.js': ['currentRequestMeta', 'enterSystemScope'],
  /**
   * How a route gate tells the request scope which actor it accepted. `auth`'s
   * admin and customer guards call it, so the tenant context of a request is
   * derived from the actor its gate authorized rather than from whichever
   * session cookie was read first. A module publishing a gate of its own that
   * chooses between sessions owes the same call, which is why it is published
   * and `registerRequestScopeHook`, from the same file, is not: opening the
   * scope is the host's, saying who was accepted is the gate's. It takes no
   * context, so it widens nothing a module could not already reach.
   * `runAsAnonymous` (#3397) is the gate that accepts nobody, declared by a
   * route whose token or password names the account.
   */
  'request-scope-hook.js': ['scopeRequestToActor', 'runAsAnonymous'],
  /**
   * D-160.10 — the port replaces the class. `RecordAuditInput` and
   * `AuditLogFilter` are the argument shapes of its own methods;
   * `AuditLogPosition` is the filter's keyset `after`, and `AuditLogFacets`
   * the answer of `queryFacets` (issue #1555).
   */
  'ports/audit.js': ['AuditPort', 'RecordAuditInput', 'AuditLogFilter', 'AuditLogFacets', 'AuditLogPosition'],
  /** Row 37 — the return shape of every {@link AuditPort} method. */
  'audit/audit-log-entry.entity.js': ['AuditLogEntry'],
  /**
   * Issue #1031 — one record's history read out of the audit log with the values
   * its module's own store kept (`specs/conventions/audit-state.md` §3). A
   * module that shows a history reads it here instead of writing the paging,
   * the actors and the pointers again; the shapes are the function's own.
   */
  'audit/record-history.js': [
    'readRecordHistory',
    'withoutCustomFields',
    'RecordHistoryDeps',
    'RecordHistoryInput',
    'RecordHistoryStates',
    'RecordValueChange',
    'ServedRecordHistoryEntry',
  ],
  /** Issue #3627 — what a module's own value store keeps of a change, shared by the modules that have one. */
  'audit/record-values.js': ['changedRecordValues'],
  /** Issue #3627 — the history serves names only of what an entry itself holds. */
  'audit/recorded-names.js': ['recordedNamesOnly'],
  /**
   * Issue #844 — the one non-append write on the audit table, a port of its own
   * beside {@link AuditPort} so that port's contract stays append-only. The
   * shapes are its own method's; the two constants are the action of the row it
   * writes and the bound of one target.
   */
  'ports/audit-redaction.js': [
    'AUDIT_REDACTED_ACTION',
    'AUDIT_REDACTION_MAX_IDS_PER_TARGET',
    'AuditRedactionPort',
    'AuditRedactionInput',
    'AuditRedactionResult',
    'AuditRedactionTarget',
  ],
  /** Row 44; `InProcessCacheLayer` is what a caller registers. */
  'cache/in-process-cache-registry.js': [
    'InProcessCacheRegistry',
    'inProcessCaches',
    'InProcessCacheLayer',
  ],
  /**
   * Issue #1096 — how a module's cross-process cache subscriber subscribes
   * without racing ioredis's handshake (`custom_fields`, `price_lists`). The
   * structural type is the parameter `subscribeWhenReady` takes.
   */
  'cache/subscribe-when-ready.js': ['subscribeWhenReady', 'HandshakeAwareSubscriber'],
  /**
   * Spec 206 (FR-014) — `_i18n` registers the enabled translation languages so
   * `normalise` answers in one. The ladder itself stays off this barrel; the
   * predicate a route applies to a `?language=` code is on it (WP-6: the
   * palette and global search answer in every enabled language), and so is the
   * language a message composed outside a request is worded in (issue #2457),
   * and the enabled languages as a list, for a caller that must cover each of
   * them (issue #2605: `organizations`' reserved role names).
   */
  'i18n/request-language.js': [
    'registerTranslationLanguageProvider',
    'TranslationLanguageProvider',
    'isEnabledTranslationLanguage',
    'messageLanguageOf',
    'enabledTranslationLanguages',
  ],
  /** Rows 20 and 38. */
  'crypto/password-hasher.js': ['hashPassword', 'verifyPassword', 'verifyPasswordOrDummy'],
  /**
   * The credential-attempt throttle `admin_users` and `customer_accounts` each
   * build over their own accounts. The class, its policies and the parameter
   * and return shapes of its methods.
   */
  'authentication/attempt-throttle.js': [
    'ABANDONED_AFTER_SECONDS',
    'ACCOUNT_POLICY',
    'ADDRESS_POLICY',
    'AuthenticationAttemptThrottle',
    'DEFAULT_STORE_DEADLINE_MS',
    'addressOrigin',
    'AttemptCounterStore',
    'AttemptPolicy',
    'AttemptThrottleProfile',
    'AuthenticationAttemptThrottleOptions',
    'ThrottledAttempt',
    'ThrottledCheckResult',
    'ThrottledCredentialState',
  ],
  /** Row 9 — the singleton case (§3). */
  'sales-channels/sales-channel.entity.js': ['SalesChannel'],
  /** Row 34 — the four symbols modules take. */
  'sales-channels/sales-channels-cache.js': [
    'SalesChannelsCache',
    'SalesChannelsCacheInvalidation',
    'SALES_CHANNELS_CACHE_KEY_PREFIX',
    'SALES_CHANNELS_CACHE_NAMESPACE',
  ],
  /** Row 24 is **O**; these two are not the class (§1.4e, §8). */
  'sales-channels/sales-channel-resolver.service.js': ['parseHostMap', 'ResolverError'],
  /** Row 52. */
  'sales-channels/no-system-default-channel.error.js': ['NoSystemDefaultChannel'],
  /** Row 15 is **O**; these are `SalesChannelMembershipPort`'s own shapes (the batch one: spec 202 R-11). */
  'sales-channels/sales-channel-membership.service.js': [
    'MembershipBatchResult',
    'MembershipMutationOptions',
    'MembershipMutationResult',
  ],
  /**
   * Spec 202 (R-10, TM-10) — the governor contribution, types only: the registry class is the
   * host's and the write token is opaque, so nothing published constructs one.
   */
  'sales-channels/membership-governors.js': [
    'ChannelMembershipGovernance',
    'ChannelMembershipGovernor',
    'ChannelMembershipGovernorRegistryPort',
    'GovernorWriteToken',
  ],
  /** Issue #3268 — the admission-check contribution, types only. */
  'sales-channels/membership-admission.js': [
    'ChannelMembershipAdmissionCheck',
    'ChannelMembershipAdmissionRegistryPort',
    'MembershipAdmissionRefusal',
    'MembershipAdmissionRequest',
  ],
  /** Row 14. */
  'sales-channels/sales-channel-resolver.middleware.js': [
    'getResolvedChannel',
    'currentSalesChannel',
  ],
  /** Row 29. */
  'sales-channels/request-channel-assortment.js': [
    'productIdsInRequestChannel',
    'outOfRequestChannel',
  ],
  /** Rows 22, 36, 25. */
  'settings/setting.entity.js': ['Setting'],
  'settings/setting-group.entity.js': ['SettingGroup'],
  'settings/setting-value.entity.js': ['SettingValue'],
  /** Row 8 is **O**; the four errors are what a `settingsReadPort` caller catches. */
  'settings/settings.service.js': [
    'SettingNotRegistered',
    'SettingOutOfScopeForChannel',
    'SettingValueShapeMismatch',
    'SettingsChannelIdInvalid',
  ],
  /** Row 35 — the three symbols modules take. */
  'settings/settings-cache.js': [
    'SettingsCacheInvalidation',
    'SETTINGS_CACHE_KEY_PREFIX',
    'SETTINGS_CACHE_NAMESPACE',
  ],
  /** Row 39. */
  'settings/secret-value-codec.js': [
    'createSecretValueSealer',
    'encryptSecretValue',
    'secretValueIsSet',
    'SecretValueLocation',
    'SecretValueSealer',
    'SecretKeyMissing',
    'SecretKeyInvalid',
  ],
  /** The body of `settings reencrypt-secrets`; the values sit in kernel tables. */
  'settings/secret-reencryption.js': [
    'reencryptSecretSettings',
    'SecretSettingsReencryptionOptions',
    'SecretSettingsReencryptionOutcome',
  ],
  /** Current + previous keys for every module that stores ciphertext. */
  'crypto/encryption-key-ring.js': [
    'ENCRYPTION_KEY_ID_RE',
    'EncryptionKeyInvalid',
    'EncryptionKeyRing',
    'EncryptionKeyUnknown',
    'parseEncryptionKeyList',
    'unreadableReason',
    'AesGcmCiphertext',
    'EncryptionKeyRingInput',
    'KeyedCiphertext',
  ],
  /** The shared half of every module's `reencrypt-secrets` command. */
  'crypto/reencryption.js': [
    'formatReencryptionReport',
    'parseReencryptionArgs',
    'reencryptInBatches',
    'reencryptionHelp',
    'ReencryptionArgs',
    'ReencryptionCounts',
    'ReencryptionReport',
    'ReencryptionVerdict',
    'ReencryptInBatchesOptions',
  ],
  /** Rows 3, 27, 53, 8-as-a-port, 16 — the port types themselves. */
  'ports/require-admin.js': [
    'AdminPermissionChecker',
    'RequireAdminAnyFactory',
    'RequireAdminFactory',
    // The admin-guard mark every `/api/v1/admin/*` route is held to at
    // registration, and the forwarding factories that carry it through the
    // closure a module hands its routes before the container can answer.
    'deferRequireAdmin',
    'deferRequireAdminAny',
    'isAdminGuard',
    'markAdminGuard',
  ],
  'ports/organizations.js': ['OrganizationReadPort', 'OrganizationSnapshot'],
  'ports/require-customer.js': ['RequireCustomerGuard'],
  'ports/settings.js': ['SettingsReadOptions', 'SettingsReadPort', 'SettingsReadResult'],
  'ports/sales-channel.js': [
    'ResolvedChannel',
    'SalesChannelAccessPort',
    'SalesChannelMembershipPort',
    'SalesChannelResolutionPort',
  ],
  /** Feature 154 — the write seam a channel delete drops the access cache through. */
  'sales-channels/sales-channel-access-cache.js': ['SalesChannelAccessCacheInvalidation'],
  /**
   * `specs/178-extensible-columns/` — the declaration API an installed package
   * declares its extension columns with, the Zod schemas of its values, the
   * accessor it reads and writes them through, and the errors and shapes those
   * throw and answer in. The presence seam of the accessor, the projection and
   * the ledger are **not** here: they are the host's (`./db`, `./composition`).
   */
  'schema-extensions/define.js': ['defineColumnExtension'],
  'schema-extensions/zod.js': ['columnExtensionPatchSchema', 'columnExtensionSchema'],
  'schema-extensions/accessor.js': ['ExtensionColumnsAccessor', 'extensionColumns'],
  'schema-extensions/reads.js': ['ExtensionAttributeMap', 'ExtensionJsonValue', 'SchemaExtensionReads'],
  /**
   * `specs/187-side-table-extensions/` B1 (T034) — the entry a module hands
   * `ctx.entityExtensionLoaders` for a side table its manifest `extends`. A
   * module writes it; nothing else about the registry is a module's, so the
   * registry class is on `./composition`, not here.
   */
  'entity-extensions/loaders.js': ['EntityExtensionLoaderEntry'],
  /**
   * T036 — the reads service a host read port hands its records to, and the
   * lazy holder that resolves it only for a read that names an `include`. The
   * factory is the root's, on `./composition`.
   */
  'entity-extensions/reads.js': ['EntityExtensionReads', 'lazyEntityExtensionReads'],
  /**
   * `specs/193-admin-form-extensions/` WP-B (T025) — what an owner hands
   * `ctx.fieldSets` and `ctx.fieldFormats`, and the helper a slot module builds
   * its `beforeCommit` hooks with. The registry, its seal and the effective
   * forms are the host's (`./composition`).
   */
  'forms/types.js': ['FieldFormatRegistration', 'FieldProjection', 'FieldScopedProjection', 'FieldSetRegistration', 'FieldSetWriter'],
  /**
   * Issue #2080 — `fieldSlotHook`'s `projects`, the replacement pattern's
   * projection onto core fields, which a slot module writes.
   */
  'forms/field-slot-hook.js': ['FieldSlotHookSpec', 'FieldSlotProjection', 'FieldSlotProjections', 'fieldSlotHook', 'fieldSlotInputInvalid'],
  /**
   * WP-L1 — what `custom_fields`, the owner of the operator layout layer, asks
   * of the root's form registry (resolved as `formRegistry`). Types only: the
   * registry class stays the host's. `FieldWritePermissionReader` is what a
   * field set's owner asks of it ahead of a write (193 T107, issue #2094).
   */
  'forms/registry.js': ['FieldWritePermissionReader', 'FormLayoutRegistry', 'FormLayoutRekey'],
  /** 193 T107 (issue #2094) — the answer `FieldWritePermissionReader.forbiddenFields` gives. */
  'forms/field-rule-check.js': ['ForbiddenField'],
  /**
   * `specs/188-policy-points/` WP-A (T021) — what an owner hands
   * `ctx.policyPoint` and gets back, what a contributor hands
   * `ctx.policyParticipants`, the trace, the participant frame accessor, and
   * the errors a module meets at composition or evaluation. The registry is
   * the host's (`./composition`).
   */
  'policies/types.js': [
    'PolicyEvaluation',
    'PolicyEvaluator',
    'PolicyParticipantContext',
    'PolicyParticipantEntry',
    'PolicyPointOptions',
    'PolicyTraceEntry',
  ],
  'policies/frame.js': ['PolicyParticipantWriteError', 'currentPolicyParticipant'],
  'policies/errors.js': [
    'DuplicatePolicyParticipantError',
    'DuplicatePolicyPointError',
    'InvalidPolicyParticipantGrantError',
    'OverrideOnCommutativePointError',
    'PackagePolicyParticipantNotGrantedError',
    'PolicyEvaluationError',
    'PolicyOrderContradictionError',
    'PolicyOrderOnCommutativePointError',
    'PolicyPointNotInManifestError',
    'UndeclaredPolicyParticipantError',
    'UndeclaredPolicyPointError',
    'UnorderedPolicyParticipantsError',
  ],
  'schema-extensions/errors.js': [
    'ExtensionHostRowNotFoundError',
    'ExtensionProjectionWriteError',
    'ExtensionValueCorruptError',
    'ExtensionWriteOutsideCommandError',
    'SchemaExtensionInvalidError',
  ],
  'schema-extensions/types.js': [
    'ColumnExtension',
    'ColumnExtensionInput',
    'ColumnExtensionPatch',
    'ColumnExtensionValues',
    'ColumnIndex',
    'ColumnSpec',
    'ColumnType',
    'ExtensibleHostTable',
  ],
};

/**
 * `src/tenancy/index.ts` — the `./tenancy` subpath (T042f).
 *
 * Every file of this directory that a module reaches is **P**: rows 2, 21, 28,
 * 30 and 45. So the classification's work here is entirely per *symbol*, which
 * is the shape !883 measured on the kernel and this directory reproduces at its
 * sharpest — the barrel carried 38 names over seven files and modules take six
 * across five, while the same directory is reached 237 times by relative path.
 * Two of the seven files, `resolve-tenant-context.ts` and `scoped-em.ts`, have
 * no §1.3 row at all: no module reaches either.
 */
const PUBLISHED_TENANCY_SURFACE: Readonly<Record<string, readonly string[]>> = {
  /**
   * Row 45 — `getTenantContext`. `TenantContext` is its return and every
   * derived-scope helper's parameter; `MissingTenantContextError` is what a
   * tenant-scoped query with no ambient context raises, which is the
   * fail-closed guarantee a packaged module's entities are subject to.
   */
  'tenant-context.js': ['TenantContext', 'MissingTenantContextError', 'getTenantContext'],
  /** Row 2 — 219 reaches from 59 modules, the largest single reach in §1.3. */
  'org-scoped.decorator.js': [
    'OrgScoped',
    'CustomerScoped',
    'GlobalEntity',
    'TransitivelyScoped',
    'RuleScoped',
  ],
  /**
   * Row 21 — the symbols of the escape hatch a module takes. `withSystemScopeActingFor`
   * joined `withSystemScope` in feature 163 (S-W2): a worker finishing work an admin
   * queued runs system-scoped *as that admin*, so its Commands are audited with the
   * requester — `catalog`'s `bulk-operation.service.ts` is the reach.
   */
  'escape-hatch.js': ['withSystemScope', 'withSystemScopeActingFor'],
  /**
   * Row 28, plus `orgConstraintFor`'s return shape. Issue #305 added the
   * readers a module needs once a sales representative's reach is a
   * complement (`excluded`): no module may read the constraint's id lists, so
   * the `where` fragment (`orgScopeWhere`, which T042c had withdrawn as
   * unreached), its SQL twin, the empty-reach test, the ranking ids and the
   * reading of another administrator's scope are published instead. Issue
   * #955 Phase 2 (owner ruling of 2026-11-10) replaced the synchronous
   * `isOrgInScope` / `ruleVisibleForScope` with the async `orgInScope` /
   * `ruleInScope`, and added `orgScopeTest`, the synchronous predicate a
   * caller obtains once.
   */
  'derived-scope.js': [
    'orgConstraintFor',
    'orgInScope',
    'ruleInScope',
    'orgScopeTest',
    'OrgConstraint',
    'orgScopeWhere',
    'orgScopeSql',
    'OrgScopeSql',
    'OrgScopeSource',
    'reachesNoOrganization',
    'assignedOrganizationIdsForRanking',
    'orgConstraintForAdminScope',
  ],
  /**
   * `specs/192-organization-merge/` — what a write naming a merging or merged
   * record is answered: a host module asks it on its own routes.
   */
  'merge-freeze.js': ['mergeWriteRefusal'],
  /**
   * `specs/192-organization-merge/` FR-047 — the same answer for a module's own
   * SQL setting a reference its manifest declares `freeze: 'guarded'`.
   */
  'merge-reference-guard.js': ['assertMergeWritable'],
};

/**
 * `src/commands/index.ts` — the `./commands` subpath (T042f).
 *
 * Rows 5, 12 and 33, all **P**. Ten distinct names are reached across them and
 * the other five here are the argument, return and actor shapes of those ten —
 * `Command` is an interface a module *implements*, so its members'
 * (`CommandContext`, `CommandOutcome`) types are as load-bearing as a
 * `@throws`.
 *
 * Three shapes a consumer needs are **not** here and that is the §2.6
 * constraint working: `AuditPort` is the kernel's, `TenantContext` is
 * `tenancy`'s and `EventBase` is `events`'. A barrel that re-exported them to
 * save an import line would spend the split option D-160.6 kept open.
 */
const PUBLISHED_COMMANDS_SURFACE: Readonly<Record<string, readonly string[]>> = {
  /** Row 12, plus the shapes `Command`'s own members name. */
  'command.js': [
    'Command',
    'CommandContext',
    'CommandOutcome',
    'CommandEvent',
    'AuditState',
    'CommandActor',
    /** `specs/193-admin-form-extensions/` issue #2080 — `Command.fieldInput`'s shape, which an owner implements. */
    'CommandFieldInput',
  ],
  /** Row 5's "+5" — two of the five. */
  'actor.js': ['resolveCommandActor', 'actorFromContext'],
  /** Row 5's second-largest symbol (51 reaches), plus its input shape. */
  'audit-from-context.js': ['recordAuditFromContext', 'AuditFromContextInput'],
  /**
   * Issues #1961, #2672 — the aggregate ports' caller options: the helper every
   * owner module applies, its options shape and the `source` refusal, which
   * seven modules kept a copy of each.
   */
  'caller-options.js': ['withCallerOptions', 'assertCallerSource', 'CallerOptions'],
  /**
   * Rows 5 and 33 — the class 75 module files name — plus `FieldRuleProbe`, the
   * argument of its `checkFieldRules` (`specs/193-admin-form-extensions/`
   * D-300.95, issue #2156): an argument shape of a published symbol.
   */
  'command-bus.js': ['CommandBus', 'FieldRuleProbe'],
  /** Row 5's "+5" — the undo helper, its parameters and its return. */
  'reversible.js': ['applyUndo', 'RevertRecord', 'RevertHandlers', 'UndoResult'],
  /**
   * `specs/176-command-hooks-outbox/` P2 (`contracts/command-hooks-api.md` §2) —
   * what a hook author writes against: the entry `ctx.commandHooks` takes, the
   * context it is handed, and the `afterCommit` shapes a ref names.
   */
  'hooks/types.js': [
    'CommandHookContext',
    'BeforeCommitHook',
    'CommandHookEntry',
    'AfterCommitContext',
    'AfterCommitHandler',
  ],
  /** The veto class and the composition refusals a hook author meets at boot. */
  'hooks/errors.js': [
    'CommandHookRefusal',
    'UndeclaredHookableActionError',
    'HookPhaseNotOfferedError',
    'DuplicateHookableActionError',
    'DuplicateCommandHookError',
    'HookOwnerNotDependedOnError',
    'UnorderedCommandHooksError',
    'CommandHookOrderContradictionError',
  ],
  /** The running hook, for an owner-side accessor (spec 178). */
  'hooks/origin.js': ['currentCommandHookOrigin', 'CommandHookOrigin'],
  /** 176 P3 — what an `afterCommit` handler throws to dead-letter its row at once. */
  'outbox/errors.js': ['PermanentOutboxFailure'],
  /**
   * `specs/189-command-middleware/` P1 (`contracts/command-middleware-api.md`
   * §2, §3) — what a middleware author writes against: the entry
   * `ctx.commandMiddleware` takes, what `admit` and `observe` receive, and the
   * running middleware's shape.
   */
  'middleware/types.js': [
    'CommandAdmissionMeta',
    'CommandAdmitHandler',
    'CommandMiddlewareCallContext',
    'CommandMiddlewareEntry',
    'CommandMiddlewareOrigin',
    'CommandObserveHandler',
    'CommandRunEntry',
    'CommandRunOutcome',
  ],
  /** The refusal class and the composition refusals a middleware author meets at boot. */
  'middleware/errors.js': [
    'CommandRefusedError',
    'CommandRefusalStatus',
    'UndeclaredCommandMiddlewareError',
    'UnregisteredCommandMiddlewareError',
    'CommandMiddlewarePhaseMismatchError',
    'DuplicateCommandMiddlewareError',
    'CommandMiddlewareOriginError',
    'UnorderedCommandMiddlewareError',
    'CommandMiddlewareOrderContradictionError',
    'StaleCommandMiddlewareOrderError',
    /**
     * `specs/189-command-middleware/` D-296.11 (issue #2161) — what the
     * retention sweep tells an admission refusal of an erasure apart by.
     */
    'isCommandAdmissionRefusal',
  ],
  /** The running middleware, for the re-entry guard's readers. */
  'middleware/origin.js': ['currentCommandMiddlewareOrigin'],
  /**
   * `specs/189-command-middleware/` D-296.12 (issue #2171) — the token an
   * erasure Command carries, and the composition refusal of a grant asked for
   * an undeclared or a foreign erasure.
   */
  'erasure-grant.js': ['ErasureGrant', 'ErasureGrantCompositionError'],
  /**
   * `specs/189-command-middleware/` D-296.14 (issue #2172) — the token a
   * buyer's own storefront Command carries as `Command.buyerSelfService`, and
   * the composition refusal of a grant asked for an undeclared or a foreign
   * action.
   */
  'buyer-self-service-grant.js': ['BuyerSelfServiceGrant', 'BuyerSelfServiceGrantCompositionError'],
  /**
   * `specs/189-command-middleware/` D-296.15 (issue #2207) — the composition
   * refusal of a `buyerSelfServiceCalls` entry or ask a module may not make, or
   * of an owner's check of an action it does not own. The grant type is
   * `@endora-commerce/contracts`' and is not re-exported here.
   */
  'buyer-self-service-call-grant.js': ['BuyerSelfServiceCallGrantCompositionError'],
};

/** `src/http/index.ts` — the `./http` subpath, as MR !880 built it. */
const PUBLISHED_HTTP_SURFACE: readonly string[] = [
  'HttpError',
  'localizableError',
  'LocalizableMessageRef',
  'productAudienceOf',
  'markPersonalisedPricing',
  'StorefrontRevalidator',
  'encodeCursor',
  'decodeCursor',
  // `specs/182-related-payers/` research R-4 — the priced audience every catalogue-pricing route
  // reads, and the one slot its contributor (`carts`) fills. Published beside `productAudienceOf`
  // for the reason it is: one derivation of "who is priced", not one per module.
  'pricedAudienceOf',
  'providePricingSubjectResolver',
  'PricingSubjectResolver',
  // What registering an `/api/v1/admin/*` route without an admin guard throws.
  'AdminRouteWithoutGuardError',
  // The one guard every operator-configured outbound destination goes through — a webhook
  // target, a feed delivery host, a relay address, a server-side tag container: one rule for
  // which addresses a destination may resolve to, and one request that connects only there.
  // The thrown errors and the option and verdict types travel with the functions, or a
  // consumer could not call them.
  'OUTBOUND_ALLOW_LIST_ENV',
  'OUTBOUND_LIMITS',
  'classifyOutboundAddress',
  'isOutboundAddressAllowed',
  'parseOutboundAllowList',
  'outboundAllowListFromEnv',
  'validateOutboundUrl',
  'refuseForbiddenOutboundAddresses',
  'checkOutboundDestination',
  'resolveOutboundHost',
  'outboundFetch',
  'outboundFetchLike',
  'assertOutboundDestination',
  'assertOutboundHost',
  'outboundDestinationSettingValidator',
  'OutboundDestinationRefusedError',
  'OutboundTransferError',
  'OutboundAddressClass',
  'OutboundAllowList',
  'OutboundRefusalReason',
  'OutboundUrlVerdict',
  'OutboundResolver',
  'OutboundResolvedAddress',
  'OutboundGuardOptions',
  'OutboundRequestInit',
  'OutboundFetchOptions',
  'OutboundFieldOptions',
];

/** `src/events/index.ts` — the `./events` subpath, as MR !880 built it. */
const PUBLISHED_EVENTS_SURFACE: readonly string[] = ['EventBus', 'EventBase'];

/**
 * Every name T042c took off the kernel barrel and T042f off the other two, and
 * why it is not published.
 *
 * Four reasons, and the distinction is the point of writing them down:
 *
 *  - **composition** — the host's own composition root calls it, once, and a
 *    packaged module never does. D-45 gives a module one registration pass and
 *    one boot phase, both run by the host; there is no shape in which a module
 *    builds a container, composes a module list or opens the request scope.
 *  - **seam-superseded** — the module-facing spelling is a `ModuleContext`
 *    member (`ctx.worker`, `ctx.subscribe`, `ctx.di.providePort`, `ctx.log`).
 *    Publishing the underlying function re-opens by bare specifier a seam the
 *    context closed, which is §1.4c's argument for the worker wrappers and
 *    `check:subscribe-seam`'s for the subscription one.
 *  - **accidental-reach** — §1.3 classifies it **A** outright.
 *  - **unreached** — a symbol of a **P** file that no module takes. §1.3's
 *    verdict is per file and its symbol column is per symbol; publishing the
 *    rest of a P file's exports because the file is P would publish the
 *    internals of every one of them.
 *
 * **Where "the argument, return and thrown shapes travel too" stops: one hop.**
 * T042f is the first directory where the question had to be answered, because
 * `TenantContext` and `UndoResult` are published shapes whose own members are
 * named types. A direct argument, return or thrown type is published — a
 * `@throws` a caller cannot name is a method a caller cannot call. A type one
 * further in is `unreached` and stays off, because a consumer reads
 * `ctx.mode` and `res.undoStatus` structurally without naming either; the
 * evidence is in the tree, where the one `applyUndo` consumer declares its own
 * `BulkOperationUndoStatus` rather than importing `UndoStatus`. The line is
 * arbitrary in the way every line is, and it is the cheap direction to be wrong
 * in: adding a name to a barrel is not a breaking change, removing one is.
 *
 * The map is keyed by **name alone**, across all five barrels. That is sound
 * only while no two directories publish the same spelling, which is true today
 * and is the reason the per-barrel set comparisons above are the primary
 * ratchet and this is the named half.
 */
const NOT_PUBLISHED: Readonly<Record<string, string>> = {
  // --- composition ------------------------------------------------------
  createRootContainer: 'composition — the host builds the container, once.',
  registerOrm: 'composition — the ORM is a host input; §1.4f keeps `db/` unpublishable.',
  registerValues: 'composition — a root value no module defaults (D-45).',
  getRootContainer: 'composition — the ambient root is the host process, not a module.',
  setRootContainer: 'composition — as above.',
  disposeRootContainer: 'composition — shutdown belongs to the host process.',
  installShutdownDisposal: 'composition — as above.',
  KernelCradle: 'composition — the root container type, not a module context.',
  KernelContainer: 'composition — as above.',
  composeModules: 'composition — the host composes the module list (D-45).',
  ComposedModules: 'composition — the return of `composeModules`.',
  ComposeModulesOptions: 'composition — the argument of `composeModules`.',
  ModuleEntry: 'composition — an entry in the list the host composes.',
  ContributionWindowClosedError:
    'composition — thrown at the root that contributes after the window (D-45).',
  ModuleCompositionError: 'composition — the host attributes a failed boot hook with it.',
  createModuleContext: 'composition — the host constructs the context it hands a module.',
  createModuleRegistrationSink: 'composition — as above.',
  createRegistrationOwnership: 'composition — as above.',
  ModuleContextOptions: 'composition — the argument of `createModuleContext`.',
  ModuleRegistrationSink: 'composition — a `createModuleContext` input.',
  RegistrationOwnership: 'composition — a `createModuleContext` input.',
  requiredModulesFrom: 'composition — `composeModules` refuses before a module registers.',
  capabilityRegistryFrom:
    'composition — `loadModulePresence` derives the families before a module registers (feature 132).',
  ContestedCapabilityError:
    'composition — the refusal is the host’s, before boot: two owners of one capability.',
  absentRequiredModules: 'composition — as above.',
  assertRequiredModulesPresent: 'composition — as above.',
  RequiredModuleAbsentError: 'composition — the refusal is the host’s, before boot.',
  RequiredModule: 'composition — a `requiredModulesFrom` shape.',
  RequiredModuleFinding: 'composition — a `requiredModulesFrom` shape.',
  RequiredModulePresence: 'composition — a `requiredModulesFrom` shape.',
  registerRequestScopeHook: 'composition — the host opens the request scope (FR-020).',
  RequestScopeHookOptions: 'composition — the argument of the above.',
  attachPlatformLogger: 'composition — the host attaches the logger to the app.',
  DefaultChannelReconciler: 'composition — root-composed at boot; a module reads the channel.',
  DefaultChannelReconciliationResult: 'composition — the return of the above.',
  registerSalesChannelResolverMiddleware: 'composition — the host registers the middleware.',
  assertPublicApiBaseUrlConfigured:
    'composition — the production refusal at the top of `composeApp()` (issue #218).',

  // --- seam-superseded --------------------------------------------------
  registerPort: 'seam-superseded — a module registers through `ctx.di.providePort`.',
  moduleLogger: 'seam-superseded — a module logs through `ctx.log`.',
  platformLogger: 'seam-superseded — as above.',
  currentPlatformLogger: 'seam-superseded — as above.',
  DuplicateRegistrationError: 'seam-superseded — raised *at* a module by `ctx.di.register`.',
  ForeignRegistrationError: 'seam-superseded — as above (issue #203).',
  EagerResolutionError: 'seam-superseded — raised at a module resolving during registration.',
  Registration: 'seam-superseded — built through `ctx.asFunction(...)`.',
  RegistrationBuilder: 'seam-superseded — as above.',
  ModuleBootHook: 'seam-superseded — passed to `ctx.onBoot`, whose signature declares it.',

  // --- accidental-reach -------------------------------------------------
  ManifestReconciler: 'accidental-reach — §1.3 row 46; a component does not reach itself.',
  backfillPlaintextSecrets:
    'composition — a boot repair the root runs once; a module writes a secret through its seam.',
  ReconciliationResult: 'accidental-reach — the return of the above.',

  // --- unreached --------------------------------------------------------
  AuditLogService: 'superseded by `AuditPort` (D-160.10) — the class is not published.',
  AuditRedactionService: 'superseded by `AuditRedactionPort` (issue #844) — the class is not published, as `AuditLogService` is not.',
  enterPlatformScope: 'unreached — `enterSystemScope` is the module-facing entry (row 13).',
  getCurrentPlatformScope: 'unreached — no module asks which scope it is in.',
  openPlatformScopeCount: 'unreached — a harness assertion over scope balance.',
  EnterPlatformScopeOptions: 'unreached — the argument of `enterPlatformScope`.',
  PlatformScope: 'unreached — the return of `getCurrentPlatformScope`.',
  SharedDropMarks: 'unreached — the cross-process half of the cache registry.',
  toCachedChannel: 'unreached — how the cache is filled, not how it is read.',
  CachedChannel: 'unreached — as above.',
  SALES_CHANNELS_LRU_TTL_MS: 'unreached — a cache tuning constant no module reads.',
  SETTINGS_LRU_TTL_MS: 'unreached — as above.',
  SettingsCache: 'unreached — a module reads through `settingsReadPort` (§1.4d).',
  SETTING_VALUE_TYPES: 'unreached — the `Setting` column enum, read through the entity.',
  SettingValueTypeDb: 'unreached — as above.',
  decryptSecretValue: 'unreached — the store decrypts; a module writes and asks "is it set?".',
  isSecretEnvelope: 'unreached — as above.',
  SecretEnvelope: 'unreached — as above.',

  // --- tenancy (T042f) --------------------------------------------------
  // The request pipeline: a context is derived server-side from the
  // authenticated actor and established by the host. A module reads it or
  // widens it, and `enterSystemScope` (kernel, row 13) is the module-facing
  // entry for an execution that starts outside a request.
  resolveTenantContext: 'composition — the host derives the context from the authenticated actor.',
  systemTenantContext: 'composition — an input to the escape hatch and the CLI scope entry.',
  orgPinnedTenantContext: 'composition — as above.',
  TenantActorInput: 'composition — the argument of `resolveTenantContext`.',
  CustomerActorInput: 'composition — as above.',
  AdminActorInput: 'composition — as above.',
  AdminScopeInput: 'composition — as above.',
  runWithTenantContext: 'composition — the host establishes the ambient context for a request.',
  runInTenantContext: 'composition — the Fastify callback-style form of the above.',
  enterTenantContext: 'composition — the synchronous form, for a worker bootstrap the host owns.',
  runWithoutTenantContext: 'composition — clearing the context is a harness and host affordance.',
  forkScopedEm: 'composition — the host forks; a module gets `ctx.em` or `CommandContext.em`.',
  // The runtime classification registry: the decorators write into it and
  // attach the MikroORM filters; the host and
  // `check-entity-tenant-classification` read it. A module applies a decorator
  // and never names what it wrote.
  tenantClassifications: 'unreached — the decorators write the registry; the host reads it.',
  ClassificationMeta: 'unreached — a row of that registry.',
  ScopeClass: 'unreached — the `scope` field of a row of that registry.',
  ORG_FILTER: 'unreached — the decorators attach the filter; a module never names it.',
  CUSTOMER_FILTER: 'unreached — as above.',
  withOrgScope:
    'host-only by ruling D-285 (`specs/conventions/module-composition.md` item 10a) — a module ' +
    'uses `withSystemScope` / `enterSystemScope`; revisit when one needs per-organisation pinned work.',
  setEscapeHatchAuditSink: 'composition — the host wires the escape hatch to the audit sink.',
  EscapeHatchAuditRecord: 'composition — the argument of that sink.',
  EscapeHatchAuditSink: 'composition — the type of that sink.',
  TenantScopeMode: 'unreached — a member of `TenantContext`, read as `ctx.mode`, never declared.',
  TenantActor: 'unreached — a member of `TenantContext`, read as `ctx.actor`.',
  TenantImpersonation: 'unreached — as above.',

  // --- commands (T042f) -------------------------------------------------
  CommandBusOptions: 'composition — a root builds the one bus and supplies its metadata resolver.',
  CommandRequestMeta: 'composition — the return of that resolver.',
  // The command registry is a host-owned allow-list of every module's actions,
  // read by `check:command-coverage` and by the undo affordance. No module
  // reaches any of it, and publishing the list would not answer the question a
  // packaged module raises about it — it would let a package read a table it
  // cannot appear in.
  COMMAND_REGISTRY: 'unreached — a host-owned allow-list of actions, not a module-facing API.',
  CommandRegistryEntry: 'unreached — a row of that allow-list.',
  KnownCommandAction: 'unreached — the key space of that allow-list.',
  isRegisteredCommand: 'unreached — read by `check:command-coverage` and the undo affordance.',
  isReversibleCommand: 'unreached — as above.',
  registeredCommandActions: 'unreached — as above.',
  UndoStatus:
    'unreached — a member of `UndoResult`; catalog, its one consumer, reads `res.undoStatus` ' +
    'and declares its own `BulkOperationUndoStatus` for the column.',
  RevertConflict: 'unreached — a member of `UndoResult`, read structurally.',
  RevertConflictReason: 'unreached — a member of `RevertConflict`.',
  shallowFieldEquals: 'unreached — the default for `RevertHandlers.equals`, applied by `applyUndo`.',
};

/**
 * `src/composition/index.ts` — the **`./composition`** subpath (D-160.14,
 * feature 109 T010; `host-package.md` §2.7).
 *
 * It is the sixth subpath the host's `exports` map declares and it is **not**
 * public API. The names below are the platform symbols a composition root needs
 * and no public barrel carries; the original set was derived two independent
 * ways that agree — a parse of the five barrels' `ExportDeclaration` nodes, and
 * a `tsc` compile of 165 one-line consumers (33 names × 5 subpaths) against the
 * built package's `exports` map, which answers 159 errors and six resolutions.
 *
 * **How many that is is not written here** (D-100). It read *"the 27"* three
 * times in this doc block, and the sentence below it recorded the one occasion
 * somebody kept the number true by hand; `specs/110-instance-repository/` T119b
 * added twelve at once, for the application consumers T119's drain measured
 * against the five *published* barrels instead of every subpath the
 * `exports` map declares. The table is the statement of what is on the subpath
 * and a count beside it is a second one waiting to disagree.
 *
 * **Written down here for the same reason the five are**: this record and the
 * barrel are the only two statements of the subpath's contents, and the set
 * comparison below fails in both directions. Adding a symbol to the barrel and
 * not to this record fails; leaving a name here after its export goes fails too.
 * Without it, T010's *"the barrel exports these and only these"* would be a
 * thing a reviewer looked at once.
 *
 * Grouped by the file each name is re-exported out of — the granularity §1.3
 * classifies at, and the granularity the ruling's own table uses.
 */
const HOST_COMPOSITION_SURFACE: Readonly<Record<string, readonly string[]>> = {
  // `specs/110-instance-repository/` T118 (R1.4). Every other entry here is a
  // piece a composition root uses to build a composition; this one **is** the
  // composition, and it is on this subpath for the same reason the pieces are —
  // a module that could name it could compose its siblings.
  //
  // `AppComposition` and `AppOrmLifecycle` are declared beside these four and
  // are not on the barrel: R3.1a's second direction refuses a name no consumer
  // outside the platform imports, and a caller builds that object literal
  // without naming either type.
  'composition/compose-app.ts': [
    'composeApp',
    'ComposeAppHandle',
    'ComposeAppOptions',
    'ComposedAppContext',
  ],
  // Issue #497 — the cursor seal both roots register as the `cursorSeal`
  // value: `composeApp` keyed by the session key, the test kit by its own. A
  // module resolves the value and declares the shape it uses in its cradle, so
  // `CursorSeal` itself is not on the barrel (R3.1a).
  'composition/cursor-seal.ts': ['createCursorSeal'],
  // What an entry point does with a refusal the platform wrote for the
  // operator: `exitOnRefusal` on `composeApp`'s promise in the API and the
  // worker. A scaffolded instance's wiring names it; a module has no process to
  // exit. `refuseOverlaySchema`, which `migrate` called, lost the schema
  // refusal it carried (`specs/190-overlay-full-modules/` FR-037) and stays as a
  // deprecated no-op until a release removes it, so the 0.112.0 `migrate` wiring
  // still loads on the upgrade's first run
  // (`test/unit/cli/previous-wiring-imports.test.ts`).
  'overlay/overlay-schema.ts': ['exitOnRefusal', 'refuseOverlaySchema'],
  'http/server.ts': ['buildServer', 'ModulePlugin'],
  'http/interceptors/index.ts': ['ApiInterceptorRegistry'],
  // T119b. `./http` carries `HttpError` — what a module *raises* — and not the
  // registration that attaches the envelope to an app, because a module owns no
  // app to attach one to. Same reasoning one line down: the proxy trust level is
  // a deployment input, which `buildServer` now reads itself; the parser stays
  // here for an entry written against an earlier release that still calls it
  // (`test/unit/scripts/check-trusted-proxy-entries.test.ts`).
  'http/error-envelope.ts': ['registerErrorEnvelope'],
  'http/trusted-proxy.ts': ['parseTrustedProxy', 'TrustedProxy'],
  // D-229. The liveness probe is the platform's own surface, so a *root* mounts
  // it — `composeApp` and the test kit's `composeTestServer` both put
  // `healthRoutePlugin(...)` at the head of the `modules` array they build —
  // and `healthResponseSchema` is how a caller parses the answer. Neither is on
  // `./http` for the reason `registerErrorEnvelope` is not: a module owns no
  // application to register a route on. The probes factory, the registrar and
  // the three types are host-internal; nothing outside the package builds a
  // probe of its own.
  'http/health.ts': ['healthResponseSchema', 'healthRoutePlugin'],
  'kernel/container.ts': [
    'createRootContainer',
    'registerOrm',
    'registerValues',
    'KernelContainer',
  ],
  'kernel/compose.ts': ['composeModules', 'DecorationRecord', 'ModuleCompositionError', 'ModuleEntry'],
  // T119b. The context the host constructs, the sink it collects a module's
  // registrations in, and the three refusals composition raises. `NOT_PUBLISHED`
  // already gives the first three the reason *composition*, which is this
  // subpath's own word; the decoration errors join them because a decoration is
  // asserted by the composer over a registration a module made, so the throw
  // lands in the root's stack and never in the module's.
  'kernel/module-context.ts': [
    'createModuleContext',
    'createModuleRegistrationSink',
    'createRegistrationOwnership',
    'AmbiguousDecorationError',
    'ForeignDecorationError',
    'PackageDecorationNotOfferedError',
    'ModuleRegistrationSink',
  ],
  'kernel/request-scope-hook.ts': ['registerRequestScopeHook'],
  // The actor → context mapping `composeApp` runs with. The test harness
  // composes through the kit, not `composeApp`, and scopes its requests with
  // this function so it tests the mapping production runs
  // (`specs/203-request-scope-anonymous/`). `adminScopeOrUnresolved` was here
  // while the harness wrote its own admin arm; with that arm gone it has no
  // consumer outside the platform.
  'kernel/actor-tenant-context.ts': ['tenantContextMappingFor'],
  'kernel/logging.ts': ['platformLogger'],
  // T119b. `kernel/public-api-base-url.ts` was here for `absolutizePublicUrl`,
  // and is gone with **D-223**, which took the application's last two reaches
  // for it: `composition.ts` rebased the `pwa` asset bridge's and the
  // transactional-email URL on it, and `assets_library` resolves the origin
  // itself now, so every URL it returns is already absolute. `./kernel` still
  // carries `RequireAdminFactory` and `PublicApiBaseUrlNotConfiguredError`,
  // which are what a module reads.
  //
  // `kernel/ports/require-admin.ts` went the same way for `AdminActorPromotion`
  // with T118c's `mfaActorBridge` drain. This table and the barrel are
  // reconciled both ways, so a name with no consumer outside the platform
  // belongs to neither, and each such merge request is correct alone: one adds
  // the name because a consumer exists, the next removes the consumer.
  'kernel/lifecycle/registry-cache.ts': ['registryCache', 'publishStateChanged'],
  'kernel/lifecycle/activation-resolver.ts': ['activationDeclarationsFrom'],
  'kernel/lifecycle/required-modules.ts': ['requiredModulesFrom'],
  // `specs/176-command-hooks-outbox/` P2 — the registry a root builds once and
  // hands its `CommandBus` and `composeModules`, and the two derivations it is
  // sealed against. Beside `requiredModulesFrom` for its reason; the test kit's
  // `composeTestServer` and its `command-hooks` helper are the consumers.
  'commands/hooks/registry.ts': ['CommandHookRegistry'],
  // `specs/189-command-middleware/` D-296.15 — `buyerSelfServiceCallsFrom`, the
  // callers' calls; `composeTestServer` and the backend helpers are its consumers.
  // Issue #2574 — `keepNetworkDetailsObjectTypesFrom`, the list a root hands its
  // `CommandBus`; `composeTestServer` is its consumer.
  'kernel/lifecycle/command-hook-inputs.ts': [
    'buyerSelfServiceActionsFrom',
    'buyerSelfServiceCallsFrom',
    'commandMiddlewareFrom',
    'hookableActionsFrom',
    'keepNetworkDetailsObjectTypesFrom',
    'moduleDependencyClosureFrom',
  ],
  // `specs/189-command-middleware/` P1 — the command-middleware registry, beside
  // the hook registry for its reason; the test kit's `composeTestServer` and
  // its `command-middleware` helpers are the consumers.
  'commands/middleware/registry.ts': ['CommandMiddlewareRegistry'],
  // `specs/189-command-middleware/` D-296.12 — the erasure-grant registry,
  // beside the middleware registry for its reason; the test kit's
  // `composeTestServer`, `composeModuleForTest` and `command-middleware`
  // helpers are the consumers.
  'commands/erasure-grant.ts': ['ErasureGrantRegistry'],
  // Issue #3915 — what a root judges the erasure passes against, and the
  // registry the test kit's `composeModuleForTest` builds for one module.
  'kernel/erasure-pass.ts': ['ErasurePassRegistry', 'erasurePassDeclarationsFrom'],
  // `specs/189-command-middleware/` D-296.14 — the buyer-self-service grant
  // registry, beside the erasure-grant registry for its reason; the test kit's
  // `composeTestServer`, `composeModuleForTest` and `sealedBuyerSelfServiceGrants`
  // are the consumers.
  'commands/buyer-self-service-grant.ts': ['BuyerSelfServiceGrantRegistry'],
  // `specs/189-command-middleware/` D-296.15 — the buyer-self-service call grant
  // registry, beside the owner grants' for its reason. No root builds one
  // (`composeModules` seals its own); the test kit's `composeModuleForTest` and
  // `sealedBuyerSelfServiceCallGrants`, and the backend helpers, are the consumers.
  'commands/buyer-self-service-call-grant.ts': ['BuyerSelfServiceCallGrantRegistry'],
  // `specs/187-side-table-extensions/` B1 — the side-table loader registry and
  // the reads service a root registers over it, beside the middleware registry
  // for its reason; the test kit's `composeTestServer` is the consumer.
  // Issue #2078 — and the permission vocabulary its seal judges a
  // `readPermission` against.
  'kernel/entity-extensions/registry.ts': ['EntityExtensionLoaderRegistry', 'entityExtensionDeclarationsFrom', 'entityExtensionPermissionsFrom'],
  'kernel/entity-extensions/reads.ts': ['createEntityExtensionReads'],
  // Issue #2078 — `admin_roles`' checker over a composed container, which a
  // root hands the schema-extension reads it registers (a request's platform
  // scope cannot resolve it); the test kit's `composeTestServer` is the consumer.
  'kernel/forms/permissions.ts': ['containerPermissionChecker'],
  // `specs/193-admin-form-extensions/` WP-B — the form registry a root builds
  // once and hands `composeModules`, and the declarations it is sealed against,
  // beside the loader registry for its reason; the test kit's
  // `composeTestServer` is the consumer.
  'kernel/forms/registry.ts': ['FormRegistry'],
  'kernel/forms/inputs.ts': ['formDeclarationsFrom'],
  // `specs/188-policy-points/` WP-A — the policy registry a root builds once and
  // hands `composeModules`, and the two declarations it is sealed against,
  // beside the form registry for its reason; the test kit's `composeTestServer`
  // and its `policies` helpers are the consumers.
  'kernel/policies/registry.ts': ['PolicyRegistry', 'policyContributionsFrom', 'policyPointsFrom'],
  // `specs/176-command-hooks-outbox/` P3 — the outbox's host half. Both roots
  // build the wake-up they hand their `CommandBus`; the generated entity
  // registry names the entity class (`ModuleRegistration`'s reason, below);
  // the store, the drain and one tick are what the integration tests drive
  // against Postgres, since the shared test server runs no worker.
  'commands/outbox/wake.ts': ['createCommandOutboxWake'],
  'commands/outbox/command-outbox-entry.entity.ts': ['CommandOutboxEntry'],
  'commands/outbox/store.ts': ['PostgresOutboxStore'],
  'commands/outbox/drain.ts': ['drainCommandOutbox'],
  'commands/outbox/drain-worker.ts': ['runCommandOutboxDrainTick'],
  // `specs/192-organization-merge/` — the record merge's host half: the registry
  // a root hands `composeModules`, the declarations it is sealed against, the
  // runtime both roots build (the test kit's `composeTestServer` and the
  // backend harness are the consumers), the entity classes the generated
  // registry names, and the kernel's own participations the static check reads.
  'kernel/merge/registry.ts': ['RecordMergeRegistry'],
  'kernel/merge/declarations.ts': ['mergeDeclarationsFrom'],
  'kernel/merge/runtime.ts': ['createRecordMergeRuntime', 'RecordMergeRuntime'],
  'kernel/merge/completeness.ts': ['KERNEL_MERGE_PARTICIPATIONS'],
  'kernel/merge/record-merge.entity.ts': ['RecordMerge'],
  'kernel/merge/record-merge-step.entity.ts': ['RecordMergeStep'],
  'kernel/merge/record-merge-lock.entity.ts': ['RecordMergeLock'],
  'kernel/erasure-pass-run.entity.ts': ['ErasurePassRunRecord'],
  // Feature 132. The derivation and its refusal sit beside the two above for the
  // same reason: a root calls them once, before the first module registers, and a
  // module never does — it reads the result through `effectiveState`, which is on
  // `./kernel`. The three *shapes* are published there for the same reason;
  // `NOT_PUBLISHED` is keyed by name alone, so they are not repeated here.
  'kernel/lifecycle/capability-registry.ts': ['capabilityRegistryFrom'],
  // `specs/110-instance-repository/` T119c — the one entry here that is an
  // **entity class**, and the one whose consumer is a generated artefact.
  // `host-package.md` §1.3 classifies `ModuleRegistration` **A**, and this is
  // that classification applied rather than revised: **A** means *not public
  // API*, and this subpath is not public API. `./kernel` would have been the
  // revision — it would let all seventy module packages name the row that
  // records whether their siblings are installed, which is the reach §1.3
  // refused, and the registry cache a root primes off those rows is two entries
  // above on this same barrel.
  //
  // Its consumer is `backend/src/db/entities-registry.generated.ts`, which hands
  // the class to MikroORM. That is the whole reason it needed an address: the
  // other five platform entity classes were on `./kernel` already, this one was
  // on nothing, and the generator therefore spelled **all six** by relative path
  // into `packages/platform/dist/` — a specifier that resolves in this checkout
  // and in no client's. One export here retired six re-export shims.
  'kernel/lifecycle/module-registration.entity.ts': ['ModuleRegistration'],
  /**
   * `specs/178-extensible-columns/` FR-022 — the ledger row, on this subpath for
   * `ModuleRegistration`'s reason: the generated entity registry must name it
   * and no module may.
   */
  'kernel/schema-extensions/schema-extension-element.entity.ts': ['SchemaExtensionElement'],
  'kernel/settings/compose.ts': ['composeSettingsKernel', 'SettingsKernel'],
  'kernel/settings/manifest-reconciler.ts': ['ManifestReconciler'],
  // Issue #700 — the boot step that encrypts any plaintext a `secret` setting
  // still stores. `composeApp` runs it; the integration test that proves no
  // plaintext survives in either table or the cache calls it the same way.
  'kernel/settings/plaintext-secret-backfill.ts': ['backfillPlaintextSecrets'],
  'kernel/sales-channels/compose.ts': ['composeSalesChannelsKernel', 'SalesChannelsKernel'],
  'kernel/sales-channels/default-channel-reconciler.ts': ['DefaultChannelReconciler'],
  // T118 — `createRequestLanguageResolver` was here and is not: the assembly
  // that constructed it in both roots is one platform function now, so no
  // composition root names the resolver and R3.1a's second direction — a name
  // no consumer imports is surface parked against a future need — takes it off.
  // The assembly replaced it one for one; the size of the table is derived and
  // deliberately not recorded beside it (D-100, and see the doc block above).
  'kernel/i18n/error-envelope-options.ts': ['composeErrorEnvelopeOptions'],
  'kernel/audit/audit-log-service.ts': ['AuditLogService'],
  // Issue #844 — the redaction port's implementation, beside the writer's, for
  // the same reason: the composition root constructs it, and the integration
  // test that drives it against PostgreSQL constructs it the same way.
  'kernel/audit/audit-redaction-service.ts': ['AuditRedactionService'],
  'tenancy/scoped-em.ts': ['forkScopedEm'],
  'tenancy/resolve-tenant-context.ts': ['resolveTenantContext', 'systemTenantContext'],
};

/** The repository root, from the platform sources this file already reads. */
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/**
 * The subpaths the `exports` map declares and no barrel carries — D-160.14's
 * third state, where `node` and `tsc` resolve the specifier and
 * `check:platform-surface` refuses a *module* that names it.
 *
 * **Not written here.** It was a `Set` of bare names in this file and a second,
 * `./`-prefixed one in `test/unit/packages/host-package.test.ts`, and the
 * reasons — the load-bearing part, the class being a judgement about who may
 * name a surface — were prose in one of the two. `specs/115-lifecycle-container-move/`
 * Phase 2 moved the answer to `scripts/lib/platform-surface.ts`, keyed by
 * subpath and valued by its reason, so there is one home and a member cannot
 * arrive without one.
 *
 * The generalisation matters more than the deduplication. This file's
 * reconciliation read `subpath !== 'composition'` while there was one exception.
 * `contracts/operator-half.md` R5.3: *"the literal is written for exactly one
 * exception and must be generalised before a second can exist; leaving it and
 * special-casing `lifecycle` beside it would be the same mistake twice."* None
 * of them may be folded into {@link PUBLISHED_SUBPATHS} — that list is keyed by
 * target *file* with no subpath dimension, so an entry there publishes every
 * symbol of the file for a module's relative reach as well, and, the check
 * reporting `violations=0`, would change nothing it prints.
 */
const HOST_INTERNAL_SUBPATHS: ReadonlySet<string> = new Set(
  Object.keys(HOST_INTERNAL_SUBPATH_REASONS),
);

/**
 * Every first-party TypeScript source in the checkout **outside the platform**,
 * keyed by repo-relative path.
 *
 * The population is the workspace's own members, read off `pnpm-workspace.yaml`
 * rather than a list of directories written here — so a member added later is a
 * consumer this walk sees. The platform is excluded because the question is
 * whether anything *outside* it names the subpath: the barrel re-exporting a
 * symbol its own directory declares is not a consumer of it.
 */
function firstPartySourcesOutsideThePlatform(): ReadonlyMap<string, string> {
  const members = workspaceMembers(REPO_ROOT, nodeWorkspaceFs());
  const platformRoot = platformSourceRootOf(members);
  const out = new Map<string, string>();
  // The walk reads a live checkout while other test files run beside it, and
  // some of them write a fixture into the test tree and delete it again —
  // `check-module-boundary.test.ts`' `ledger-shard-fixture-*`, which has to sit
  // there for its shards to resolve as real ones. An entry listed and then gone
  // before it is read is such a fixture, not a consumer: it is skipped, and
  // only that `ENOENT` is. Anything else still throws. On 2026-09-30 the race
  // turned `test:unit:fast` red on a branch whose change touched neither file.
  const vanished = (error: unknown): boolean =>
    (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (vanished(error)) return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue;
      if (entry.name.endsWith('.d.ts')) continue;
      if (platformRoot !== null && full.startsWith(platformRoot)) continue;
      let text: string;
      try {
        text = readFileSync(full, 'utf8');
      } catch (error) {
        if (vanished(error)) continue;
        throw error;
      }
      out.set(full.slice(REPO_ROOT.length), text);
    }
  };
  for (const member of members) {
    if (!existsSync(member.dir)) continue;
    walk(member.dir);
  }
  return out;
}

/**
 * The TypeScript files `endora new instance` **renders into a client's tree**,
 * keyed by the path each is written to.
 *
 * ## Why the walk above is not the whole population
 *
 * A consumer of a host-internal subpath does not have to be a file somebody
 * committed. `runInstanceOperatorCommand` arrived on the `./lifecycle` barrel in
 * `fix/instance-wiring-operator-runtime` because the operator runtime an
 * instance used to receive as ninety rendered lines is platform logic, and the
 * merge request that moved it took A14's client wiring from 248 lines to 176,
 * under R1.4's bound of 250. The name *is* imported — by
 * `backend/src/module-commands/runtime.ts`, in every tree the command writes —
 * and the walk above sees none of it, because that file exists in this
 * repository only as a template literal. The ratchet read the name as parked and
 * `master` went red over the most widely consumed symbol on the barrel.
 *
 * So the population is *first-party consumers outside the platform*, and a file
 * a first-party generator writes into a client's tree is one of those. Reading
 * it is what makes the rule's implementation match the rule's intent, and it is
 * what stops the next symbol that exists for an instance alone from being red on
 * the day it lands.
 *
 * ## It is the **rendered** tree, never the template's source text
 *
 * `planInstance` is called and its output is read. The tempting shortcut — grep
 * `template.ts` for the import lines it emits — is the version of this that is
 * satisfied by accident: that file's text is full of prose naming these symbols,
 * of specifiers spelled `${scope}platform/…` that resolve for nobody, and of
 * fragments no input renders. What a client receives is the render, and the
 * render is what is read here.
 *
 * ## One reader, and the population is refused rather than shrunk
 *
 * The rendered files enter as **text**, through the same {@link subpathNamesIn}
 * every on-disk source goes through. A second reader over the generated half
 * would be two answers to *"what does this file import"*, and their disagreement
 * would be invisible in precisely the direction that licenses parked surface.
 *
 * `planInstance` rendering nothing, or rendering a tree that names the host
 * nowhere, would shrink the population silently and report every name on the
 * barrel as parked — a finding about this function wearing the costume of a
 * finding about the barrel, which is issue #113's shape. Both are refused in
 * {@link consumerSourcesOutsideThePlatform}.
 */
function generatedInstanceSources(): ReadonlyMap<string, string> {
  // The scope is the host's own name minus its last segment, so nothing here
  // spells a scope D-161 is still renaming — and a render whose specifiers stop
  // matching the walk is the refusal below rather than a silent shrink.
  const hostName = platformPackageNameOf(workspaceMembers(REPO_ROOT, nodeWorkspaceFs()));
  const scope = hostName === null ? null : `${hostName.split('/')[0] ?? ''}/`;
  if (scope === null) return new Map();
  // A complete instance — every member written, so every wiring file is
  // rendered. The values are a fixture and deliberately not read off this
  // checkout: what is asserted is which *names* the rendered wiring imports, and
  // no version, range or module id below changes one of them.
  const plan = planInstance({
    name: 'acme-shop',
    deployment: 'acme-shop',
    scope,
    platformVersion: '1.2.3',
    enginesNode: '>=22.17.0',
    packageManager: 'pnpm@9.15.0',
    modules: [{ id: 'settings', packageName: `${scope}mod-settings`, version: '0.4.5' }],
    adminShellVersion: '4.5.6',
    adminKitVersion: '4.5.6',
    adminRanges: new Map([
      ['react', '^19.0.0'],
      ['react-dom', '^19.0.0'],
      ['vite', '^7.3.2'],
      ['@vitejs/plugin-react', '^5.2.0'],
      ['tailwindcss', '^4.2.4'],
      ['@tailwindcss/vite', '^4.2.4'],
    ]),
    adminPeers: new Map(),
    cliVersion: '1.2.3',
    docsRanges: new Map([
      ['@docusaurus/core', '^3.10.0'],
      ['@docusaurus/preset-classic', '^3.10.0'],
    ]),
    declaredRanges: new Map([['typescript', '^5.9.3']]),
    registry: null,
    npmrc: null,
    topology: 'single-host',
    declared: [],
    existingEnv: '',
    generated: new Map(),
  });
  const out = new Map<string, string>();
  for (const file of plan.files) {
    if (!file.path.endsWith('.ts') && !file.path.endsWith('.tsx')) continue;
    if (file.path.endsWith('.d.ts')) continue;
    // Pathed so a failure message says where the text came from. No such file is
    // on disk in this checkout, and a reader who greps for it has to be told so.
    out.set(`<endora new instance>/${file.path}`, file.content);
  }
  return out;
}

/**
 * Every first-party consumer of the host outside the platform: the sources on
 * disk, plus the tree `endora new instance` writes.
 *
 * One map, because each ratchet below asks one question — *does anything outside
 * the platform name this symbol?* — and the answer does not depend on whether a
 * human or a generator typed the import.
 */
function consumerSourcesOutsideThePlatform(): ReadonlyMap<string, string> {
  const sources = new Map(firstPartySourcesOutsideThePlatform());
  const generated = generatedInstanceSources();
  expect(
    generated.size,
    '`planInstance` rendered no TypeScript file — the generated half of the population is ' +
      'blind rather than empty, and every name only an instance imports would read as parked',
  ).toBeGreaterThan(0);
  const subpaths = platformSubpathsOf(workspaceMembers(REPO_ROOT, nodeWorkspaceFs())).map(
    (subpath) => subpath.replace(/^\.\/?/, ''),
  );
  expect(
    [...generated.values()].flatMap((text) =>
      subpaths.flatMap((subpath) => subpathNamesIn(text, subpath)),
    ),
    'the rendered instance tree names no host subpath at all — the scope, the specifier ' +
      '`subpathNamesIn` reads, or the wiring itself has moved',
  ).not.toEqual([]);
  for (const [path, text] of generated) sources.set(path, text);
  // An instance upgraded from an earlier release runs its first `setup` on that
  // release's wiring, so what a recorded rendering imports is still consumed
  // (`helpers/previous-wiring.ts`). Derived, not listed: a name kept only for
  // it leaves the population with the entry that recorded it.
  for (const rendering of previousBackendWiring()) {
    sources.set(`previous-wiring:${rendering.release}:${rendering.path}`, rendering.content);
  }
  return sources;
}

/**
 * Every name a file **names** through `<host>/<subpath>` — imported, or
 * re-exported with `export … from`, which is the shape a binding at a kept path
 * writes (`specs/115-lifecycle-container-move/` Phase 3). Reading only the first
 * shape would report a consumer that forwards a symbol under its own path as
 * naming nothing, which is exactly what a host-internal subpath's first
 * consumers do.
 *
 * **And a namespace import, through the members it reads** (Phase 6). The
 * generated composition writes `import * as module0 from '…/lifecycle'` and then
 * `module0.registerModule` — one specifier per module, uniform across all
 * seventy, and a shape the generator writes rather than one an author chose. It
 * names no symbol in its import clause, so this reader saw it as naming
 * *nothing*, and `registerModule` read as parked in the merge request that first
 * made the generated artefact a consumer of this subpath.
 *
 * The alternative — treating a namespace import as naming the whole barrel — was
 * refused: it excuses every symbol on it for one `import *` anywhere, which is
 * this ratchet made vacuous. So the alias is bound and its **member reads** are
 * collected, which is exactly what the file consumes. A member reached any other
 * way than a direct `alias.name` is not seen, and that blindness is in the safe
 * direction: it reports a name as parked, never as used.
 */
function subpathNamesIn(text: string, subpath: string): string[] {
  const names: string[] = [];
  const pattern = new RegExp(
    String.raw`(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'@endora-commerce/platform/${subpath}'`,
    'g',
  );
  for (const match of text.matchAll(pattern)) {
    for (const raw of (match[1] ?? '').split(',')) {
      const name = raw
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0]
        ?.trim();
      if (name !== undefined && name !== '') names.push(name);
    }
  }
  const namespaced = new RegExp(
    String.raw`import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*'@endora-commerce/platform/${subpath}'`,
    'g',
  );
  for (const match of text.matchAll(namespaced)) {
    const alias = match[1];
    if (alias === undefined) continue;
    for (const read of text.matchAll(new RegExp(String.raw`\b${alias}\.([A-Za-z_$][\w$]*)`, 'g'))) {
      const name = read[1];
      if (name !== undefined) names.push(name);
    }
  }
  return names;
}

/**
 * The two classes of declared subpath, reconciled against the manifest in both
 * directions (D-160.14; `specs/115-lifecycle-container-move/contracts/operator-half.md`
 * R5.3).
 *
 * This lived inside the `./composition` block and asked one question — *is
 * `composition` declared and unpublished?* — with the exception written into the
 * filter as a literal. That shape answers for the member somebody remembered,
 * which is how a subpath in **neither** class could be declared with nothing to
 * say so, and why the generalisation had to precede a third member rather than
 * accompany it.
 *
 * §2.7.5(a) is why the two lists stay two: `PlatformSurface.published` is keyed
 * by target file with no subpath dimension, so an entry there would publish
 * `composeModules` out of `kernel/compose.ts` for every reach at that file — a
 * module's relative `../../src/kernel/compose.js` included — and, the check
 * reporting `violations=0`, would change nothing it prints. A blindness that
 * arrives green.
 */
describe('the `exports` map is published ∪ host-internal, and nothing else', () => {
  const declared = (): readonly string[] =>
    platformSubpathsOf(workspaceMembers(REPO_ROOT, nodeWorkspaceFs()));

  it('declares every host-internal subpath, and publishes none of them', () => {
    // Direction one: a member of the class the map does not declare. It would
    // resolve for nobody — the host's own reach included — while every list in
    // the estate agreed it was fine.
    for (const subpath of HOST_INTERNAL_SUBPATHS) {
      expect(declared(), subpath).toContain(subpath);
      expect(PUBLISHED_SUBPATHS, subpath).not.toContain(subpath);
    }
    expect(HOST_INTERNAL_SUBPATHS.size, 'the class is empty — the reconciliation below is vacuous')
      .toBeGreaterThan(0);
  });

  it('declares no subpath that is neither published nor host-internal', () => {
    // Direction two, and the one the literal could not ask. A subpath added to
    // the manifest and to neither class is public API by resolution and by no
    // decision — which is the state `./lifecycle` was in for the length of one
    // commit while this feature's red proof was being taken.
    expect([...PUBLISHED_SUBPATHS].sort()).toEqual(
      declared()
        .filter((subpath) => !HOST_INTERNAL_SUBPATHS.has(subpath))
        .sort(),
    );
  });

  it('records why each host-internal subpath is not public API', () => {
    // The reason is the member. A set of bare names is a list somebody grows,
    // and the whole of this class is a judgement about who may name a surface,
    // which no name records. Held to a sentence rather than to a string so that
    // `''` and a placeholder are both failures.
    for (const [subpath, reason] of Object.entries(HOST_INTERNAL_SUBPATH_REASONS)) {
      expect(reason.length, subpath).toBeGreaterThan(80);
    }
  });
});

describe('`./composition`, the subpath no module may name (D-160.14)', () => {
  const barrel = 'composition/index.ts';
  const expected = [...new Set(Object.values(HOST_COMPOSITION_SURFACE).flat())].sort();

  it('exports exactly the symbols the ruling names, and nothing else', () => {
    // Both directions in one comparison, which is what makes T010's "the barrel
    // exports these and only these" an assertion rather than a review.
    //
    // **The count is derived, not written** (D-100). It read `27` and was
    // decremented and re-incremented by hand twice — once when T118 took
    // `createRequestLanguageResolver` off and put the assembly on. A number in
    // the assertion is a second statement of what the table above already says,
    // and the two disagree the first time somebody edits one of them. What is
    // asserted instead is that the table is not empty, which is the vacuous
    // state a derived count would otherwise hide.
    expect([...new Set(barrelExports(barrel))].sort()).toEqual(expected);
    expect(expected.length, 'the attribution table is empty').toBeGreaterThan(0);
  });

  it('exports each name out of the file the ruling attributes it to', () => {
    const parsed = parseBarrel(readFileSync(join(SRC, barrel), 'utf8'), barrel);
    const byFile: Record<string, string[]> = {};
    for (const symbol of parsed.published) (byFile[symbol.target] ??= []).push(symbol.name);
    for (const names of Object.values(byFile)) names.sort();
    const sorted = Object.fromEntries(
      Object.entries(HOST_COMPOSITION_SURFACE).map(([file, names]) => [file, [...names].sort()]),
    );
    expect(byFile).toEqual(sorted);
  });


  /**
   * R3.1a — the subpath is the *whole* of a symbol's reachability. A symbol
   * graduates to a public barrel in the merge request that first gives it a
   * module-package production consumer, and it leaves this barrel in the same
   * merge request. Two homes would be two answers to "is this public API?".
   */
  it('shares no symbol with a public barrel', () => {
    const publicNames = new Set(PUBLISHED_SUBPATHS.flatMap((s) => barrelExports(barrelKeyOf(s))));
    expect(expected.filter((name) => publicNames.has(name))).toEqual([]);
  });

  /**
   * The second direction, and R3.3a is why it can exist at all: nothing outside
   * the platform could name this subpath until T011a rewrote
   * `backend/test/helpers/test-server.ts`'s 27 shim declarations to it. A
   * ratchet whose population is empty on the day it lands reports green over
   * nothing, which is issue #113's shape.
   *
   * So: a name on the barrel that no first-party source imports is a finding —
   * the subpath is not a place to park surface against a future need — and a
   * name imported from it that the barrel does not carry is one too. The second
   * is `tsc`'s answer as well, and it is asserted here because this file is
   * where the population is derived and a consumer outside this repository gets
   * no `tsc` run of ours.
   */
  it('carries exactly the names its consumers outside the platform import', () => {
    const sources = consumerSourcesOutsideThePlatform();
    expect(sources.size, 'the walk opened no first-party source').toBeGreaterThan(1000);

    const imported = new Map<string, string[]>();
    for (const [file, text] of sources) {
      for (const name of subpathNamesIn(text, 'composition')) {
        (imported.get(name) ?? imported.set(name, []).get(name)!).push(file);
      }
    }
    expect(
      [...imported.keys()],
      'no first-party source imports the subpath — the ratchet below would be vacuous',
    ).not.toEqual([]);

    expect([...imported.keys()].sort()).toEqual(expected);
  });
});

/**
 * `./lifecycle`, the third host-internal subpath (`specs/115-lifecycle-container-move/`,
 * D115-4; `contracts/operator-half.md` §5).
 *
 * ## Why this ratchet is derived where `HOST_COMPOSITION_SURFACE` is written down
 *
 * R5.4 asks for `HOST_COMPOSITION_SURFACE`'s instrument: a per-file symbol map,
 * both directions asserted. The map is written by hand there because the 27
 * symbols were **ruled on** — D-160.14 names each one, and a written list is
 * what makes a twenty-eighth a review event.
 *
 * Here the barrel's contents are not a ruling, they are a **consequence**, and
 * writing the consequence down would be the shape D-100 is about. So the
 * expected set is derived from the consumers: every name a first-party source
 * outside the platform imports through `@endora-commerce/platform/lifecycle`,
 * and nothing else.
 *
 * ## The population moved once, in Phase 7, and the move is the design
 *
 * Until this feature's test drain the subpath had almost no consumers, by
 * construction: the application reached this surface through fifteen re-export
 * shims spelling `export * from '…/packages/platform/dist/lifecycle/…'`, so a
 * consumer ratchet would have been green over nothing — issue #113's shape.
 * What stood in its place was a ledger-derived one: each shim holds its
 * target's **whole namespace**, so the barrel had to carry every name each
 * reached file exports or the shim could not retire onto it, and the expected
 * set was a function of `RELATIVE_HOST_REACHES` and the files it named.
 *
 * Phase 6 retired the production reaches and Phase 7 the 112 test ones, and the
 * last nine shims went with them. That derivation therefore has **no
 * population left** — no ledgered reach names a platform lifecycle file, and
 * none ever will again, because the address exists. Keeping it would be a
 * comparison of nothing to nothing dressed as a guard, which is the failure the
 * ledger half's own vacuous-pass check refused; the honest population is now
 * the consumers — the backend test tree, the five `module:*` entry points, the
 * manifest-registry binding and both generated artefacts. **How many files that
 * is is not written here** (D-100): this sentence read *50 test files* and
 * `specs/110-instance-repository/` T119a moved eight of them into the package,
 * where they name their subjects relatively, which cost the barrel six names in
 * the same merge request — `acquireLifecycleLock`, `LifecycleLockError`,
 * `LedgerInput`, `DiscoveredManifestEntry`, `OverlayModuleFound` and
 * `PackageModuleFound`. That is this ratchet working, and a count beside it is
 * a second statement of the population waiting to disagree with the walk.
 *
 * ## What the one remaining direction pair catches
 *
 *  - **A name on the barrel that no first-party source outside the platform
 *    imports** is surface parked against a future need, which is precisely what
 *    R5.4 forbids. 28 names left in the same merge request that drained the
 *    ledger — every one of them a symbol that was here only because a shim's
 *    `export *` yielded it, and that nobody had ever asked for by name.
 *  - **A name imported from the subpath that the barrel does not carry** is a
 *    consumer that cannot compile. `tsc` answers that here too; it is asserted
 *    because this file is where the population is derived, and a consumer
 *    outside this repository gets no `tsc` run of ours.
 */
describe('`./lifecycle`, the operator surface no module may name (D115-4)', () => {
  const barrel = 'lifecycle/index.ts';

  const parsed = (): ReturnType<typeof parseBarrel> =>
    parseBarrel(readFileSync(join(SRC, barrel), 'utf8'), barrel);

  it('carries exactly the names its consumers outside the platform import', () => {
    const sources = consumerSourcesOutsideThePlatform();
    expect(sources.size, 'the walk opened no first-party source').toBeGreaterThan(1000);

    const imported = new Set<string>();
    for (const [, text] of sources) {
      for (const name of subpathNamesIn(text, 'lifecycle')) imported.add(name);
    }
    // The vacuous-pass guard, and it is the one that matters now that the
    // population is the consumers: a walk that stopped seeing the specifier
    // would report every name on the barrel as parked, which is a finding about
    // the walk wearing the costume of a finding about the barrel.
    expect(
      [...imported],
      'no first-party source imports the subpath — this ratchet would be vacuous',
    ).not.toEqual([]);

    expect([...new Set(barrelExports(barrel))].sort()).toEqual([...imported].sort());
  });

  it('is read in full, so a name is never dropped by the parse', () => {
    // `export *` is how a shim is written, and it is exactly what this barrel
    // may not be: `parseBarrel` reports it as unreadable, and a barrel whose
    // names cannot be enumerated is one no `exports` map can be judged against.
    expect(parsed().unreadable).toEqual([]);
  });

  it('shares no symbol with a published barrel or with `./composition`', () => {
    // R5.5 — a symbol has one home, and graduates to a public barrel in the
    // merge request that first gives it a module-package production consumer,
    // leaving this one in the same merge request. Two homes would be two answers
    // to "is this public API?", and between two host-internal barrels it would
    // also be two answers to "which of them owns this".
    const mine = new Set(barrelExports(barrel));
    const elsewhere = new Set([
      ...PUBLISHED_SUBPATHS.flatMap((s) => barrelExports(barrelKeyOf(s))),
      ...barrelExports('composition/index.ts'),
    ]);
    expect([...mine].filter((name) => elsewhere.has(name)).sort()).toEqual([]);
  });
});

/**
 * `./demo`, the demo-data layer's own host-internal subpath
 * (`specs/110-instance-repository/` T119b; feature 113 Phase 0, D-209).
 *
 * ## Why it is derived and not written down
 *
 * `./lifecycle`'s reasoning, unchanged: `HOST_COMPOSITION_SURFACE` is a written
 * table because D-160.14 **ruled on** each of its names, and a written list is
 * what makes the next one a review event. Nothing ruled on the demo layer's
 * exports — they are a consequence of what a host CLI has to call to run a demo,
 * so writing the consequence down would be the shape D-100 is about. The
 * expected set is therefore the consumers': every name a first-party source
 * outside the platform imports through `@endora-commerce/platform/demo`, and
 * nothing else.
 *
 * ## The population is not empty on the day the ratchet lands, and that is the point
 *
 * A consumer ratchet over a subpath nothing names yet is green over nothing —
 * issue #113's shape, and the reason `./lifecycle`'s could not be written this
 * way until its shims were drained. This one arrives *with* its consumers,
 * because the merge request that declares the subpath is the merge request that
 * deletes `backend/src/demo/index.ts` and re-points the five application files
 * and three test files that reached through it.
 *
 * It cost the barrel eighteen names in that same merge request — `planDemoRun`,
 * `classifySeedTarget`, `createDemoPackageResolver`, `DemoRunFailedError`, the
 * plan and run-result shapes — every one of them a name that had never been
 * reachable from outside the platform at all, because the directory had no
 * address. That is this ratchet doing the job R5.4 asks of it: a subpath is not
 * a place to park surface against a future need, and the day a directory gets an
 * address is the day its whole export list would otherwise become one.
 */
describe('`./demo`, the demo-data surface no module may name', () => {
  const barrel = 'demo/index.ts';

  const parsed = (): ReturnType<typeof parseBarrel> =>
    parseBarrel(readFileSync(join(SRC, barrel), 'utf8'), barrel);

  it('carries exactly the names its consumers outside the platform import', () => {
    const sources = consumerSourcesOutsideThePlatform();
    expect(sources.size, 'the walk opened no first-party source').toBeGreaterThan(1000);

    const imported = new Set<string>();
    for (const [, text] of sources) {
      for (const name of subpathNamesIn(text, 'demo')) imported.add(name);
    }
    // The vacuous-pass guard: a walk that stopped seeing the specifier would
    // report every name on the barrel as parked, which is a finding about the
    // walk wearing the costume of a finding about the barrel.
    expect(
      [...imported],
      'no first-party source imports the subpath — this ratchet would be vacuous',
    ).not.toEqual([]);

    expect([...new Set(barrelExports(barrel))].sort()).toEqual([...imported].sort());
  });

  it('is read in full, so a name is never dropped by the parse', () => {
    expect(parsed().unreadable).toEqual([]);
  });

  it('shares no symbol with a published barrel or with the other host-internal ones', () => {
    // R5.5 — a symbol has one home. Between two host-internal barrels the
    // question is not "is this public API?" but "which of them owns this", and
    // two answers to that is how a consumer comes to import one name by two
    // addresses that can drift apart.
    const mine = new Set(barrelExports(barrel));
    const elsewhere = new Set([
      ...PUBLISHED_SUBPATHS.flatMap((s) => barrelExports(barrelKeyOf(s))),
      ...barrelExports('composition/index.ts'),
      ...barrelExports('lifecycle/index.ts'),
    ]);
    expect([...mine].filter((name) => elsewhere.has(name)).sort()).toEqual([]);
  });
});

describe('the platform’s published surface', () => {
  it('the kernel barrel exports exactly the classification’s P set', () => {
    const expected = [...new Set(Object.values(PUBLISHED_KERNEL_SURFACE).flat())].sort();
    const actual = [...new Set(barrelExports('kernel/index.ts'))].sort();
    expect(actual).toEqual(expected);
  });

  it('the http barrel exports exactly the symbols §1.3 marks P, and R-4\'s priced audience', () => {
    expect([...new Set(barrelExports('http/index.ts'))].sort()).toEqual(
      [...PUBLISHED_HTTP_SURFACE].sort(),
    );
  });

  it('the events barrel exports exactly EventBus and EventBase', () => {
    expect([...new Set(barrelExports('events/index.ts'))].sort()).toEqual(
      [...PUBLISHED_EVENTS_SURFACE].sort(),
    );
  });

  it('the tenancy barrel exports exactly the classification’s P set (T042f)', () => {
    const expected = [...new Set(Object.values(PUBLISHED_TENANCY_SURFACE).flat())].sort();
    expect([...new Set(barrelExports('tenancy/index.ts'))].sort()).toEqual(expected);
  });

  it('the commands barrel exports exactly the classification’s P set (T042f)', () => {
    const expected = [...new Set(Object.values(PUBLISHED_COMMANDS_SURFACE).flat())].sort();
    expect([...new Set(barrelExports('commands/index.ts'))].sort()).toEqual(expected);
  });

  /**
   * The per-*file* half of the two T042f sets, which the flattened comparisons
   * above cannot see: `parseBarrel` records the file each name is re-exported
   * out of, and §1.3's verdict is per file. A name that moved between files —
   * or a barrel that re-exported a symbol from a directory that is not its own,
   * which §2.6 forbids because every barrel is a package boundary in waiting —
   * passes a flattened set comparison and fails here.
   */
  it('publishes each tenancy and commands name out of the file §1.3 classifies', () => {
    const byFile = (subpath: string): Record<string, string[]> => {
      const parsed = parseBarrel(
        readFileSync(join(SRC, `${subpath}/index.ts`), 'utf8'),
        `${subpath}/index.ts`,
      );
      const out: Record<string, string[]> = {};
      const prefix = `${subpath}/`;
      for (const symbol of parsed.published) {
        // Keyed as the expected sets are: the target file's name inside the
        // barrel's own directory, with the `.js` specifier spelling restored.
        // A target *outside* that directory keeps its full key on purpose — it
        // matches no expected group, and the failure then reads
        // `kernel/ports/audit.ts` rather than a plausible-looking bare filename.
        const key = symbol.target.startsWith(prefix)
          ? `${symbol.target.slice(prefix.length, -'.ts'.length)}.js`
          : symbol.target;
        (out[key] ??= []).push(symbol.name);
      }
      for (const names of Object.values(out)) names.sort();
      return out;
    };
    const sorted = (surface: Readonly<Record<string, readonly string[]>>) =>
      Object.fromEntries(Object.entries(surface).map(([file, names]) => [file, [...names].sort()]));

    expect(byFile('tenancy')).toEqual(sorted(PUBLISHED_TENANCY_SURFACE));
    expect(byFile('commands')).toEqual(sorted(PUBLISHED_COMMANDS_SURFACE));
  });

  /**
   * The named half of the ratchet. The set comparison above already fails when
   * one of these returns, but it fails as a diff of ninety names; this one says
   * which name came back and why it was taken off, which is the sentence the
   * author of that merge request needs.
   */
  it('publishes none of the names T042c and T042f removed, each with its reason', () => {
    const exported = new Set(PUBLISHED_SUBPATHS.flatMap((s) => barrelExports(barrelKeyOf(s))));
    const returned = Object.entries(NOT_PUBLISHED)
      .filter(([name]) => exported.has(name))
      .map(([name, reason]) => `${name} — removed because: ${reason}`);
    expect(returned).toEqual([]);
  });

  /**
   * D-160.10, stated on its own so the ruling has a test rather than a row in a
   * list. Publishing the class type freezes into the platform contract the
   * shape Principle XIII routes *around*: a domain write goes through
   * `CommandBus.run`, and the audit row is the bus's to write.
   */
  it('publishes AuditPort and not the AuditLogService class (D-160.10)', () => {
    const exported = barrelExports('kernel/index.ts');
    expect(exported).toContain('AuditPort');
    expect(exported).not.toContain('AuditLogService');
  });

  /**
   * D-285, stated on its own for the reason D-160.10 is: the ruling has a test
   * rather than a row in a list. `withOrgScope` exists in the platform's
   * `tenancy/escape-hatch.ts` and stays host-only until a module needs work
   * pinned to one organisation; publishing it is a later ruling's act, which
   * moves the name out of `NOT_PUBLISHED` and deletes this case.
   */
  it('publishes withSystemScope and not withOrgScope (D-285)', () => {
    const exported = barrelExports('tenancy/index.ts');
    expect(exported).toContain('withSystemScope');
    expect(exported).not.toContain('withOrgScope');
  });

  /**
   * The vacuous-pass guard. Every assertion above is over a parse of a file
   * path; a barrel that moved, was renamed or stopped matching the
   * `export { … } from '…'` shape would make `barrelExports` return `[]`, and
   * an empty set compared against an empty set is a green that read nothing.
   *
   * The population is {@link PUBLISHED_SUBPATHS}, not a list written here: a
   * sixth subpath ruled published gets a barrel this guard reads and no
   * expected set, which is the failure the whole file exists to produce.
   */
  it('read a non-empty barrel for every published directory (D-160.7)', () => {
    for (const subpath of PUBLISHED_SUBPATHS) {
      expect(barrelExports(barrelKeyOf(subpath)).length, subpath).toBeGreaterThan(0);
    }
    expect(barrelExports('kernel/index.ts').length).toBeGreaterThan(50);
  });

  /**
   * The other half of that guard, and the reason T042f exists: a directory
   * D-160.7 publishes with **no expected set** here is a barrel nothing holds
   * to §1.3, which is exactly the state `tenancy` and `commands` were in while
   * `check:platform-surface` judged module reaches against them.
   */
  it('holds every published subpath to an expected set', () => {
    const declared: Readonly<Record<string, readonly string[]>> = {
      kernel: Object.values(PUBLISHED_KERNEL_SURFACE).flat(),
      http: PUBLISHED_HTTP_SURFACE,
      tenancy: Object.values(PUBLISHED_TENANCY_SURFACE).flat(),
      commands: Object.values(PUBLISHED_COMMANDS_SURFACE).flat(),
      events: PUBLISHED_EVENTS_SURFACE,
    };
    expect(Object.keys(declared).sort()).toEqual([...PUBLISHED_SUBPATHS].sort());
    for (const subpath of PUBLISHED_SUBPATHS) {
      expect(declared[subpath]?.length ?? 0, subpath).toBeGreaterThan(0);
    }
  });
});
