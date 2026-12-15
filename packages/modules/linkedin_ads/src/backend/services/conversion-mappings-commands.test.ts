/**
 * Issue #2474 — a LinkedIn conversion mapping write is a Command
 * (Constitution XIII).
 *
 * `POST`, `PATCH` and `DELETE /api/v1/admin/linkedin-ads/conversion-mappings`
 * run `linkedin_ads.conversion_mapping.created`, `.updated` and `.deleted`
 * through the **real** `CommandBus` here, with a recording audit port and an
 * in-memory EntityManager. The bus writes the one entry, naming the operator,
 * in the write's own transaction; the service writes none by hand.
 *
 * A `LinkedInConversionMapping` is `@GlobalEntity` and is about no
 * tenant-scoped record, so its entry may carry values
 * (`specs/conventions/audit-state.md` §5): the trigger action, the conversion
 * id and, on a change, the enabled flag, as before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { LinkedInConversionMapping } from '../entities/linkedin-conversion-mapping.entity.js';
import { LinkedInConversionMappingsService } from './conversion-mappings.service.js';

const ADMIN_USER = randomUUID();
const CHANNEL_ID = randomUUID();
const RULE_URN = 'urn:lla:llaPartnerConversion:24740001';

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

/**
 * Two views of one table: the Command's transactional `em` (what the bus
 * forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: Row[]) {
  const rows: Row[] = [...stored];
  const writesOutside: string[] = [];
  const findOne = async (_entity: unknown, where: Row): Promise<Row | null> =>
    rows.find((row) => matches(row, where)) ?? null;
  const find = async (_entity: unknown, where: Row) => rows.filter((row) => matches(row, where));
  const tx = {
    findOne,
    find,
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      return this;
    },
    flush: async () => undefined,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    findOne,
    find,
    create: (entity: new () => object, data: Row) => {
      writesOutside.push('create');
      return Object.assign(new entity(), data) as Row;
    },
    persist(row: Row) {
      writesOutside.push('persist');
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      writesOutside.push('remove');
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { rows, tx, outside, writesOutside };
}

function storedMapping(conversionId: string, extra: Row = {}): Row {
  return Object.assign(new LinkedInConversionMapping(), {
    id: randomUUID(),
    salesChannelId: null,
    triggerAction: 'add_to_cart',
    conversionId,
    conversionRuleUrn: null,
    enabled: true,
    version: 1,
    ...extra,
  }) as unknown as Row;
}

function harness(stored: Row[] = []) {
  const ems = memoryEms(stored);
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
  // It answers both shapes, so a write that still records by hand is counted in
  // `handWritten` rather than failing on a missing method.
  const commandBus = { run: bus.run.bind(bus), record: auditPort.record, recordWithin: auditPort.recordWithin };
  const onChange = vi.fn();
  const service = new LinkedInConversionMappingsService(
    () => ems.outside as unknown as EntityManager,
    commandBus as never,
    onChange,
  );
  return { service, entries, handWritten, onChange, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'linkedin_ads command test', fn);
}

/*
 * The calls below pass the request-derived actor the service took before the
 * conversion as a trailing argument. The converted service no longer declares
 * it and ignores it; the Command Bus names the operator from the scope. It is
 * passed so this file runs against both shapes and the red run is a failed
 * assertion, not a missing argument.
 */
const LEGACY_CTX = { actorAdminUserId: ADMIN_USER } as never;
type AnyService = {
  create(input: unknown, ctx?: unknown): Promise<Record<string, unknown>>;
  update(id: string, input: unknown, ctx?: unknown): Promise<Record<string, unknown>>;
  remove(id: string, ctx?: unknown): Promise<void>;
};

describe('a LinkedIn conversion mapping write is a Command (#2474)', () => {
  it('a create records one `created` entry naming the operator, on the transaction', async () => {
    const h = harness();
    const service = h.service as unknown as AnyService;

    const dto = await asAdmin(() =>
      service.create(
        {
          salesChannelId: CHANNEL_ID,
          triggerAction: 'add_to_cart',
          conversionId: '24740001',
          conversionRuleUrn: RULE_URN,
          enabled: true,
        },
        LEGACY_CTX,
      ),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'linkedin_ads.conversion_mapping.created',
      objectType: 'linkedin_conversion_mapping',
      objectId: dto['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { triggerAction: 'add_to_cart', conversionId: '24740001' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.rows.map((r) => r['id'])).toEqual([dto['id']]);
    expect(dto).toMatchObject({
      salesChannelId: CHANNEL_ID,
      triggerAction: 'add_to_cart',
      conversionId: '24740001',
      conversionRuleUrn: RULE_URN,
      enabled: true,
      version: 1,
    });
    expect(h.onChange).toHaveBeenCalledTimes(1);
  });

  it('a create with no channel, rule URN or enabled flag applies to every channel and is enabled', async () => {
    const h = harness();
    const service = h.service as unknown as AnyService;

    const dto = await asAdmin(() =>
      service.create({ triggerAction: 'purchase', conversionId: '24740002' }, LEGACY_CTX),
    );

    expect(dto).toMatchObject({ salesChannelId: null, conversionRuleUrn: null, enabled: true, version: 1 });
    expect(h.entries).toHaveLength(1);
    expect(h.handWritten).toEqual([]);
  });

  it('a change records one `updated` entry naming the operator, on the transaction', async () => {
    const existing = storedMapping('24740003');
    const h = harness([existing]);
    const service = h.service as unknown as AnyService;

    const dto = await asAdmin(() =>
      service.update(
        existing['id'] as string,
        { enabled: false, conversionId: '24740004', conversionRuleUrn: RULE_URN, version: 1 },
        LEGACY_CTX,
      ),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'linkedin_ads.conversion_mapping.updated',
      objectType: 'linkedin_conversion_mapping',
      objectId: existing['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { triggerAction: 'add_to_cart', conversionId: '24740003', enabled: true },
      stateAfter: { triggerAction: 'add_to_cart', conversionId: '24740004', enabled: false },
    });
    expect(h.writesOutside).toEqual([]);
    expect(dto).toMatchObject({
      conversionId: '24740004',
      conversionRuleUrn: RULE_URN,
      enabled: false,
      version: 2,
    });
    expect(h.onChange).toHaveBeenCalledTimes(1);
  });

  it('a stale version is refused with 409, leaves the mapping unchanged and records nothing', async () => {
    const existing = storedMapping('24740005', { version: 3 });
    const h = harness([existing]);
    const service = h.service as unknown as AnyService;

    await expect(
      asAdmin(() => service.update(existing['id'] as string, { enabled: false, version: 2 }, LEGACY_CTX)),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(existing).toMatchObject({ enabled: true, version: 3 });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.onChange).not.toHaveBeenCalled();
  });

  it('a change to a mapping that does not exist answers 404 and records nothing', async () => {
    const h = harness([storedMapping('24740006')]);
    const service = h.service as unknown as AnyService;

    await expect(
      asAdmin(() => service.update(randomUUID(), { enabled: false, version: 1 }, LEGACY_CTX)),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      asAdmin(() => service.update('not-a-uuid', { enabled: false, version: 1 }, LEGACY_CTX)),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.onChange).not.toHaveBeenCalled();
  });

  it('a removal records one `deleted` entry naming the operator, on the transaction', async () => {
    const existing = storedMapping('24740007');
    const h = harness([existing]);
    const service = h.service as unknown as AnyService;

    await asAdmin(() => service.remove(existing['id'] as string, LEGACY_CTX));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'linkedin_ads.conversion_mapping.deleted',
      objectType: 'linkedin_conversion_mapping',
      objectId: existing['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { triggerAction: 'add_to_cart', conversionId: '24740007' },
      stateAfter: null,
    });
    expect(h.rows).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.onChange).toHaveBeenCalledTimes(1);
  });

  it('removing a mapping that does not exist answers 404, writes nothing and records nothing', async () => {
    const h = harness([storedMapping('24740008')]);
    const service = h.service as unknown as AnyService;

    await expect(asAdmin(() => service.remove(randomUUID(), LEGACY_CTX))).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(asAdmin(() => service.remove('not-a-uuid', LEGACY_CTX))).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(h.rows).toHaveLength(1);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.onChange).not.toHaveBeenCalled();
  });
});
