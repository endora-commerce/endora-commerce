import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defineModuleSettingsManifest,
  type SecretReencryptionCommandPort,
} from '@endora-commerce/contracts';
import { SalesChannel, Setting, encryptSecretValue } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { CredentialConfiguration, ProductFeed } from '../../helpers/package-entities.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { encryptSecretValue as encryptCredentialValue } from '../../../../packages/modules/credentials/src/backend/services/secret-value-codec.js';
import { encryptFeedToken } from '../../../../packages/modules/product_feeds/src/backend/services/token-secret-codec.js';

/**
 * `settings reencrypt-secrets` covers every value stored under
 * `SETTINGS_SECRET_ENCRYPTION_KEY` (issue #3721), against PostgreSQL and through
 * the stores the composed modules registered. The current key is the harness's
 * pinned one; the values seeded here are under another. Rows of other suites may
 * be in the tables, so a case looks at its own values only.
 */

const KEY = 'SETTINGS_SECRET_ENCRYPTION_KEY';
const PREVIOUS = `${KEY}_PREVIOUS`;
const MODULE = 'reencrypt_every';
const CODE = 'reencrypt_every.api_key';
const mark = `reencrypt-every-${randomUUID().slice(0, 8)}`;
const CREDENTIAL = randomUUID();
const FEED = randomUUID();
const key = (): string => randomBytes(32).toString('base64');

describe('settings reencrypt-secrets over every store', () => {
  let h: BackendServerHandle;
  let oldKey: string;

  const run = async (...argv: string[]): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const command = h.container.resolve<SecretReencryptionCommandPort>('secretReencryptionCommand');
    const code = await command.run({ argv, out: (line) => out.push(line), err: (line) => err.push(line) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  /** The three stored envelopes, as the tables hold them. */
  const stored = async (): Promise<Record<'setting' | 'credential' | 'feed', { kid: string }>> => {
    const [row] = await h.em().execute<Array<Record<string, { kid: string }>>>(
      `select (select global_value from settings where code = ?) as setting,
              (select values->'apiKey' from credential_configurations where id = ?) as credential,
              (select token_secret from product_feeds where id = ?) as feed`,
      [CODE, CREDENTIAL, FEED],
    );
    return row as never;
  };
  const keyIds = async (): Promise<string[]> => Object.values(await stored()).map((envelope) => envelope.kid);

  beforeAll(async () => {
    h = await setupBackendServer();
    await new ManifestReconciler(h.em()).apply([
      defineModuleSettingsManifest({
        moduleCode: MODULE,
        groups: [],
        settings: [{ code: CODE, name: 'API key', valueType: 'secret', defaultValue: '' }],
      }),
    ]);
    const em = h.em();
    const [template] = await em.execute<Array<{ id: string }>>('select id from product_feed_templates limit 1');
    em.persist(
      em.create(CredentialConfiguration, {
        id: CREDENTIAL,
        code: mark,
        name: 'Re-encryption fixture',
        typeCode: 'llm',
        providerCode: 'fixture',
        values: { model: 'm' },
      }),
    );
    em.persist(
      em.create(ProductFeed, {
        id: FEED,
        name: mark,
        slug: mark,
        feedTemplateId: template!.id,
        salesChannelId: (await em.findOneOrFail(SalesChannel, { code: 'pl_retail' })).id,
        languageCode: 'en-US',
        currencyCode: 'PLN',
        pricePresentation: 'net',
        enabled: false,
        earlyRunOnChange: false,
      }),
    );
    await em.flush();
  });

  beforeEach(async () => {
    oldKey = key();
    const em = h.em();
    await em.nativeUpdate(
      Setting,
      { code: CODE },
      { globalValue: encryptSecretValue('setting', { tier: 'global', settingCode: CODE }, oldKey) },
    );
    await em.nativeUpdate(
      CredentialConfiguration,
      { id: CREDENTIAL },
      {
        values: {
          apiKey: encryptCredentialValue('credential', { configurationId: CREDENTIAL, field: 'apiKey' }, oldKey),
          model: 'm',
        },
      },
    );
    await em.nativeUpdate(ProductFeed, { id: FEED }, { tokenSecret: encryptFeedToken('token', { feedId: FEED }, oldKey) });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    const em = h.em();
    await em.nativeDelete(ProductFeed, { id: FEED });
    await em.nativeDelete(CredentialConfiguration, { id: CREDENTIAL });
    await em.nativeDelete(Setting, { ownerModule: MODULE });
    await teardownBackendServer(h);
  });

  it('moves a setting, a credential field and a feed token onto the current key, and a second run moves none', async () => {
    vi.stubEnv(PREVIOUS, oldKey);
    const before = await stored();
    const first = await run('--batch-size=1');
    const moved = await stored();
    expect(new Set(await keyIds()).size).toBe(1);
    expect(moved.feed.kid).not.toBe(before.feed.kid);
    for (const subject of ['secret setting values', 'secret credential fields', 'feed tokens']) {
      expect(first.out).toContain(`Stored ${subject}, current key id ${moved.feed.kid}`);
    }

    // The previous key is out of the list, and the three values are still readable: none is moved or named.
    vi.stubEnv(PREVIOUS, '');
    const second = await run();
    expect(await stored()).toEqual(moved);
    expect(second.out).not.toMatch(/re-encrypted:\s+[1-9]/);
    expect(second.out).not.toContain(mark);
    expect(second.out).not.toContain(CODE);
  });

  it.each([
    ['a missing', ''],
    ['a wrong', key()],
  ])('leaves every value as it was under %s previous key, names each and exits 1', async (_name, previous) => {
    vi.stubEnv(PREVIOUS, previous);
    const before = await stored();
    const result = await run();
    expect(result.code).toBe(1);
    expect(await stored()).toEqual(before);
    expect(result.out).toContain(`setting ${CODE} (global value)`);
    expect(result.out).toContain(`configuration ${mark} (field apiKey)`);
    expect(result.out).toContain(`feed "${mark}" (${FEED})`);
  });

  it('writes nothing when a previous key is no key at all', async () => {
    vi.stubEnv(PREVIOUS, `${oldKey},not-a-key`);
    const before = await stored();
    await expect(run()).rejects.toThrow(PREVIOUS);
    expect(await stored()).toEqual(before);
  });

  it('writes nothing on a dry run', async () => {
    vi.stubEnv(PREVIOUS, oldKey);
    const before = await stored();
    expect((await run('--dry-run')).out).toMatch(/feed tokens[^]*re-encrypted:\s+[1-9]/);
    expect(await stored()).toEqual(before);
  });

  it('leaves the values of a module that is off, names them and exits 1', async () => {
    vi.stubEnv(PREVIOUS, oldKey);
    const before = await stored();
    await withModuleOff('product_feeds', 'deactivated', async () => {
      const result = await run();
      expect(result.code).toBe(1);
      expect(result.err).toContain('Stored feed tokens were not re-encrypted');
    });
    const after = await stored();
    expect(after.feed).toEqual(before.feed);
    expect(after.credential.kid).not.toBe(before.credential.kid);
  });
});
