import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  pickLocalized,
  valueSchemaForSetting,
  type SettingValueType,
  type SettingWriteChannelProjection,
  type SettingWriteValidatorRegistryPort,
  type SettingsValueChangedPayload,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import type { EventBus } from '@endora-commerce/platform/events';
import { SettingGroup } from '@endora-commerce/platform/kernel';
import { Setting } from '@endora-commerce/platform/kernel';
import { SettingValue } from '@endora-commerce/platform/kernel';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { SettingsCacheInvalidation } from '@endora-commerce/platform/kernel';
import {
  SecretKeyMissing,
  SecretKeyInvalid,
  createSecretValueSealer,
  type SecretValueLocation,
  type SecretValueSealer,
} from '@endora-commerce/platform/kernel';
import {
  computeSettingVersion,
  makeCreateSettingGroupCommand,
  makeDeleteSettingGroupCommand,
  makeResetChannelValuesCommand,
  makeResetGlobalValueCommand,
  makeSetChannelValuesCommand,
  makeSetGlobalValueCommand,
  makeUpdateSettingGroupCommand,
} from '../commands/settings.commands.js';

/**
 * SettingsAdminService — feature 004 / US2 (T034).
 *
 * Centralises every mutation an Admin UI client can make to settings:
 *   - per-channel value writes (apply-to-all / apply-to-subset / reset)
 *   - group CRUD (create / rename / rescope / delete-with-reassign-to-general)
 *
 * Optimistic concurrency uses an ISO-timestamp `expectedVersion` field
 * matching the pattern adopted in feature 003 governance: when present and
 * stale, the service rejects with `409 VERSION_CONFLICT`.
 *
 * Every successful mutation, in this order:
 *   - runs as a Command (`../commands/settings.commands.ts`, issue #2474): the
 *     write and its `audit_log_entries` rows commit together, each naming the
 *     actor the Command Bus resolves — for a value write or reset, with the
 *     stored value it replaced or removed as `stateBefore` (a `secret`
 *     redacted on both sides);
 *   - **drops the settings cache** through {@link SettingsCacheInvalidation};
 *   - emits an EventBus event (see contract section E).
 *
 * The third step is the write seam this service exists to be (issue #45). The
 * drop used to be a *consequence* of the fourth: the kernel subscribed
 * `SettingsCacheInvalidator` to `settings.value_changed`, and `EventBus`
 * dispatches handlers in registration order and fire-and-forget outside a
 * scope. So the cache was dropped in time only because that subscriber
 * happened to be registered first and reached `SharedDropMarks.begin`
 * synchronously — a module subscribing ahead of it deferred the drop past a
 * caller's read, and a write inside an `EventBus.run` scope (every Command —
 * `CommandBus.run` opens one) deferred it past the whole command. Three
 * separate defects came out of that arrangement (MR !540 / issue #30, issue
 * #33, issue #45), so the fourth fix is not another correction of the ordering:
 * the drop is now part of the write and is awaited, and nothing on the bus can
 * be early or late for it.
 *
 * It stays **before** the emit, which also gives every subscriber what the
 * ordering used to promise them: `inventory`'s threshold mirror, `search`'s LLM
 * reactor and `product_feeds`' schedule reconcile all re-read the setting they
 * were told about, and all three now read post-invalidation state by
 * construction rather than by registration luck.
 */

/**
 * Who made a write, as a caller states it. Since issue #2474 it is carried on
 * the `settings.value_changed` event only: the audit entries name the actor,
 * the request id and the network details the Command Bus resolves from the
 * request, never these.
 */
export interface AdminAuditContext {
  actorAdminUserId: string | null;
  requestId?: string | null;
  /**
   * Issue #349, E-349-1 — the session the write was made from. Not audited;
   * carried on `settings.value_changed` so a subscriber that ends sessions can
   * spare it.
   */
  actorSessionId?: string | null;
}

/**
 * The effective-state surface this module needs — feature 073, Constitution
 * XVII. Injected rather than imported so `settings` keeps no edge into the
 * lifecycle service graph; `_lifecycle` already depends on this module's
 * `Setting` entity, and reversing that edge in code would make the direction of
 * the dependency a matter of which file you happened to open.
 */
export interface ModulePresencePort {
  /**
   * Platform availability AND operator activation, resolved in memory.
   * `undefined` when the platform has never heard of this owner — a
   * hand-created group, a legacy row, a fixture. Those are not modules whose
   * presence anybody can toggle, and treating them as absent would take an
   * operator's configuration away for a module that does not exist.
   */
  presenceOf(moduleId: string): boolean | undefined;
  /** The module whose activation control this code holds, if any. */
  activationControlOwner(settingCode: string): string | undefined;
}

/** One setting, plus what feature 073 says an operator may do with it. */
export interface ClassifiedSetting {
  setting: Setting;
  values: SettingValue[];
  /**
   * `false` when the owning module is not effectively present. The value is
   * still readable — off is not uninstall — but every write is refused
   * (FR-033).
   */
  editable: boolean;
  /**
   * This setting IS its module's activation control: the single exception that
   * stays writable while the module is off, and the one setting this service
   * refuses outright (the audited Command owns it).
   */
  activationControl: boolean;
}

export interface SetValueResult {
  setting: Setting;
  affectedChannelIds: string[];
  newVersion: string;
}

export class SettingsAdminService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly eventBus: EventBus,
    /**
     * The kernel's settings cache, contributed by a root as `settingsCache`.
     * Required, and deliberately not optional: an optional cache is a cache
     * that is silently absent in one composition and present in the other,
     * which is the shape every previous defect in this area had.
     */
    private readonly cache: SettingsCacheInvalidation,
    /**
     * Issue #2474 — runs every write as a Command, which records its audit
     * entries in the write's own transaction. Required: a write with no bus
     * would be a write with no entry.
     */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** Base64 32-byte key for `secret` settings (feature 043, FR-021). */
    private readonly secretEncryptionKey?: string,
    /**
     * Feature 073. Absent in a composition with no lifecycle (unit tests):
     * every setting then classifies as editable, which is the pre-073
     * behaviour rather than a fall-open — there is no activation axis to
     * resolve at all.
     */
    private readonly presence?: ModulePresencePort,
    /**
     * Feature 078, D-95.2. Absent in a composition that registers no registry:
     * every write is then accepted on shape alone, which is the pre-078
     * behaviour. Present, it is where the module that declared the setting gets
     * to refuse a value `settings` cannot judge.
     */
    private readonly writeValidators?: SettingWriteValidatorRegistryPort,
  ) {}

  // ------------------------------------------------------------------------
  // Feature 073 — presence classification (Constitution XVII)
  // ------------------------------------------------------------------------

  /**
   * Classify one setting against the effective state of the module that owns
   * it. Per setting, not per group: a disabled module's activation control must
   * stay visible and writable (Constitution XVII's single exception), so its
   * group stays non-empty and a group-level filter would render the whole
   * group — every knob of a module that is supposed to be gone.
   */
  private classify(setting: Setting): { editable: boolean; activationControl: boolean } {
    if (!this.presence) return { editable: true, activationControl: false };
    const activationControl =
      this.presence.activationControlOwner(setting.code) === setting.ownerModule;
    if (activationControl) {
      // The one way back. An operator who switched a module off must be able to
      // switch it on again, so this row never goes read-only.
      return { editable: true, activationControl: true };
    }
    // `undefined` ⇒ the owner is not a module the platform manages, so nothing
    // about it is switched off and the row keeps its pre-073 behaviour.
    return {
      editable: this.presence.presenceOf(setting.ownerModule) ?? true,
      activationControl: false,
    };
  }

  /**
   * Refuse a write the classification says is not available.
   *
   * Two distinct refusals, because they mean different things to an operator:
   * an activation code has a *different* door (the audited Command), while an
   * absent module's ordinary setting has *no* door until the module is back.
   */
  private assertWritable(setting: Setting): void {
    const { editable, activationControl } = this.classify(setting);
    if (activationControl) {
      throw new HttpError(
        400,
        ERROR_CODES.MODULE_ACTIVATION_PROTECTED,
        `"${setting.code}" is the activation control for module "${setting.ownerModule}". ` +
          `Change it through POST /api/v1/admin/modules/${setting.ownerModule}/activation, ` +
          `which audits the change.`,
      );
    }
    if (!editable) {
      throw localizableError(
        new HttpError(
          400,
          ERROR_CODES.MODULE_SETTING_READ_ONLY,
          `Module "${setting.ownerModule}" is switched off, so "${setting.code}" cannot be changed. ` +
            `Its stored value is preserved and becomes editable again when the module is switched on.`,
        ),
        {
          moduleId: 'settings',
          key: 'settingRefusals.moduleOff',
          params: { module: setting.ownerModule, setting: setting.code },
        },
      );
    }
  }

  // ------------------------------------------------------------------------
  // Read paths
  // ------------------------------------------------------------------------

  async listGroups(filter?: { groupCode?: string }): Promise<{
    groups: Array<{
      group: SettingGroup;
      settings: ClassifiedSetting[];
    }>;
  }> {
    const em = this.emFactory();
    const where = filter?.groupCode ? { code: filter.groupCode } : {};
    const groups = await em.find(SettingGroup, where, {
      populate: ['salesChannels'],
      orderBy: { name: 'asc' },
    });
    const out: Array<{
      group: SettingGroup;
      settings: ClassifiedSetting[];
    }> = [];
    for (const group of groups) {
      const settings = await em.find(
        Setting,
        { group },
        { populate: ['salesChannels'], orderBy: { name: 'asc' } },
      );
      // Hidden settings are managed only through their owning module's dedicated
      // UI; exclude them from the generic Settings screen. A group whose every
      // setting is hidden is dropped entirely (single-source-of-truth), but a
      // genuinely empty group is preserved so group management still lists it.
      const visible = settings.filter((s) => !s.hidden);
      if (visible.length === 0 && settings.length > 0) continue;
      const settingsWithValues: ClassifiedSetting[] = [];
      for (const setting of visible) {
        const values = await em.find(
          SettingValue,
          { setting },
          { populate: ['salesChannel'] },
        );
        // Feature 073: classified, never dropped. An absent module's stored
        // configuration stays readable (off is not uninstall) and the admin
        // renders it read-only from these flags.
        settingsWithValues.push({ setting, values, ...this.classify(setting) });
      }
      out.push({ group, settings: settingsWithValues });
    }
    return { groups: out };
  }

  /**
   * Whether a setting exists and whether it is `hidden` — what the generic
   * routes need to know before they serve a code, and nothing else, so the
   * check costs one row. `null` when no setting has the code.
   */
  async findSettingVisibility(code: string): Promise<{ hidden: boolean } | null> {
    const setting = await this.emFactory().findOne(Setting, { code });
    return setting ? { hidden: setting.hidden } : null;
  }

  async getSettingByCode(code: string): Promise<{
    setting: Setting;
    values: SettingValue[];
    version: string;
    editable: boolean;
    activationControl: boolean;
  }> {
    const em = this.emFactory();
    const setting = await em.findOne(
      Setting,
      { code },
      { populate: ['salesChannels', 'group'] },
    );
    if (!setting) {
      throw new HttpError(
        404,
        ERROR_CODES.SETTING_NOT_REGISTERED,
        `Setting "${code}" is not registered.`,
      );
    }
    const values = await em.find(
      SettingValue,
      { setting },
      { populate: ['salesChannel'] },
    );
    return {
      setting,
      values,
      version: this.computeSettingVersion(setting, values),
      ...this.classify(setting),
    };
  }

  // ------------------------------------------------------------------------
  // Value writes
  // ------------------------------------------------------------------------

  async setValueForAllChannels(
    code: string,
    rawValue: unknown,
    expectedVersion: string | null,
    actor: AdminAuditContext,
    /**
     * Issue #2602 — the language the admin is answered in, any enabled one: a
     * write validator's refusal names channels in it. Absent: English first.
     */
    language?: string,
  ): Promise<SetValueResult> {
    return this.setValue(code, rawValue, expectedVersion, actor, { scope: 'all' }, language);
  }

  async setValueForSubset(
    code: string,
    channelCodes: string[],
    rawValue: unknown,
    expectedVersion: string | null,
    actor: AdminAuditContext,
    /** Issue #2602 — as {@link setValueForAllChannels}. */
    language?: string,
  ): Promise<SetValueResult> {
    // Feature 073 / FR-009, Constitution XII. Refused here as well as in
    // `setValue`, and refused *before* the empty-subset check: activation is
    // platform-wide, and a per-channel override against an activation code
    // would make module presence channel-dependent through the back door — the
    // one thing a hot-path check that is deliberately not channel-aware cannot
    // survive. Without this, the subset path permits a write against any
    // registered setting.
    const owner = this.presence?.activationControlOwner(code);
    if (owner) {
      throw new HttpError(
        400,
        ERROR_CODES.MODULE_ACTIVATION_PROTECTED,
        `"${code}" is the activation control for module "${owner}". Activation is ` +
          `platform-wide and cannot be set per sales channel.`,
      );
    }
    if (channelCodes.length === 0) {
      throw new HttpError(
        400,
        ERROR_CODES.SETTING_EMPTY_SUBSET,
        'A subset save must target at least one sales channel.',
      );
    }
    return this.setValue(
      code,
      rawValue,
      expectedVersion,
      actor,
      { scope: 'subset', channelCodes },
      language,
    );
  }

  private async setValue(
    code: string,
    rawValue: unknown,
    expectedVersion: string | null,
    actor: AdminAuditContext,
    target: { scope: 'all' } | { scope: 'subset'; channelCodes: string[] },
    language?: string,
  ): Promise<SetValueResult> {
    const em = this.emFactory();
    const setting = await em.findOne(
      Setting,
      { code },
      { populate: ['salesChannels'] },
    );
    if (!setting) {
      throw new HttpError(
        404,
        ERROR_CODES.SETTING_NOT_REGISTERED,
        `Setting "${code}" is not registered.`,
      );
    }

    // Feature 073 — the two write refusals, before any validation: an
    // activation code has a different door, and an absent module's ordinary
    // settings have none until it is back (FR-009, FR-033).
    this.assertWritable(setting);

    // Validate the incoming value against the declared type — narrowed for a
    // reference setting (`specs/208-quote-line-editing/` Q-17): distinct keys,
    // at most 50, each at most 200 characters.
    const schema = valueSchemaForSetting({
      valueType: setting.valueType as SettingValueType,
      referenceSource: setting.referenceSource ?? null,
    });
    const parsed = schema.safeParse(rawValue);
    if (!parsed.success) {
      throw new HttpError(
        400,
        ERROR_CODES.SETTING_VALUE_SHAPE_MISMATCH,
        `Value does not match valueType="${setting.valueType}".`,
        // Issue #86 — the type this message named and the bundle sentence
        // that replaces it did not. `code` is the refusal token: the envelope
        // reads it as the tail of the sentence key, which is what lets the
        // two refusals under this one code say different things. The
        // validator's findings used to be the whole of `details`, as a bare
        // array; an array fills no placeholder, so they are now `issues`
        // inside the object.
        {
          code: 'wrong_type',
          settingCode: setting.code,
          valueType: setting.valueType,
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.') || '(root)',
            issue: issue.message,
          })),
        },
      );
    }

    // Enum settings: the value must be one of the manifest-declared options.
    if (setting.enumOptions && setting.enumOptions.length > 0) {
      if (
        typeof parsed.data !== 'string' ||
        !setting.enumOptions.includes(parsed.data)
      ) {
        throw new HttpError(
          400,
          ERROR_CODES.SETTING_VALUE_SHAPE_MISMATCH,
          `Value must be one of: ${setting.enumOptions.join(', ')}.`,
          // Issue #86 — the options, twice on purpose: the envelope fills a
          // placeholder from scalars only, so the sentence reads the joined
          // string and a client reads the array.
          {
            code: 'not_an_option',
            settingCode: setting.code,
            allowedValues: setting.enumOptions.join(', '),
            enumOptions: [...setting.enumOptions],
          },
        );
      }
    }

    // Feature 078, D-95.2 — the owning module's own refusal, step 4.
    //
    // After shape and enum validation, so a validator never has to defend
    // itself against a value of the wrong type; before persistence, so a
    // refusal writes nothing. Before the version check is a judgement call and
    // it is deliberate: a stale-version write that is *also* illegal should
    // say so, because the operator will refetch and re-submit the same value.
    //
    // A validator runs here, on the service's own entity manager and with no
    // transaction, unless it declares `transactional: true`: one of those runs
    // as the Command's guard, on the write's own transaction, which it receives
    // as `em` (`specs/213-url-redirects/` T136), so a transaction-scoped lock it
    // takes is held until the value commits. Opt-in, because a validator inside
    // the guard holds the transaction and its connection for as long as it runs
    // (review of #2726, finding 2): a DNS lookup or a read on another connection
    // must not.
    const validated = parsed.data;
    await this.runWriteValidators(em, setting, validated, target, language, false);
    const guard = (tx: EntityManager): Promise<void> => this.runWriteValidators(tx, setting, validated, target, language, true);

    // Secret settings (feature 043, FR-021): persist a ciphertext envelope,
    // never the plaintext. An empty string clears the value (stored as '' so
    // the redacted DTO reports isSet=false). No silent plaintext fallback —
    // a missing key is a hard configuration error, raised here before anything
    // is written. Each location gets its own envelope, bound to that location:
    // the global value, or one channel's row.
    const isSecret = setting.valueType === 'secret';
    let seal: SecretValueSealer | null = null;
    if (isSecret && parsed.data !== '') {
      try {
        seal = createSecretValueSealer(this.secretEncryptionKey);
      } catch (err) {
        if (err instanceof SecretKeyMissing || err instanceof SecretKeyInvalid) {
          throw new HttpError(500, ERROR_CODES.SETTING_SECRET_KEY_MISSING, err.message);
        }
        throw err;
      }
    }
    const storedFor = (location: SecretValueLocation): unknown => {
      if (!isSecret) return parsed.data;
      return seal ? seal(parsed.data as string, location) : '';
    };

    // Issue #2474 — the write and its entries are one Command: the version
    // check, the write and the entries commit together, and the bus names the
    // actor. An all-channels write is one entry; a per-channel write is one
    // entry per channel, each a child of the batch.
    const command =
      target.scope === 'all'
        ? makeSetGlobalValueCommand({ settingId: setting.id, expectedVersion, value: parsed.data, storedFor, guard })
        : makeSetChannelValuesCommand({
            settingId: setting.id,
            expectedVersion,
            value: parsed.data,
            storedFor,
            channelCodes: target.channelCodes,
            guard,
          });
    const result = await this.commandBus.run(command);
    const globalValueUpdated = target.scope === 'all';

    // The write seam drops the cache (issue #45) — after the commit, so a
    // concurrent read cannot re-pin the pre-commit value, and before the emit,
    // so every subscriber re-reads post-invalidation state.
    //
    // The count is deliberately unread: `invalidateAfterWrite` answers `null`
    // for an unreachable shared layer and the row is already written and
    // audited, so there is nothing this method could truthfully do with it.
    // Reads stay correct meanwhile — the cache bypasses the marked prefix until
    // a later drop succeeds.
    await this.cache.invalidateAfterWrite(result.setting.code);
    this.eventBus.emit('settings.value_changed', {
      eventId: `settings.value_changed:${result.setting.id}:${Date.now()}`,
      occurredAt: new Date().toISOString(),
      settingCode: result.setting.code,
      salesChannelIds: result.affectedChannelIds,
      globalValueUpdated,
      valueType: result.setting.valueType,
      actorAdminUserId: actor.actorAdminUserId,
      actorSessionId: actor.actorSessionId ?? null,
    } satisfies SettingsValueChangedPayload as never);

    return {
      setting: result.setting,
      affectedChannelIds: result.affectedChannelIds,
      newVersion: result.newVersion,
    };
  }

  /**
   * Hand every channel's **post-write** value to the validators the owning
   * module contributed, and let their throw reach the caller unchanged.
   *
   * `settings` computes the projection because it owns three-tier resolution
   * (per-channel row → globalValue → manifest defaultValue); a validator that
   * re-derived it would drift from it. The extra `SalesChannel` read only
   * happens when a validator is actually registered for the code.
   *
   * The proposed value is handed over as well, as itself: a platform-wide write
   * that every channel shadows with a row of its own appears in no channel's
   * projection, and a rule about the value — rather than about how channels'
   * values relate — has to see it all the same.
   */
  private async runWriteValidators(
    em: EntityManager,
    loaded: Setting,
    proposed: unknown,
    target: { scope: 'all' } | { scope: 'subset'; channelCodes: string[] },
    language: string | undefined,
    /** `true`: the Command's guard, on its transaction — the validators that opt in, given `em`. */
    transactional: boolean,
  ): Promise<void> {
    const validators = (this.writeValidators?.forCode(loaded.code) ?? []).filter(
      (validator) => (validator.transactional === true) === transactional,
    );
    if (validators.length === 0) return;
    // Inside the transaction, read again: the values in force are the ones it sees.
    const setting = transactional ? ((await em.findOne(Setting, { id: loaded.id })) ?? loaded) : loaded;

    const channels = await em.find(SalesChannel, {});
    const currentValues = await em.find(
      SettingValue,
      { setting },
      { populate: ['salesChannel'] },
    );
    const currentByChannelId = new Map(
      currentValues.map((value) => [value.salesChannel.id, value.value]),
    );
    const targetedCodes = new Set(target.scope === 'subset' ? target.channelCodes : []);
    const targetedChannelIds = channels
      .filter((channel) => targetedCodes.has(channel.code))
      .map((channel) => channel.id);
    const targetedIds = new Set(targetedChannelIds);
    const inherited = (channelId: string): unknown =>
      currentByChannelId.has(channelId)
        ? currentByChannelId.get(channelId)
        : setting.globalValue ?? setting.defaultValue;

    const projection: SettingWriteChannelProjection[] = channels.map((channel) => ({
      salesChannelId: channel.id,
      salesChannelCode: channel.code,
      salesChannelName: channelDisplayName(channel, language),
      // A per-channel row always beats a platform-wide write, so an `all` write
      // does not reach a channel that carries its own value — which is exactly
      // the fact a collision predicate has to see.
      value:
        target.scope === 'subset'
          ? targetedIds.has(channel.id)
            ? proposed
            : inherited(channel.id)
          : currentByChannelId.has(channel.id)
            ? currentByChannelId.get(channel.id)
            : proposed,
    }));

    for (const validator of validators) {
      await validator.validate({
        code: setting.code,
        ownerModuleId: setting.ownerModule,
        proposedValue: proposed,
        currentValues: [setting.globalValue ?? setting.defaultValue, ...currentValues.map((value) => value.value)],
        projection,
        targetedChannelIds,
        ...(transactional ? { em } : {}),
      });
    }
  }

  /**
   * The published per-channel reset (`SettingsAdminPort`, issue #1588).
   * `resetValues` reads an empty or absent subset as "clear the platform-wide
   * value"; a module asking to make a channel inherit again must never reach
   * that branch by passing a subset that resolved to nothing.
   */
  async resetValuesForSubset(
    code: string,
    channelCodes: string[],
    actor: AdminAuditContext,
  ): Promise<{ resetChannelIds: string[]; newVersion: string }> {
    if (channelCodes.length === 0) {
      throw new HttpError(
        400,
        ERROR_CODES.SETTING_EMPTY_SUBSET,
        'A subset reset must target at least one sales channel.',
      );
    }
    const { resetChannelIds, newVersion } = await this.resetValues(code, channelCodes, actor);
    return { resetChannelIds, newVersion };
  }

  async resetValues(
    code: string,
    channelCodes: string[] | undefined,
    actor: AdminAuditContext,
  ): Promise<{
    setting: Setting;
    resetChannelIds: string[];
    globalValueCleared: boolean;
    newVersion: string;
  }> {
    const em = this.emFactory();
    const setting = await em.findOne(Setting, { code });
    if (!setting) {
      throw new HttpError(
        404,
        ERROR_CODES.SETTING_NOT_REGISTERED,
        `Setting "${code}" is not registered.`,
      );
    }

    // A reset is a write. FR-033 says an absent module's configuration is
    // non-editable, and clearing an operator's stored value is the most
    // destructive edit of all.
    this.assertWritable(setting);

    let result: {
      setting: Setting;
      resetChannelIds: string[];
      globalValueCleared: boolean;
      newVersion: string;
    };
    if (channelCodes && channelCodes.length > 0) {
      // Channel-scoped reset: delete only the specified channels' override rows.
      // The global override (if any) is left intact; affected channels now
      // inherit it (or fall through to the manifest default).
      const channels = await em.find(SalesChannel, { code: { $in: channelCodes } });
      if (channels.length === 0) {
        return {
          setting,
          resetChannelIds: [],
          globalValueCleared: false,
          newVersion: computeSettingVersion(setting, []),
        };
      }
      // Issue #2474 — one entry per removed row, each a child of the batch.
      result = await this.commandBus.run(
        makeResetChannelValuesCommand(setting.id, channels.map((c) => c.id)),
      );
    } else {
      // Platform-wide reset: clear the global override only. Per-channel
      // override rows are intentionally left untouched (per the agreed
      // semantics; admins can still reset individual channels separately).
      result = await this.commandBus.run(makeResetGlobalValueCommand(setting.id));
    }

    const { resetChannelIds, globalValueCleared } = result;
    if (resetChannelIds.length > 0 || globalValueCleared) {
      await this.cache.invalidateAfterWrite(result.setting.code);
      this.eventBus.emit('settings.value_changed', {
        eventId: `settings.value_reset:${result.setting.id}:${Date.now()}`,
        occurredAt: new Date().toISOString(),
        settingCode: result.setting.code,
        salesChannelIds: resetChannelIds,
        globalValueUpdated: globalValueCleared,
        valueType: result.setting.valueType,
        actorAdminUserId: actor.actorAdminUserId,
        actorSessionId: actor.actorSessionId ?? null,
      } satisfies SettingsValueChangedPayload as never);
    }

    return { ...result, resetChannelIds: [...resetChannelIds] };
  }

  // ------------------------------------------------------------------------
  // Group CRUD
  // ------------------------------------------------------------------------

  async createGroup(
    input: { code: string; name: string; salesChannelCodes?: string[] },
    _actor: AdminAuditContext,
  ): Promise<SettingGroup> {
    const existing = await this.emFactory().findOne(SettingGroup, { code: input.code });
    if (existing) {
      throw new HttpError(
        409,
        ERROR_CODES.SETTING_GROUP_CODE_CONFLICT,
        `Setting group "${input.code}" already exists.`,
      );
    }
    const group = await this.commandBus.run(makeCreateSettingGroupCommand(randomUUID(), input));

    // A group change can move settings between groups or rescope channels, so
    // it can change resolution for any number of codes; the whole namespace is
    // the cheapest correct drop.
    await this.cache.invalidateAllAfterWrite();
    this.eventBus.emit('settings.group_changed', {
      eventId: `settings.group_changed:${group.id}:${Date.now()}`,
      occurredAt: new Date().toISOString(),
      groupCode: group.code,
      change: 'created',
    } as never);

    return group;
  }

  async updateGroup(
    code: string,
    patch: { name?: string; salesChannelCodes?: string[] },
    expectedVersion: string | null,
    _actor: AdminAuditContext,
  ): Promise<SettingGroup> {
    const stored = await this.emFactory().findOne(SettingGroup, { code });
    if (!stored) {
      throw new HttpError(
        404,
        ERROR_CODES.SETTING_GROUP_NOT_FOUND,
        `Setting group "${code}" not found.`,
      );
    }
    // Issue #2474 — a rename and a change of channels are an entry each, both
    // children of the one Command that makes the change.
    const { group, renamed, rescoped } = await this.commandBus.run(
      makeUpdateSettingGroupCommand(stored.id, patch, expectedVersion),
    );

    if (renamed || rescoped) {
      await this.cache.invalidateAllAfterWrite();
      this.eventBus.emit('settings.group_changed', {
        eventId: `settings.group_changed:${group.id}:${Date.now()}`,
        occurredAt: new Date().toISOString(),
        groupCode: group.code,
        change: renamed && rescoped ? 'rescoped' : renamed ? 'renamed' : 'rescoped',
      } as never);
    }

    return group;
  }

  async deleteGroup(code: string, _actor: AdminAuditContext): Promise<void> {
    const em = this.emFactory();
    const group = await em.findOne(SettingGroup, { code });
    if (!group) {
      throw new HttpError(
        404,
        ERROR_CODES.SETTING_GROUP_NOT_FOUND,
        `Setting group "${code}" not found.`,
      );
    }
    if (group.isSystemProtected) {
      throw new HttpError(
        400,
        ERROR_CODES.SETTING_GROUP_PROTECTED,
        `Setting group "${code}" is system-protected and cannot be deleted.`,
      );
    }

    await this.commandBus.run(makeDeleteSettingGroupCommand(group.id));

    await this.cache.invalidateAllAfterWrite();
    this.eventBus.emit('settings.group_changed', {
      eventId: `settings.group_changed:${group.id}:${Date.now()}`,
      occurredAt: new Date().toISOString(),
      groupCode: code,
      change: 'deleted',
    } as never);
  }

  // ------------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------------

  /** Compute the setting's effective version = max(setting.updated_at, max(values.updated_at)). */
  computeSettingVersion(setting: Setting, values: SettingValue[]): string {
    return computeSettingVersion(setting, values);
  }
}

/**
 * A channel's display name for a message. `SalesChannel.name` is a per-language
 * map, so a caller that needs one string picks it in `language` (issue #2602:
 * the exact tag, the same primary language), then English, then whatever is
 * there, then the code — which is never empty. Without a language, English first.
 */
function channelDisplayName(channel: SalesChannel, language: string | undefined): string {
  return pickLocalized(channel.name ?? {}, language) || channel.code;
}
