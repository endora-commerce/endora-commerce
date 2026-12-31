import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { AuditState, Command, CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  SalesChannel,
  Setting,
  SettingGroup,
  SettingValue,
  type SecretValueLocation,
} from '@endora-commerce/platform/kernel';

/**
 * The settings Commands (issue #2474, Constitution XIII). Every write
 * `SettingsAdminService` makes — a value write, a reset, a group create,
 * change or delete — runs as one of these, so the write and its audit entries
 * commit together, and each entry names the actor the Command Bus resolves
 * from the request (or the system, for a boot hook).
 *
 * The action names, the objects and the recorded state are the ones the
 * service wrote by hand before, and so is the number of entries:
 *
 *   - an all-channels write or reset is one Command and one entry;
 *   - a per-channel write or reset is one Command for the batch, which records
 *     nothing of its own, and a child Command per channel, which records that
 *     channel's entry on the batch's transaction;
 *   - a group change is one Command, which records nothing of its own, and a
 *     child Command per kind of change — a rename and a change of channels.
 *
 * A setting and a setting group are `@GlobalEntity` records about no
 * tenant-scoped record, so their entries may carry values
 * (`specs/conventions/audit-state.md` §5). A `secret` value is the fixed token
 * `[redacted]` on both sides — never the plaintext, and never the stored
 * ciphertext envelope either (feature 043, FR-021).
 */
export const SETTING_OBJECT_TYPE = 'setting';
export const SETTING_GROUP_OBJECT_TYPE = 'setting_group';

export const SETTING_ACTIONS = {
  globalValueSet: 'setting.global_value_set',
  valueSet: 'setting.value_set',
  globalValueReset: 'setting.global_value_reset',
  valueReset: 'setting.value_reset',
  /** The per-channel write's batch. Records nothing: each channel's child does. */
  valuesSet: 'setting.values_set',
  /** The per-channel reset's batch. Records nothing: each channel's child does. */
  valuesReset: 'setting.values_reset',
} as const;

export const SETTING_GROUP_ACTIONS = {
  created: 'setting_group.created',
  renamed: 'setting_group.renamed',
  rescoped: 'setting_group.rescoped',
  deleted: 'setting_group.deleted',
  /** A group change. Records nothing: the rename and the change of channels do. */
  update: 'setting_group.update',
} as const;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** The setting's effective version = max(setting.updated_at, max(values.updated_at)). */
export function computeSettingVersion(setting: Setting, values: SettingValue[]): string {
  let max = setting.updatedAt.getTime();
  for (const v of values) {
    const t = v.updatedAt.getTime();
    if (t > max) max = t;
  }
  return new Date(max).toISOString();
}

export function assertVersion(currentVersion: string, expectedVersion: string | null): void {
  if (!expectedVersion) return;
  if (currentVersion !== expectedVersion) {
    throw new HttpError(
      409,
      ERROR_CODES.VERSION_CONFLICT,
      'Setting was modified by another request. Refresh and retry.',
    );
  }
}

/**
 * One tier's stored value at the moment a write is about to replace or remove
 * it. `stored: false` is "this tier held nothing" — no per-channel row, or a
 * null global override — which a `value` of `null` alone could not say: a
 * `json` setting may legitimately store `null` in a per-channel row.
 */
type StoredValueBefore = { stored: false } | { stored: true; value: unknown };

const NOTHING_STORED: StoredValueBefore = { stored: false };

/**
 * The platform-wide override as a write finds it. A null override is no
 * override: that is the test the reset has always used to decide whether there
 * is anything to clear, and the resolver falls through it the same way.
 */
function storedGlobalValue(setting: Setting): StoredValueBefore {
  return setting.globalValue !== null && setting.globalValue !== undefined
    ? { stored: true, value: setting.globalValue }
    : NOTHING_STORED;
}

/**
 * A setting value as the audit trail may carry it. The one place the rule
 * lives, so the before-state and the after-state cannot redact differently: a
 * `secret` is the fixed token whatever it holds (FR-021) — never the
 * plaintext, and never the stored ciphertext envelope either — and every
 * other type, `credential_ref` included, is the value itself.
 */
function auditedValue(setting: Setting, value: unknown): unknown {
  return setting.valueType === 'secret' ? '[redacted]' : value;
}

/**
 * The `value` / `valueType` / `stored` triple of an entry's `stateBefore`.
 *
 * It is the **stored** value of the tier being written — the global override
 * for a platform-wide write, that channel's own row for a per-channel one —
 * and never the resolved value: `stateAfter` records what was stored, not what
 * a channel then resolves to, and a before-state on a different footing would
 * make the pair read as a diff it is not. So a first write reports nothing
 * stored rather than the manifest default or an inherited override.
 */
function auditedValueBefore(
  setting: Setting,
  before: StoredValueBefore,
): { value: unknown; valueType: string; stored: boolean } {
  return {
    value: before.stored ? auditedValue(setting, before.value) : null,
    valueType: setting.valueType,
    stored: before.stored,
  };
}

/** A child Command that records one entry about a write its parent made, and writes nothing itself. */
function entryOf(action: string, objectType: string, objectId: string, before: AuditState, after: AuditState): Command<void> {
  return {
    action,
    objectType,
    objectId,
    run: async () => ({ result: undefined, before, after }),
  };
}

function childRunner(ctx: CommandContext, action: string): <T>(child: Command<T>) => Promise<T> {
  if (ctx.run === undefined) {
    throw new Error(`settings: ${action} records its entries as child Commands; run it on the Command Bus.`);
  }
  return ctx.run;
}

async function loadSetting(em: EntityManager, settingId: string, populate: boolean): Promise<Setting> {
  const setting = populate
    ? await em.findOne(Setting, { id: settingId }, { populate: ['salesChannels'] })
    : await em.findOne(Setting, { id: settingId });
  if (!setting) {
    throw new HttpError(404, ERROR_CODES.SETTING_NOT_REGISTERED, 'Setting is not registered.');
  }
  return setting;
}

async function valuesOf(em: EntityManager, setting: Setting): Promise<SettingValue[]> {
  return em.find(SettingValue, { setting }, { populate: ['salesChannel'] });
}

// ---------------------------------------------------------------------------
// Value writes
// ---------------------------------------------------------------------------

export interface SetValueCommandInput {
  readonly settingId: string;
  readonly expectedVersion: string | null;
  /** The validated value, as the caller sent it — what the entry records (redacted for a `secret`). */
  readonly value: unknown;
  /** What is stored at one location: the value itself, or a `secret`'s envelope bound to that location. */
  readonly storedFor: (location: SecretValueLocation) => unknown;
  /**
   * Runs first, on the Command's own transaction: the owning module's write validators
   * (feature 078), so a transaction-scoped lock one takes is held until the value commits
   * (`specs/213-url-redirects/` T136). A throw writes nothing and records nothing.
   */
  readonly guard?: (em: EntityManager) => Promise<void>;
}

export interface SetValueCommandResult {
  readonly setting: Setting;
  readonly affectedChannelIds: string[];
  readonly newVersion: string;
}

/**
 * `setting.global_value_set` — writes the platform-wide override only.
 * Channels that carry their own row keep it (their override wins over global);
 * channels without one inherit the new value through the resolver.
 */
export function makeSetGlobalValueCommand(input: SetValueCommandInput): Command<SetValueCommandResult> {
  return {
    action: SETTING_ACTIONS.globalValueSet,
    objectType: SETTING_OBJECT_TYPE,
    objectId: input.settingId,
    run: async ({ em: tx }) => {
      const em = tx as EntityManager;
      await input.guard?.(em);
      const setting = await loadSetting(em, input.settingId, false);
      assertVersion(computeSettingVersion(setting, await valuesOf(em, setting)), input.expectedVersion);

      const before = storedGlobalValue(setting);
      setting.globalValue = input.storedFor({ tier: 'global', settingCode: setting.code });
      await em.flush();

      return {
        result: {
          setting,
          affectedChannelIds: [],
          newVersion: computeSettingVersion(setting, await valuesOf(em, setting)),
        },
        before: { settingCode: setting.code, ...auditedValueBefore(setting, before) },
        after: {
          settingCode: setting.code,
          value: auditedValue(setting, input.value),
          valueType: setting.valueType,
        },
      };
    },
  };
}

/**
 * `setting.values_set` — writes one row per named channel, each checked to be a
 * real channel within the setting's scope, then records a
 * `setting.value_set` child entry per channel. A refusal of any channel writes
 * none.
 */
export function makeSetChannelValuesCommand(
  input: SetValueCommandInput & { readonly channelCodes: readonly string[] },
): Command<SetValueCommandResult> {
  return {
    action: SETTING_ACTIONS.valuesSet,
    objectType: SETTING_OBJECT_TYPE,
    objectId: input.settingId,
    run: async (ctx) => {
      const run = childRunner(ctx, SETTING_ACTIONS.valuesSet);
      const em = ctx.em as EntityManager;
      await input.guard?.(em);
      const setting = await loadSetting(em, input.settingId, true);
      const existingValues = await valuesOf(em, setting);
      assertVersion(computeSettingVersion(setting, existingValues), input.expectedVersion);

      const allChannels = await em.find(SalesChannel, {});
      const inScopeChannels =
        setting.salesChannels.length === 0 ? allChannels : setting.salesChannels.getItems();
      const codeToChannel = new Map(allChannels.map((c) => [c.code, c]));
      const inScopeIds = new Set(inScopeChannels.map((c) => c.id));
      const targetChannels: SalesChannel[] = [];
      for (const c of input.channelCodes) {
        const channel = codeToChannel.get(c);
        if (!channel) {
          throw new HttpError(
            400,
            ERROR_CODES.SETTING_OUT_OF_SCOPE_FOR_CHANNEL,
            `Sales channel "${c}" does not exist.`,
          );
        }
        if (!inScopeIds.has(channel.id)) {
          throw new HttpError(
            400,
            ERROR_CODES.SETTING_OUT_OF_SCOPE_FOR_CHANNEL,
            `Setting "${setting.code}" is not in scope for sales channel "${c}".`,
          );
        }
        targetChannels.push(channel);
      }
      if (targetChannels.length === 0) {
        throw new HttpError(
          400,
          ERROR_CODES.SETTING_EMPTY_SUBSET,
          'No applicable sales channels — setting cannot be left bound to zero channels.',
        );
      }

      const valuesByChannelId = new Map(existingValues.map((v) => [v.salesChannel.id, v]));
      const written: Array<{ channelId: string; before: StoredValueBefore }> = [];
      for (const channel of targetChannels) {
        const existing = valuesByChannelId.get(channel.id);
        const storedValue = input.storedFor({
          tier: 'channel',
          settingCode: setting.code,
          salesChannelId: channel.id,
        });
        written.push({
          channelId: channel.id,
          before: existing ? { stored: true, value: existing.value } : NOTHING_STORED,
        });
        if (existing) {
          existing.value = storedValue;
        } else {
          em.create(SettingValue, { setting, salesChannel: channel, value: storedValue });
        }
      }
      await em.flush();
      const newVersion = computeSettingVersion(setting, await valuesOf(em, setting));

      for (const { channelId, before } of written) {
        await run(
          entryOf(
            SETTING_ACTIONS.valueSet,
            SETTING_OBJECT_TYPE,
            setting.id,
            { settingCode: setting.code, salesChannelId: channelId, ...auditedValueBefore(setting, before) },
            {
              settingCode: setting.code,
              salesChannelId: channelId,
              value: auditedValue(setting, input.value),
              valueType: setting.valueType,
            },
          ),
        );
      }
      return {
        result: { setting, affectedChannelIds: written.map((w) => w.channelId), newVersion },
        skipAudit: true,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Resets
// ---------------------------------------------------------------------------

export interface ResetCommandResult {
  readonly setting: Setting;
  readonly resetChannelIds: string[];
  readonly globalValueCleared: boolean;
  readonly newVersion: string;
}

/**
 * `setting.global_value_reset` — clears the platform-wide override only.
 * Per-channel rows are left as they are. With no override stored there is
 * nothing to clear: nothing is written and nothing recorded.
 */
export function makeResetGlobalValueCommand(settingId: string): Command<ResetCommandResult> {
  return {
    action: SETTING_ACTIONS.globalValueReset,
    objectType: SETTING_OBJECT_TYPE,
    objectId: settingId,
    run: async ({ em: tx }) => {
      const em = tx as EntityManager;
      const setting = await loadSetting(em, settingId, false);
      const before = storedGlobalValue(setting);
      if (before.stored) {
        setting.globalValue = null;
        await em.flush();
      }
      const result: ResetCommandResult = {
        setting,
        resetChannelIds: [],
        globalValueCleared: before.stored,
        newVersion: computeSettingVersion(setting, await valuesOf(em, setting)),
      };
      if (!before.stored) return { result, skipAudit: true };
      return {
        result,
        before: { settingCode: setting.code, ...auditedValueBefore(setting, before) },
        after: { settingCode: setting.code },
      };
    },
  };
}

/**
 * `setting.values_reset` — removes the named channels' own rows, so they
 * inherit again, and records a `setting.value_reset` child entry per removed
 * row. A channel with no row of its own is not reset and not recorded.
 */
export function makeResetChannelValuesCommand(
  settingId: string,
  channelIds: readonly string[],
): Command<ResetCommandResult> {
  return {
    action: SETTING_ACTIONS.valuesReset,
    objectType: SETTING_OBJECT_TYPE,
    objectId: settingId,
    run: async (ctx) => {
      const run = childRunner(ctx, SETTING_ACTIONS.valuesReset);
      const em = ctx.em as EntityManager;
      const setting = await loadSetting(em, settingId, false);
      const values = await em.find(
        SettingValue,
        { setting, salesChannel: { $in: [...channelIds] } as Partial<SalesChannel> },
        { populate: ['salesChannel'] },
      );
      const removed = values.map((v) => ({ channelId: v.salesChannel.id, value: v.value }));
      for (const v of values) em.remove(v);
      await em.flush();
      const newVersion = computeSettingVersion(setting, await valuesOf(em, setting));

      for (const { channelId, value } of removed) {
        await run(
          entryOf(
            SETTING_ACTIONS.valueReset,
            SETTING_OBJECT_TYPE,
            setting.id,
            {
              settingCode: setting.code,
              salesChannelId: channelId,
              ...auditedValueBefore(setting, { stored: true, value }),
            },
            { settingCode: setting.code, salesChannelId: channelId },
          ),
        );
      }
      return {
        result: {
          setting,
          resetChannelIds: removed.map((r) => r.channelId),
          globalValueCleared: false,
          newVersion,
        },
        skipAudit: true,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

/**
 * `setting_group.created` — an operator's group (`ownerModule: 'manual'`).
 *
 * @param groupId the id the new group is created with, chosen before the
 *   Command runs so its entry is recorded against it.
 */
export function makeCreateSettingGroupCommand(
  groupId: string,
  input: { code: string; name: string; salesChannelCodes?: string[] },
): Command<SettingGroup> {
  return {
    action: SETTING_GROUP_ACTIONS.created,
    objectType: SETTING_GROUP_OBJECT_TYPE,
    objectId: groupId,
    run: async ({ em: tx }) => {
      const em = tx as EntityManager;
      if (await em.findOne(SettingGroup, { code: input.code })) {
        throw new HttpError(
          409,
          ERROR_CODES.SETTING_GROUP_CODE_CONFLICT,
          `Setting group "${input.code}" already exists.`,
        );
      }
      const group = em.create(SettingGroup, {
        id: groupId,
        code: input.code,
        name: input.name,
        ownerModule: OPERATOR_GROUP_OWNER,
        isSystemProtected: false,
      });
      if (input.salesChannelCodes && input.salesChannelCodes.length > 0) {
        const channels = await em.find(SalesChannel, { code: { $in: input.salesChannelCodes } });
        for (const c of channels) group.salesChannels.add(c);
      }
      await em.persist(group).flush();
      return {
        result: group,
        before: null,
        after: {
          code: group.code,
          name: group.name,
          salesChannelCodes: input.salesChannelCodes ?? [],
        },
      };
    },
  };
}

/** The owner of a group an operator created; no module has this id. */
const OPERATOR_GROUP_OWNER = 'manual';

/** What a group is called now, and the module's own name while an operator's stands in its place. */
export function groupNames(group: Pick<SettingGroup, 'name' | 'customName'>): { name: string; declaredName?: string } {
  return group.customName ? { name: group.customName, declaredName: group.name } : { name: group.name };
}

export interface UpdateSettingGroupResult {
  readonly group: SettingGroup;
  readonly renamed: boolean;
  readonly rescoped: boolean;
}

/**
 * `setting_group.update` — renames the group and/or replaces its channels,
 * and records `setting_group.renamed` and `setting_group.rescoped` as child
 * entries, one per kind of change. A name equal to the current one is no
 * rename; a channel list given is a change of channels, as it always was.
 */
export function makeUpdateSettingGroupCommand(
  groupId: string,
  patch: { name?: string; salesChannelCodes?: string[] },
  expectedVersion: string | null,
): Command<UpdateSettingGroupResult> {
  return {
    action: SETTING_GROUP_ACTIONS.update,
    objectType: SETTING_GROUP_OBJECT_TYPE,
    objectId: groupId,
    run: async (ctx) => {
      const run = childRunner(ctx, SETTING_GROUP_ACTIONS.update);
      const em = ctx.em as EntityManager;
      const group = await em.findOne(SettingGroup, { id: groupId }, { populate: ['salesChannels'] });
      if (!group) {
        throw new HttpError(404, ERROR_CODES.SETTING_GROUP_NOT_FOUND, 'Setting group not found.');
      }
      assertVersion(group.updatedAt.toISOString(), expectedVersion);

      const nameBefore = groupNames(group).name;
      const channelCodesBefore = group.salesChannels.getItems().map((c) => c.code);
      let renamed = false;
      let rescoped = false;

      if (patch.name !== undefined) {
        // A module's group keeps its declared name, which every boot writes back (issue #3869).
        if (group.ownerModule !== OPERATOR_GROUP_OWNER) {
          group.customName = patch.name === '' || patch.name === group.name ? null : patch.name;
        } else if (patch.name === '') {
          throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'A setting group needs a name.', [
            { path: 'name', issue: 'Required' },
          ]);
        } else {
          group.name = patch.name;
        }
        renamed = groupNames(group).name !== nameBefore;
      }
      if (patch.salesChannelCodes !== undefined) {
        const allChannels = await em.find(SalesChannel, {});
        const codeToChannel = new Map(allChannels.map((c) => [c.code, c]));
        group.salesChannels.removeAll();
        for (const c of patch.salesChannelCodes) {
          const channel = codeToChannel.get(c);
          if (channel) group.salesChannels.add(channel);
        }
        rescoped = true;
      }
      if (!renamed && !rescoped) {
        return { result: { group, renamed, rescoped }, skipAudit: true };
      }
      await em.flush();

      if (renamed) {
        await run(
          entryOf(SETTING_GROUP_ACTIONS.renamed, SETTING_GROUP_OBJECT_TYPE, group.id, { name: nameBefore }, { name: groupNames(group).name }),
        );
      }
      if (rescoped) {
        await run(
          entryOf(
            SETTING_GROUP_ACTIONS.rescoped,
            SETTING_GROUP_OBJECT_TYPE,
            group.id,
            { salesChannelCodes: channelCodesBefore },
            { salesChannelCodes: group.salesChannels.getItems().map((c) => c.code) },
          ),
        );
      }
      return { result: { group, renamed, rescoped }, skipAudit: true };
    },
  };
}

/**
 * `setting_group.deleted` — removes the group and moves its settings, with
 * their stored values, to the built-in `general` group. The settings moved
 * are recorded as a count on the group's entry, as before, not as entries of
 * their own.
 */
export function makeDeleteSettingGroupCommand(groupId: string): Command<void> {
  return {
    action: SETTING_GROUP_ACTIONS.deleted,
    objectType: SETTING_GROUP_OBJECT_TYPE,
    objectId: groupId,
    run: async ({ em: tx }) => {
      const em = tx as EntityManager;
      const group = await em.findOne(SettingGroup, { id: groupId });
      if (!group) {
        throw new HttpError(404, ERROR_CODES.SETTING_GROUP_NOT_FOUND, 'Setting group not found.');
      }
      const general = await em.findOne(SettingGroup, { code: 'general' });
      if (!general) {
        throw new HttpError(
          500,
          ERROR_CODES.INTERNAL,
          'Built-in "general" setting group is missing — boot-time sync did not run.',
        );
      }
      const ownedSettings = await em.find(Setting, { group });
      for (const s of ownedSettings) s.group = general;
      const before = { code: group.code, name: groupNames(group).name };
      em.remove(group);
      await em.flush();
      return {
        result: undefined,
        before,
        after: { reassignedSettings: ownedSettings.length, reassignedToGroupCode: 'general' },
      };
    },
  };
}
