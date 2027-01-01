import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { SettingWriteChannelProjection, SettingWriteValidatorRegistryPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';
import { SettingsAdminService } from './settings-admin.service.js';

/**
 * Issue #2602 — a write validator names the sales channels of its projection in its refusal
 * (invoices' numbering pattern, for one), so the projection carries each channel's name in the
 * language the admin reads the response in: exact tag, same primary language, English, any
 * value, then the code.
 */

const ACTOR = { actorAdminUserId: 'admin-1' };

function world() {
  const setting = {
    id: 'setting-1',
    code: 'invoices.number_pattern',
    ownerModule: 'invoices',
    valueType: 'string',
    globalValue: null,
    defaultValue: 'FV/{seq}',
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
  } as unknown as Setting;
  const channels = [
    { id: 'channel-de', code: 'b2b-de', name: { 'en-US': 'Wholesale', 'de-DE': 'Großhandel' } },
    { id: 'channel-pl', code: 'b2b-pl', name: { 'pl-PL': 'Hurt' } },
    { id: 'channel-x', code: 'b2b-x', name: {} },
  ] as unknown as SalesChannel[];
  const em = {
    findOne: vi.fn(async (entity: unknown) => (entity === Setting ? setting : null)),
    find: vi.fn(async (entity: unknown) => (entity === SalesChannel ? channels : entity === SettingValue ? [] : [])),
    flush: vi.fn(async () => undefined),
  };
  const seen: SettingWriteChannelProjection[][] = [];
  const writeValidators = {
    forCode: () => [
      {
        contributorModuleId: 'invoices',
        codes: [setting.code],
        validate: async (input: { projection: SettingWriteChannelProjection[] }) => {
          seen.push(input.projection);
          throw new Error('stop here');
        },
      },
    ],
  } as unknown as SettingWriteValidatorRegistryPort;
  const service = new SettingsAdminService(
    () => em as unknown as EntityManager,
    { emit: vi.fn() } as unknown as EventBus,
    { invalidateAfterWrite: vi.fn(async () => undefined), invalidateAllAfterWrite: vi.fn() } as never,
    { run: vi.fn() } as unknown as Pick<CommandBus, 'run'>,
    undefined,
    undefined,
    writeValidators,
  );
  return { service, setting, seen };
}

describe('the write projection names channels in the reader`s language (issue #2602)', () => {
  it('names each channel for a German reader, then another language, then the code', async () => {
    const { service, setting, seen } = world();
    await service.setValueForAllChannels(setting.code, 'FV/{seq}/{channel}', null, ACTOR, 'de').catch(() => undefined);
    expect(seen[0]!.map((channel) => channel.salesChannelName)).toEqual(['Großhandel', 'Hurt', 'b2b-x']);
  });

  it('does the same on a subset write', async () => {
    const { service, setting, seen } = world();
    await service.setValueForSubset(setting.code, ['b2b-de'], 'FV/{seq}/{channel}', null, ACTOR, 'de').catch(() => undefined);
    expect(seen[0]![0]!.salesChannelName).toBe('Großhandel');
  });

  it('keeps English without a language', async () => {
    const { service, setting, seen } = world();
    await service.setValueForAllChannels(setting.code, 'FV/{seq}/{channel}', null, ACTOR).catch(() => undefined);
    expect(seen[0]![0]!.salesChannelName).toBe('Wholesale');
  });
});
