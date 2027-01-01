/**
 * Issue #2474 — every settings write is a Command (Constitution XIII).
 *
 * The value writes, the resets and the group writes run through the **real**
 * `CommandBus` here, with a recording audit port and an in-memory
 * EntityManager. The bus writes each entry, naming the operator it resolves
 * from the context, in the write's own transaction; the service writes none by
 * hand.
 *
 * The rows are the ones the service wrote by hand before: one entry per
 * channel a value write or a reset touches, and one per change of a group (a
 * rename and a change of channels are two). A per-channel write runs one
 * Command for the batch, which records nothing of its own, and a child Command
 * per channel, which records that channel's entry on the same transaction.
 *
 * A setting and a setting group are `@GlobalEntity` records, so their entries
 * may carry values (`specs/conventions/audit-state.md` §5) — except a `secret`
 * setting's, which is `[redacted]` on both sides.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import {
  SalesChannel,
  Setting,
  SettingGroup,
  SettingValue,
  type RecordAuditInput,
} from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { SettingWriteValidationInput, SettingWriteValidator } from '@endora-commerce/contracts';
import { SettingsAdminService } from './settings-admin.service.js';
import { SettingWriteValidatorRegistry } from './setting-write-validators.js';

const ADMIN_USER = randomUUID();
const SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
const STAMP = new Date('2026-12-01T00:00:00.000Z');

type Row = Record<string, unknown>;

/** A many-to-many collection, as far as the service reads and writes one. */
function collection(items: Row[] = []) {
  return {
    getItems: () => [...items],
    get length() {
      return items.length;
    },
    add: (item: Row) => {
      if (!items.includes(item)) items.push(item);
    },
    removeAll: () => {
      items.splice(0, items.length);
    },
  };
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    const actual = row[key];
    if (value !== null && typeof value === 'object' && '$in' in value) {
      const wanted = (value as { $in: unknown[] }).$in;
      const id = actual !== null && typeof actual === 'object' ? (actual as Row)['id'] : actual;
      return wanted.includes(id);
    }
    if (value !== null && typeof value === 'object') return actual === value;
    if (actual !== null && typeof actual === 'object') return (actual as Row)['id'] === value;
    return actual === value;
  });
}

/**
 * Two views of one store: the Command's transactional `em` (what the bus
 * forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms() {
  const tables = new Map<unknown, Row[]>([
    [Setting, []],
    [SettingValue, []],
    [SettingGroup, []],
    [SalesChannel, []],
  ]);
  const table = (entity: unknown): Row[] => tables.get(entity) ?? [];
  const writesOutside: string[] = [];
  const reads = {
    findOne: async (entity: unknown, where: Row) => table(entity).find((row) => matches(row, where)) ?? null,
    find: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)),
  };
  const create = (entity: unknown, data: Row): Row => {
    const row: Row = { id: randomUUID(), updatedAt: STAMP, ...data };
    if (entity === SettingGroup) row['salesChannels'] = collection();
    table(entity).push(row);
    return row;
  };
  const remove = (row: Row) => {
    for (const rows of tables.values()) {
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
    }
  };
  const tx = {
    ...reads,
    create,
    persist(this: unknown) {
      return this;
    },
    remove(this: unknown, row: Row) {
      remove(row);
      return this;
    },
    flush: async () => undefined,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    ...reads,
    create: (entity: unknown, data: Row) => {
      writesOutside.push('create');
      return create(entity, data);
    },
    persist(this: unknown) {
      writesOutside.push('persist');
      return this;
    },
    remove(this: unknown, row: Row) {
      writesOutside.push('remove');
      remove(row);
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { tables, tx, outside, writesOutside };
}

function harness(writeValidators?: SettingWriteValidatorRegistry) {
  const ems = memoryEms();
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const auditPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, events as never);
  // It answers both shapes, so a write that still records by hand is counted
  // in `handWritten` rather than failing on a missing method.
  const commandBus = { run: bus.run.bind(bus), record: auditPort.record, recordWithin: auditPort.recordWithin };
  const cache = { invalidateAfterWrite: vi.fn(async () => 1), invalidateAllAfterWrite: vi.fn(async () => 1) };
  const eventBus = { emit: vi.fn() };
  const service = new SettingsAdminService(
    () => ems.outside as unknown as EntityManager,
    eventBus as unknown as EventBus,
    cache as never,
    commandBus as never,
    SECRET_KEY,
    undefined,
    writeValidators,
  );

  const channels = ems.tables.get(SalesChannel)!;
  const pl: Row = { id: randomUUID(), code: 'b2b-pl', name: { en: 'PL' } };
  const de: Row = { id: randomUUID(), code: 'b2b-de', name: { en: 'DE' } };
  channels.push(pl, de);
  const general: Row = {
    id: randomUUID(),
    code: 'general',
    name: 'General',
    isSystemProtected: true,
    ownerModule: 'settings',
    updatedAt: STAMP,
    salesChannels: collection(),
  };
  ems.tables.get(SettingGroup)!.push(general);

  function setting(code: string, extra: Row = {}): Row {
    const row: Row = {
      id: randomUUID(),
      code,
      ownerModule: 'probe',
      valueType: 'string',
      enumOptions: null,
      referenceSource: null,
      globalValue: null,
      defaultValue: 'https://default.example',
      hidden: false,
      updatedAt: STAMP,
      salesChannels: collection(),
      group: general,
      ...extra,
    };
    ems.tables.get(Setting)!.push(row);
    return row;
  }

  function value(of: Row, channel: Row, stored: unknown): Row {
    const row: Row = { id: randomUUID(), setting: of, salesChannel: channel, value: stored, updatedAt: STAMP };
    ems.tables.get(SettingValue)!.push(row);
    return row;
  }

  function group(code: string, name: string): Row {
    const row: Row = {
      id: randomUUID(),
      code,
      name,
      isSystemProtected: false,
      ownerModule: 'manual',
      updatedAt: STAMP,
      salesChannels: collection([pl]),
    };
    ems.tables.get(SettingGroup)!.push(row);
    return row;
  }

  return { service, entries, handWritten, cache, eventBus, pl, de, general, setting, value, group, ...ems };
}

/** The operator the bus resolves. The service is handed a null actor, so a recorded id can only be the bus's. */
const PASSED = { actorAdminUserId: null };

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'settings command test', fn);
}

describe('a setting value write is a Command (#2474)', () => {
  it('an all-channels write records one `setting.global_value_set` entry naming the operator, on the transaction', async () => {
    const h = harness();
    const s = h.setting('probe.url', { globalValue: 'https://old.example' });

    await asAdmin(() => h.service.setValueForAllChannels('probe.url', 'https://new.example', null, PASSED));

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'setting.global_value_set',
      objectType: 'setting',
      objectId: s['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { settingCode: 'probe.url', value: 'https://old.example', valueType: 'string', stored: true },
      stateAfter: { settingCode: 'probe.url', value: 'https://new.example', valueType: 'string' },
    });
    expect(s['globalValue']).toBe('https://new.example');
    expect(h.cache.invalidateAfterWrite).toHaveBeenCalledWith('probe.url');
    expect(h.eventBus.emit).toHaveBeenCalledWith('settings.value_changed', expect.objectContaining({ globalValueUpdated: true }));
  });

  it('a per-channel write records one `setting.value_set` entry per channel, and nothing for the batch', async () => {
    const h = harness();
    const s = h.setting('probe.url');
    h.value(s, h.pl, 'https://pl-old.example');

    const result = await asAdmin(() =>
      h.service.setValueForSubset('probe.url', ['b2b-pl', 'b2b-de'], 'https://both.example', null, PASSED),
    );

    expect(result.affectedChannelIds).toEqual([h.pl['id'], h.de['id']]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries.map((e) => e.action)).toEqual(['setting.value_set', 'setting.value_set']);
    for (const entry of h.entries) {
      expect(entry).toMatchObject({ objectType: 'setting', objectId: s['id'], actorAdminUserId: ADMIN_USER });
    }
    expect(h.entries[0]!.stateBefore).toEqual({
      settingCode: 'probe.url',
      salesChannelId: h.pl['id'],
      value: 'https://pl-old.example',
      valueType: 'string',
      stored: true,
    });
    expect(h.entries[1]!.stateBefore).toEqual({
      settingCode: 'probe.url',
      salesChannelId: h.de['id'],
      value: null,
      valueType: 'string',
      stored: false,
    });
    expect(h.entries[1]!.stateAfter).toEqual({
      settingCode: 'probe.url',
      salesChannelId: h.de['id'],
      value: 'https://both.example',
      valueType: 'string',
    });
    expect(h.tables.get(SettingValue)!.map((v) => v['value'])).toEqual(['https://both.example', 'https://both.example']);
  });

  it('a secret is `[redacted]` on both sides, and neither the plaintext nor the stored envelope is recorded', async () => {
    const h = harness();
    const s = h.setting('probe.api_key', { valueType: 'secret', defaultValue: '' });

    await asAdmin(() => h.service.setValueForSubset('probe.api_key', ['b2b-pl'], 'sk-live-2474', null, PASSED));
    await asAdmin(() => h.service.setValueForAllChannels('probe.api_key', 'sk-global-2474', null, PASSED));
    await asAdmin(() => h.service.setValueForAllChannels('probe.api_key', 'sk-next-2474', null, PASSED));

    expect(h.handWritten).toEqual([]);
    expect(h.entries.map((e) => e.action)).toEqual([
      'setting.value_set',
      'setting.global_value_set',
      'setting.global_value_set',
    ]);
    expect(h.entries[2]!.stateBefore).toEqual({ settingCode: 'probe.api_key', value: '[redacted]', valueType: 'secret', stored: true });
    expect(h.entries[2]!.stateAfter).toEqual({ settingCode: 'probe.api_key', value: '[redacted]', valueType: 'secret' });
    const recorded = JSON.stringify(h.entries);
    expect(recorded).not.toContain('sk-');
    expect(recorded).not.toContain(JSON.stringify(s['globalValue']));
  });

  it('a stale version is refused with 409, and nothing is written or recorded', async () => {
    const h = harness();
    const s = h.setting('probe.url', { globalValue: 'https://old.example' });

    await expect(
      asAdmin(() => h.service.setValueForAllChannels('probe.url', 'https://new.example', 'stale-version', PASSED)),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(s['globalValue']).toBe('https://old.example');
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a channel out of the setting\'s scope is refused, and no channel is written or recorded', async () => {
    const h = harness();
    h.setting('probe.url', { salesChannels: collection([h.pl]) });

    await expect(
      asAdmin(() => h.service.setValueForSubset('probe.url', ['b2b-pl', 'b2b-de'], 'https://x.example', null, PASSED)),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(h.tables.get(SettingValue)).toEqual([]);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});

describe('a setting reset is a Command (#2474)', () => {
  it('a per-channel reset records one `setting.value_reset` entry per removed row', async () => {
    const h = harness();
    const s = h.setting('probe.url', { globalValue: 'https://global.example' });
    h.value(s, h.pl, 'https://pl.example');
    h.value(s, h.de, 'https://de.example');

    const result = await asAdmin(() => h.service.resetValuesForSubset('probe.url', ['b2b-pl', 'b2b-de'], PASSED));

    expect(result.resetChannelIds).toEqual([h.pl['id'], h.de['id']]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries.map((e) => e.action)).toEqual(['setting.value_reset', 'setting.value_reset']);
    expect(h.entries[0]).toMatchObject({
      objectType: 'setting',
      objectId: s['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: {
        settingCode: 'probe.url',
        salesChannelId: h.pl['id'],
        value: 'https://pl.example',
        valueType: 'string',
        stored: true,
      },
      stateAfter: { settingCode: 'probe.url', salesChannelId: h.pl['id'] },
    });
    expect(h.tables.get(SettingValue)).toEqual([]);
    expect(s['globalValue']).toBe('https://global.example');
  });

  it('an all-channels reset records one `setting.global_value_reset` entry', async () => {
    const h = harness();
    const s = h.setting('probe.url', { globalValue: 'https://global.example' });

    await asAdmin(() => h.service.resetValues('probe.url', undefined, PASSED));

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'setting.global_value_reset',
      objectType: 'setting',
      objectId: s['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { settingCode: 'probe.url', value: 'https://global.example', valueType: 'string', stored: true },
      stateAfter: { settingCode: 'probe.url' },
    });
    expect(s['globalValue']).toBeNull();
  });

  it('a reset with nothing stored records nothing and announces nothing', async () => {
    const h = harness();
    h.setting('probe.url');

    await asAdmin(() => h.service.resetValues('probe.url', undefined, PASSED));
    await asAdmin(() => h.service.resetValues('probe.url', ['b2b-pl'], PASSED));

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.eventBus.emit).not.toHaveBeenCalled();
  });
});

describe('a setting group write is a Command (#2474)', () => {
  it('a create records one `setting_group.created` entry against the new group', async () => {
    const h = harness();

    const created = await asAdmin(() =>
      h.service.createGroup({ code: 'probe_group', name: 'Probe', salesChannelCodes: ['b2b-pl'] }, PASSED),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'setting_group.created',
      objectType: 'setting_group',
      objectId: created.id,
      actorAdminUserId: ADMIN_USER,
      stateAfter: { code: 'probe_group', name: 'Probe', salesChannelCodes: ['b2b-pl'] },
    });
    expect(created.salesChannels.getItems().map((c) => c.code)).toEqual(['b2b-pl']);
  });

  it('a rename and a change of channels record `setting_group.renamed` and `setting_group.rescoped`', async () => {
    const h = harness();
    const g = h.group('probe_group', 'Probe');

    await asAdmin(() =>
      h.service.updateGroup('probe_group', { name: 'Renamed', salesChannelCodes: ['b2b-de'] }, null, PASSED),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries.map((e) => e.action)).toEqual(['setting_group.renamed', 'setting_group.rescoped']);
    expect(h.entries[0]).toMatchObject({
      objectType: 'setting_group',
      objectId: g['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { name: 'Probe' },
      stateAfter: { name: 'Renamed' },
    });
    expect(h.entries[1]).toMatchObject({
      objectType: 'setting_group',
      objectId: g['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { salesChannelCodes: ['b2b-pl'] },
      stateAfter: { salesChannelCodes: ['b2b-de'] },
    });
  });

  it('a patch that changes nothing records nothing', async () => {
    const h = harness();
    h.group('probe_group', 'Probe');

    await asAdmin(() => h.service.updateGroup('probe_group', { name: 'Probe' }, null, PASSED));

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a delete records one `setting_group.deleted` entry with the count of settings moved to `general`', async () => {
    const h = harness();
    const g = h.group('probe_group', 'Probe');
    const s = h.setting('probe.url', { group: g });

    await asAdmin(() => h.service.deleteGroup('probe_group', PASSED));

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'setting_group.deleted',
      objectType: 'setting_group',
      objectId: g['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { code: 'probe_group', name: 'Probe' },
      stateAfter: { reassignedSettings: 1, reassignedToGroupCode: 'general' },
    });
    expect(s['group']).toBe(h.general);
    expect(h.tables.get(SettingGroup)!.map((r) => r['code'])).toEqual(['general']);
  });
});

/**
 * Review of #2726, finding 2: a contributed write validator runs before the Command, on no
 * transaction, unless it opts in with `transactional: true`. Only then does it run inside the
 * Command, on its transaction, which it receives as `em` — a validator that looks a host up or
 * reads on its own connection must not hold the write's transaction open meanwhile.
 */
describe('contributed write validators: outside the write transaction unless they opt in', () => {
  function recording(transactional?: boolean) {
    const calls: { em: unknown }[] = [];
    const validator: SettingWriteValidator = {
      contributorModuleId: 'probe',
      codes: ['probe.url'],
      ...(transactional === undefined ? {} : { transactional }),
      validate: async (input: SettingWriteValidationInput) => {
        calls.push({ em: input.em });
      },
    };
    return { calls, validator };
  }

  it('hands no transaction to a validator that does not opt in, and runs it before the Command', async () => {
    const plain = recording();
    const registry = new SettingWriteValidatorRegistry();
    registry.register(plain.validator);
    const h = harness(registry);
    h.setting('probe.url');

    await asAdmin(() => h.service.setValueForAllChannels('probe.url', 'https://new.example', null, PASSED));
    await asAdmin(() => h.service.setValueForSubset('probe.url', ['b2b-pl'], 'https://pl.example', null, PASSED));

    expect(plain.calls).toEqual([{ em: undefined }, { em: undefined }]);
  });

  it('runs a `transactional: true` validator inside the Command, on its transaction', async () => {
    const plain = recording(false);
    const inside = recording(true);
    const registry = new SettingWriteValidatorRegistry();
    registry.register(plain.validator);
    registry.register(inside.validator);
    const h = harness(registry);
    h.setting('probe.url');

    await asAdmin(() => h.service.setValueForAllChannels('probe.url', 'https://new.example', null, PASSED));

    expect(plain.calls.map((call) => call.em)).toEqual([undefined]);
    expect(inside.calls.map((call) => call.em)).toEqual([h.tx]);
  });

  it('writes nothing when either kind refuses', async () => {
    for (const transactional of [false, true]) {
      const registry = new SettingWriteValidatorRegistry();
      registry.register({
        contributorModuleId: 'probe',
        codes: ['probe.url'],
        transactional,
        validate: async () => {
          throw new Error(`refused (${String(transactional)})`);
        },
      });
      const h = harness(registry);
      const s = h.setting('probe.url', { globalValue: 'https://old.example' });
      await expect(asAdmin(() => h.service.setValueForAllChannels('probe.url', 'https://new.example', null, PASSED))).rejects.toThrow(
        `refused (${String(transactional)})`,
      );
      expect(s['globalValue']).toBe('https://old.example');
      expect(h.entries).toEqual([]);
    }
  });
});
