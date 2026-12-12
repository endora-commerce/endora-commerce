import { randomBytes, randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineModuleSettingsManifest } from '@endora-commerce/contracts';
import {
  SalesChannel,
  Setting,
  SettingValue,
  reencryptSecretSettings,
} from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CredentialConfiguration, MfaEnrolment } from '../../helpers/package-entities.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import {
  decryptSecretValue,
  encryptSecretValue,
  secretValueKeyId,
  settingsSecretKeyRing,
} from '../../../src/kernel/settings/secret-value-codec.js';
// The two re-encryption passes are taken from the packages' `dist`, the module
// instance the composed platform already holds: each queries its own entity
// class, and only that copy is the one the ORM discovered.
import { reencryptCredentialSecrets } from '../../../../packages/modules/credentials/dist/backend/services/secret-reencryption.js';
import {
  decryptSecretValue as decryptCredentialValue,
  encryptSecretValue as encryptCredentialValue,
} from '../../../../packages/modules/credentials/src/backend/services/secret-value-codec.js';
import { SecretCipher } from '../../../../packages/modules/mfa/dist/backend/services/secret-cipher.js';
import { reencryptMfaSecrets } from '../../../../packages/modules/mfa/dist/backend/services/secret-reencryption.js';

/**
 * Re-encrypting stored values under the current key, against PostgreSQL: the
 * JSONB envelopes of `settings` / `setting_values` and `credential_configurations`,
 * and the `bytea` ciphertext of `mfa_enrolments`.
 *
 * The current key is the harness's pinned one, so every other suite's values
 * stay readable after this one runs; the values seeded here are written under an
 * older key that is passed as the previous key.
 */

const OLD_KEY = randomBytes(32).toString('base64');
const MODULE = 'reencrypt_it';
const CODE = 'reencrypt_it.api_key';

describe('re-encrypting stored values under the current key', () => {
  let h: BackendServerHandle;
  let settingsKey: string;
  let mfaKey: string;
  const credentialCode = `reencrypt-it-${randomUUID().slice(0, 8)}`;
  const credentialId = randomUUID();
  const credentialAt = { configurationId: credentialId, field: 'apiKey' } as const;
  const enrolmentSubject = randomUUID();
  const enrolmentId = randomUUID();
  let channelId: string;
  const globalAt = { tier: 'global', settingCode: CODE } as const;
  const rowAt = () => ({ tier: 'channel', settingCode: CODE, salesChannelId: channelId }) as const;

  async function storedSettingValues(): Promise<unknown[]> {
    const em = h.em();
    const globals = await em.execute<Array<{ global_value: unknown }>>(
      'select global_value from settings where code = ?',
      [CODE],
    );
    const perChannel = await em.execute<Array<{ value: unknown }>>(
      'select v.value from setting_values v join settings s on s.id = v.setting_id where s.code = ?',
      [CODE],
    );
    return [...globals.map((r) => r.global_value), ...perChannel.map((r) => r.value)];
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    settingsKey = process.env['SETTINGS_SECRET_ENCRYPTION_KEY']!;
    mfaKey = process.env['MFA_SECRET_ENCRYPTION_KEY']!;
    expect(settingsKey).toBeTruthy();
    expect(mfaKey).toBeTruthy();

    await new ManifestReconciler(h.em()).apply([
      defineModuleSettingsManifest({
        moduleCode: MODULE,
        groups: [],
        settings: [{ code: CODE, name: 'API key', valueType: 'secret', defaultValue: '' }],
      }),
    ]);
    const em = h.em();
    const channel = await em.findOneOrFail(SalesChannel, { code: 'pl_retail' });
    channelId = channel.id;
    const setting = await em.findOneOrFail(Setting, { code: CODE });
    await em.nativeUpdate(
      Setting,
      { id: setting.id },
      { globalValue: encryptSecretValue('global-under-old', globalAt, OLD_KEY) },
    );
    await em.execute(
      'insert into setting_values (id, setting_id, sales_channel_id, value, created_at, updated_at) ' +
        'values (gen_random_uuid(), ?, ?, ?::jsonb, now(), now())',
      [
        setting.id,
        channel.id,
        JSON.stringify(encryptSecretValue('channel-under-old', rowAt(), OLD_KEY)),
      ],
    );

    em.persist(
      em.create(CredentialConfiguration, {
        id: credentialId,
        code: credentialCode,
        name: 'Re-encryption fixture',
        typeCode: 'llm',
        providerCode: 'fixture',
        values: { apiKey: encryptCredentialValue('sk-under-old', credentialAt, OLD_KEY), model: 'm' },
      }),
    );
    const enc = new SecretCipher(OLD_KEY).encrypt('JBSWY3DPEHPK3PXP', { enrolmentId });
    em.persist(
      em.create(MfaEnrolment, {
        id: enrolmentId,
        subjectType: 'admin',
        subjectId: enrolmentSubject,
        status: 'pending',
        secretCiphertext: enc.ciphertext,
        secretIv: enc.iv,
        secretAuthTag: enc.authTag,
      }),
    );
    await em.flush();
  });

  afterAll(async () => {
    const em = h.em();
    for (const s of await em.find(Setting, { ownerModule: MODULE })) {
      await em.nativeDelete(SettingValue, { setting: s.id });
      em.remove(s);
    }
    await em.nativeDelete(CredentialConfiguration, { code: credentialCode });
    await em.nativeDelete(MfaEnrolment, { subjectId: enrolmentSubject });
    await em.flush();
    await h.settings.cache.invalidate(CODE);
    h.settings.cacheRegistration.dispose();
    await teardownBackendServer(h);
  });

  it('secret settings: both tables move to the current key, idempotently', async () => {
    const dry = await reencryptSecretSettings(h.em(), {
      secretEncryptionKey: settingsKey,
      previousSecretEncryptionKeys: [OLD_KEY],
      dryRun: true,
    });
    expect(dry.counts.reencrypted).toBeGreaterThanOrEqual(2);
    for (const value of await storedSettingValues()) {
      expect(secretValueKeyId(value)).not.toBe(dry.keyId);
    }

    const first = await reencryptSecretSettings(h.em(), {
      secretEncryptionKey: settingsKey,
      previousSecretEncryptionKeys: [OLD_KEY],
      batchSize: 1,
      cache: h.settings.cache,
    });
    expect(first.unreadable.filter((line) => line.includes(CODE))).toEqual([]);
    const stored = await storedSettingValues();
    expect(stored).toHaveLength(2);
    for (const value of stored) expect(secretValueKeyId(value)).toBe(first.keyId);
    expect(decryptSecretValue(stored[0], globalAt, settingsKey, [])).toBe('global-under-old');
    expect(decryptSecretValue(stored[1], rowAt(), settingsKey, [])).toBe('channel-under-old');
    expect(() => decryptSecretValue(stored[0], rowAt(), settingsKey, [])).toThrow();

    const second = await reencryptSecretSettings(h.em(), {
      secretEncryptionKey: settingsKey,
      previousSecretEncryptionKeys: [OLD_KEY],
    });
    expect(second.counts.reencrypted).toBe(0);
    expect(await storedSettingValues()).toEqual(stored);
  });

  it('secret settings in the previous format under the current key move to the new one', async () => {
    const em = h.em();
    const setting = await em.findOneOrFail(Setting, { code: CODE });
    const sealed = settingsSecretKeyRing(settingsKey).encrypt('global-previous-format');
    const previous = {
      v: 1,
      alg: 'aes-256-gcm',
      kid: sealed.keyId,
      iv: sealed.iv.toString('base64'),
      ct: sealed.ct.toString('base64'),
      tag: sealed.tag.toString('base64'),
    };
    await em.nativeUpdate(Setting, { id: setting.id }, { globalValue: previous });

    const first = await reencryptSecretSettings(h.em(), {
      secretEncryptionKey: settingsKey,
      cache: h.settings.cache,
    });
    expect(first.unreadable.filter((line) => line.includes(CODE))).toEqual([]);
    const [globalValue] = await storedSettingValues();
    expect(globalValue).toMatchObject({ v: 2, kid: first.keyId });
    expect(decryptSecretValue(globalValue, globalAt, settingsKey)).toBe('global-previous-format');

    const second = await reencryptSecretSettings(h.em(), { secretEncryptionKey: settingsKey });
    expect(second.counts.reencrypted).toBe(0);
  });

  it('credential secret fields move to the current key and the JSON column is written', async () => {
    const first = await reencryptCredentialSecrets(h.em(), {
      secretEncryptionKey: settingsKey,
      previousSecretEncryptionKeys: [OLD_KEY],
      dryRun: false,
      batchSize: 1,
    });
    expect(first.unreadable.filter((line) => line.includes(credentialCode))).toEqual([]);
    const row = await h.em().findOneOrFail(CredentialConfiguration, { code: credentialCode });
    expect(row.values['apiKey']).toMatchObject({ v: 2, kid: first.keyId });
    expect(decryptCredentialValue(row.values['apiKey'], credentialAt, settingsKey, [])).toBe('sk-under-old');
    expect(() =>
      decryptCredentialValue(
        row.values['apiKey'],
        { configurationId: randomUUID(), field: 'apiKey' },
        settingsKey,
      ),
    ).toThrow();
    expect(row.values['model']).toBe('m');

    const second = await reencryptCredentialSecrets(h.em(), {
      secretEncryptionKey: settingsKey,
      previousSecretEncryptionKeys: [OLD_KEY],
      dryRun: false,
    });
    expect(second.counts.reencrypted).toBe(0);
  });

  it('second-factor secrets move to the current key in the bytea column', async () => {
    const cipher = new SecretCipher(mfaKey, [OLD_KEY]);
    const { id } = await h.em().findOneOrFail(MfaEnrolment, { subjectId: enrolmentSubject });
    const first = await reencryptMfaSecrets(h.em(), cipher, { dryRun: false, batchSize: 1 });
    expect(first.unreadable.filter((line) => line.includes(id))).toEqual([]);
    const row = await h.em().findOneOrFail(MfaEnrolment, { subjectId: enrolmentSubject });
    const stored = { ciphertext: row.secretCiphertext, iv: row.secretIv, authTag: row.secretAuthTag };
    expect(new SecretCipher(mfaKey).isCurrent(stored)).toBe(true);
    expect(new SecretCipher(mfaKey).decrypt(stored, { enrolmentId: id })).toBe('JBSWY3DPEHPK3PXP');
    expect(() =>
      new SecretCipher(mfaKey).decrypt(stored, { enrolmentId: randomUUID() }),
    ).toThrow();

    const second = await reencryptMfaSecrets(h.em(), cipher, { dryRun: false });
    expect(second.counts.reencrypted).toBe(0);
  });
});
