import type { EntityManager } from '@mikro-orm/postgresql';
import { reencryptInBatches, type ReencryptionCounts } from '../crypto/reencryption.js';
import { Setting } from './setting.entity.js';
import { SettingValue } from './setting-value.entity.js';
import type { SettingsCacheInvalidation } from './settings-cache.js';
import { reencryptSecretValue, settingsSecretKeyRing } from './secret-value-codec.js';

/**
 * Re-encrypt every stored value of every `secret` setting that is not already
 * in the current format under the current `SETTINGS_SECRET_ENCRYPTION_KEY` —
 * the global value on `settings` and every per-channel row of
 * `setting_values` — reading values written under a key in
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`. Each value is written bound to
 * the place it is stored.
 *
 * Run by `settings reencrypt-secrets` after a key change, so the previous key
 * can then be removed, and after an upgrade, so values in the previous format
 * move to the current one (counted as re-encrypted even though no key
 * changed). A value already in the current format under the current key is
 * left alone (a second run re-encrypts nothing); a value no configured key
 * opens is counted and left as stored; a stored plaintext is encrypted, as the
 * boot backfill would.
 *
 * `setting_values` is walked in id order, one batch at a time, and each batch
 * is flushed and cleared before the next is loaded. When anything was written,
 * the cached copies of the codes it touched are dropped, since the cache holds
 * envelopes and an envelope under the previous key stops being readable once
 * that key is removed.
 */

export interface SecretSettingsReencryptionOptions {
  readonly secretEncryptionKey: string | undefined;
  readonly previousSecretEncryptionKeys?: string | readonly string[] | undefined;
  readonly dryRun?: boolean | undefined;
  readonly batchSize?: number | undefined;
  readonly cache?: SettingsCacheInvalidation | undefined;
}

export interface SecretSettingsReencryptionOutcome {
  readonly keyId: string;
  readonly counts: ReencryptionCounts;
  /** One line per value no configured key opens. */
  readonly unreadable: readonly string[];
}

function add(a: ReencryptionCounts, b: ReencryptionCounts): ReencryptionCounts {
  return {
    reencrypted: a.reencrypted + b.reencrypted,
    alreadyCurrent: a.alreadyCurrent + b.alreadyCurrent,
    unreadable: a.unreadable + b.unreadable,
  };
}

export async function reencryptSecretSettings(
  em: EntityManager,
  options: SecretSettingsReencryptionOptions,
): Promise<SecretSettingsReencryptionOutcome> {
  const ring = settingsSecretKeyRing(
    options.secretEncryptionKey,
    options.previousSecretEncryptionKeys ?? [],
  );
  const dryRun = options.dryRun ?? false;
  const unreadable: string[] = [];
  const touched = new Set<string>();

  const settings = await em.find(Setting, { valueType: 'secret' });
  const codeById = new Map(settings.map((s) => [s.id, s.code]));

  // command-coverage-ignore: re-encrypting stored values under the current key
  // changes no value an operator set; it is a maintenance pass run from the
  // operator CLI after a key change, like the boot backfill of plaintext secrets.
  const globals = await reencryptInBatches<Setting>({
    dryRun,
    batchSize: Math.max(settings.length, 1),
    loadBatch: async (afterId) => (afterId === null ? settings : []),
    reencrypt: (setting, apply) => {
      const result = reencryptSecretValue(
        setting.globalValue,
        { tier: 'global', settingCode: setting.code },
        ring,
      );
      if (result.verdict === 'unreadable') {
        unreadable.push(`setting ${setting.code} (global value): ${result.reason}`);
      } else if (result.verdict === 'reencrypted' && apply) {
        setting.globalValue = result.value;
        touched.add(setting.code);
      }
      return result.verdict;
    },
    commitBatch: async () => {
      await em.flush();
    },
  });

  const settingIds = [...codeById.keys()];
  const perChannel =
    settingIds.length === 0
      ? { reencrypted: 0, alreadyCurrent: 0, unreadable: 0 }
      : await reencryptInBatches<SettingValue>({
          dryRun,
          batchSize: options.batchSize,
          loadBatch: (afterId, limit) =>
            em.find(
              SettingValue,
              {
                setting: { $in: settingIds },
                ...(afterId === null ? {} : { id: { $gt: afterId } }),
              },
              { orderBy: { id: 'asc' }, limit },
            ),
          reencrypt: (row, apply) => {
            const code = codeById.get(row.setting.id) ?? row.setting.id;
            const result = reencryptSecretValue(
              row.value,
              { tier: 'channel', settingCode: code, salesChannelId: row.salesChannel.id },
              ring,
            );
            if (result.verdict === 'unreadable') {
              unreadable.push(`setting ${code} (value ${row.id}): ${result.reason}`);
            } else if (result.verdict === 'reencrypted' && apply) {
              row.value = result.value;
              touched.add(code);
            }
            return result.verdict;
          },
          commitBatch: async () => {
            await em.flush();
            em.clear();
          },
        });

  if (!dryRun && options.cache) {
    for (const code of touched) await options.cache.invalidateAfterWrite(code);
  }
  return { keyId: ring.currentKeyId, counts: add(globals, perChannel), unreadable };
}
