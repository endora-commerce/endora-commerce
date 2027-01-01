import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import {
  EncryptionKeyRing,
  SalesChannel,
  Setting,
  SettingValue,
} from '@endora-commerce/platform/kernel';
import { SettingsAdminService } from './settings-admin.service.js';

/**
 * A secret setting written from the admin is stored once per location, each
 * value bound to the place it is written: the platform-wide value to the
 * setting's global tier, each channel's row to that channel. A value copied
 * from one location to another does not open there.
 */

const KEY = randomBytes(32).toString('base64');
const CODE = 'bound_it.api_key';
const ring = EncryptionKeyRing.create({ variable: 'SETTINGS_SECRET_ENCRYPTION_KEY', current: KEY });

interface Envelope {
  v: number;
  kid: string;
  iv: string;
  ct: string;
  tag: string;
}

function open(stored: unknown, aad: string): string {
  const envelope = stored as Envelope;
  return ring.decrypt({
    keyId: envelope.kid,
    iv: Buffer.from(envelope.iv, 'base64'),
    ct: Buffer.from(envelope.ct, 'base64'),
    tag: Buffer.from(envelope.tag, 'base64'),
    aad: Buffer.from(aad),
  });
}

/**
 * Runs a Command straight on the fake EntityManager, children included. These
 * tests are about what is stored; the bus's entries are
 * `settings-admin-commands.test.ts`'s subject.
 */
function directCommandBus(em: unknown): Pick<CommandBus, 'run'> {
  const run = async <T>(command: Command<T>): Promise<T> =>
    (await command.run({ em: em as EntityManager, actor: { kind: 'system' } as never, run })).result;
  return { run };
}

function world(options: { secretEncryptionKey?: string } = { secretEncryptionKey: KEY }) {
  const stamp = new Date('2026-12-01T00:00:00.000Z');
  const setting = {
    id: 'setting-1',
    code: CODE,
    ownerModule: 'bound_it',
    valueType: 'secret',
    enumOptions: null,
    globalValue: null,
    defaultValue: '',
    updatedAt: stamp,
    salesChannels: { length: 0, getItems: () => [] },
  } as unknown as Setting;
  const pl = { id: '7d1f2c4e-1b9a-4c3e-9f7a-2d8e6b5a4c31', code: 'b2b-pl' } as SalesChannel;
  const de = { id: '0b6f4b1e-5c2d-4f8a-9e3b-1a2c3d4e5f60', code: 'b2b-de' } as SalesChannel;
  const rows: SettingValue[] = [];
  const em = {
    findOne: vi.fn(async (entity: unknown) => (entity === Setting ? setting : null)),
    find: vi.fn(async (entity: unknown) => {
      if (entity === SalesChannel) return [pl, de];
      if (entity === SettingValue) return [...rows];
      return [];
    }),
    create: vi.fn((_entity: unknown, data: Record<string, unknown>) => {
      const row = { ...data, updatedAt: stamp } as unknown as SettingValue;
      rows.push(row);
      return row;
    }),
    flush: vi.fn(async () => undefined),
  };
  const cache = { invalidateAfterWrite: vi.fn(async () => 1), invalidateAllAfterWrite: vi.fn() };
  const eventBus = { emit: vi.fn() } as unknown as EventBus;
  const service = new SettingsAdminService(
    () => em as unknown as EntityManager,
    eventBus,
    cache as never,
    directCommandBus(em),
    options.secretEncryptionKey,
  );
  return { service, setting, rows, pl, de, em };
}

const ACTOR = { actorAdminUserId: 'admin-1' };

describe('SettingsAdminService — secret values are bound to their location', () => {
  it('writes a distinct value per channel, each opening only at its own row', async () => {
    const { service, rows, pl, de } = world();
    await service.setValueForSubset(CODE, ['b2b-pl', 'b2b-de'], 'sk-live', null, ACTOR);

    expect(rows).toHaveLength(2);
    const rowOf = (channel: SalesChannel) => rows.find((r) => r.salesChannel.id === channel.id)!;
    const plRow = rowOf(pl);
    const deRow = rowOf(de);
    expect(plRow.value).toMatchObject({ v: 2 });
    expect(plRow.value).not.toEqual(deRow.value);
    expect(open(plRow.value, `setting_values:${CODE}:${pl.id}:value`)).toBe('sk-live');
    expect(open(deRow.value, `setting_values:${CODE}:${de.id}:value`)).toBe('sk-live');
    expect(() => open(plRow.value, `setting_values:${CODE}:${de.id}:value`)).toThrow();
  });

  it('writes the platform-wide value bound to the global tier', async () => {
    const { service, setting, pl } = world();
    await service.setValueForAllChannels(CODE, 'sk-global', null, ACTOR);

    expect(setting.globalValue).toMatchObject({ v: 2 });
    expect(open(setting.globalValue, `settings:${CODE}:global_value`)).toBe('sk-global');
    expect(() => open(setting.globalValue, `setting_values:${CODE}:${pl.id}:value`)).toThrow();
  });

  it('an empty value still clears to an empty string', async () => {
    const { service, setting } = world();
    await service.setValueForAllChannels(CODE, '', null, ACTOR);
    expect(setting.globalValue).toBe('');
  });

  it('without a key, refuses with 500 before the version check', async () => {
    const { service, em } = world({});
    const error = await service
      .setValueForAllChannels(CODE, 'sk-global', 'stale-version', ACTOR)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(500);
    expect((error as HttpError).code).toBe(ERROR_CODES.SETTING_SECRET_KEY_MISSING);
    expect(em.flush).not.toHaveBeenCalled();
  });
});
