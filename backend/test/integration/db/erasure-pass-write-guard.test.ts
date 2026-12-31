import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { ErasurePassRegistry } from '@endora-commerce/platform/composition';
import type { EventBus } from '@endora-commerce/platform/events';
import type { ErasurePassRun } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Organization } from '../../helpers/package-entities.js';

/**
 * Issue #3915, Constitution XVII — a pass erases only what its own module owns,
 * against PostgreSQL. `forms` stands for the module, `organizations` for the
 * one it must not reach: each case registers a pass of its own on the composed
 * container and runs it for one account that has no record.
 */
describe('the writes of an erasure pass (#3915)', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 8);
  const organization = randomUUID();
  const form = randomUUID();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const sql = async (statement: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> =>
    (await h.em().getConnection().execute(statement, params)) as Array<Record<string, unknown>>;
  const legalName = async (): Promise<unknown> => (await sql(`select "name" from "organizations" where "id" = ?`, [organization]))[0]?.['name'];
  const formName = async (): Promise<unknown> => (await sql(`select "name" from "forms" where "id" = ?`, [form]))[0]?.['name'];
  const em = (): EntityManager => h.container.resolve<() => EntityManager>('emFactory')();
  const renameForm = (to: string, on: EntityManager = em()): Promise<unknown> => on.execute(`update "forms" set "name" = ? where "id" = ?`, [to, form]);
  const renameOrganization = (to: string, on: EntityManager = em()): Promise<unknown> =>
    on.execute(`update "organizations" set "name" = ? where "id" = ?`, [to, organization]);

  /** Runs `erase` as a pass of `forms`; `ports` are published by `organizations`. */
  async function asPass(erase: (run: ErasurePassRun) => Promise<unknown>, ports: Record<string, object> = {}): Promise<unknown[]> {
    log.warn.mockClear();
    const container = h.container.createScope();
    container.register(Object.fromEntries(Object.entries(ports).map(([name, port]) => [name, asValue(port)])));
    const registry = new ErasurePassRegistry({ container: container as never });
    const pass = registry.register(
      'forms',
      {
        id: `guard-${randomUUID()}`,
        scopeReason: 'test: the write guard',
        ports: Object.keys(ports),
        hasWork: async () => true,
        accounts: async ({ after }) => (after === null ? [randomUUID()] : []),
        erase: (_id, run) => erase(run),
      },
      log as never,
    );
    registry.seal({ ownerOf: (name) => (name in ports ? 'organizations' : undefined) });
    expect(await pass.runOnce()).toBe('done');
    return log.warn.mock.calls.map(([details]) => details);
  }
  const refusalOf = (table: string, verb: string, writer = 'forms'): unknown => expect.objectContaining({ writer, table, verb });

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);
  beforeEach(async () => {
    await sql(`delete from "forms" where "id" = ?`, [form]);
    await sql(`delete from "organizations" where "id" = ?`, [organization]);
    await sql(
      `insert into "organizations" ("id", "name", "status", "vat_status", "is_personal", "registered_address", "created_at", "updated_at")
       values (?, 'kept', 'active', 'vat_exempt', true, '{}', now(), now())`,
      [organization],
    );
    await sql(
      `insert into "forms" ("id", "key", "name", "default_language", "definition") values (?, ?, 'own', 'en', '{}')`,
      [form, `guard-${RUN}`],
    );
  });
  afterAll(async () => {
    await sql(`delete from "forms" where "id" = ?`, [form]);
    await sql(`delete from "organizations" where "id" = ?`, [organization]);
    await teardownBackendServer(h);
  });

  it('writes its own table, by raw SQL and by a Command with its audit entry', async () => {
    const bus = h.container.resolve<CommandBus>('commandBus');
    const warned = await asPass(async () => {
      await renameForm('raw');
      await bus.run({
        action: 'forms.guard_probe',
        objectType: 'form',
        objectId: form,
        run: async ({ em: inner }) => {
          await inner.execute(`update "forms" set "name" = "name" || ' and command' where "id" = ?`, [form]);
          return { result: null, before: null, after: { renamed: true } };
        },
      });
    });
    expect(warned).toEqual([]);
    expect(await formName()).toBe('raw and command');
    expect(await sql(`select 1 from "audit_log_entries" where "action" = 'forms.guard_probe' and "object_id" = ?`, [form])).toHaveLength(1);
  });

  const FOREIGN: ReadonlyArray<readonly [string, string, () => Promise<unknown>]> = [
    [
      'a flush of the ORM',
      'update',
      async () => {
        const own = em();
        (await own.findOneOrFail(Organization, { id: organization }, { filters: false })).name = 'gone';
        await own.flush();
      },
    ],
    ['a native delete', 'delete', () => em().nativeDelete(Organization, { id: organization }, { filters: false })],
    ['raw SQL', 'update', () => renameOrganization('gone')],
    ['a connection of its own', 'delete', () => em().getConnection().execute(`delete from "organizations" where "id" = ?`, [organization])],
    [
      'a CTE under a select',
      'delete',
      () => em().execute(`with "x" as (delete from "organizations" where "id" = ? returning "id") select count(*) from "x"`, [organization]),
    ],
    ['a truncate', 'truncate', () => em().execute('truncate "organizations" cascade')],
    ['a schema change', 'alter', () => em().execute('alter table "organizations" drop column "name"')],
  ];

  it.each(FOREIGN)("refuses %s on another module's table; the account's unit rolls back", async (_how, verb, write) => {
    const warned = await asPass(() =>
      em().transactional(async (tx) => {
        await renameForm('half done', tx);
        await write();
      }),
    );
    expect(warned[0]).toEqual(refusalOf('organizations', verb));
    expect(warned.at(-1)).toMatchObject({ failed: 1 });
    expect(await legalName()).toBe('kept');
    expect(await formName()).toBe('own');
  });

  it("refuses a Command's foreign write, and the platform's own tables", async () => {
    const bus = h.container.resolve<CommandBus>('commandBus');
    const command = await asPass(() =>
      bus.run({
        action: 'forms.guard_probe',
        objectType: 'form',
        objectId: form,
        run: async ({ em: inner }) => ({ result: await renameOrganization('gone', inner), before: null, after: null }),
      }),
    );
    expect(command[0]).toEqual(refusalOf('organizations', 'update'));
    expect((await asPass(() => em().execute(`delete from "audit_log_entries"`)))[0]).toEqual(refusalOf('audit_log_entries', 'delete'));
    expect((await asPass(() => em().execute(`update "module_registrations" set "state" = 'disabled'`)))[0]).toEqual(
      refusalOf('module_registrations', 'update'),
    );
    expect(await legalName()).toBe('kept');
  });

  it('refuses what it cannot read, and the raw client', async () => {
    expect((await asPass(() => em().execute('do $$ begin perform 1; end $$')))[0]).toEqual(refusalOf('(not readable)', 'do'));
    expect((await asPass(async () => em().getKysely()))[0]).toEqual(refusalOf('(raw connection)', 'getClient'));
  });

  it('counts an account as failed when the pass swallowed the refusal, and names no value in the log', async () => {
    const warned = await asPass(() => renameOrganization('a secret name').catch(() => undefined));
    expect(warned.at(-1)).toMatchObject({ failed: 1 });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('a secret name');
  });

  it('stays with work the pass started and did not await', async () => {
    let late!: Promise<unknown>;
    await asPass(async () => {
      late = new Promise((resolve) => setTimeout(resolve, 200)).then(() => renameOrganization('late'));
      late.catch(() => undefined);
    });
    await expect(late).rejects.toThrow(/may not run update/);
    expect(await legalName()).toBe('kept');
  });

  it("a marked port writes its owner's tables and not the pass's; after the call the pass's count again", async () => {
    const port = {
      forget: () => renameOrganization('forgotten'),
      reach: () => renameForm('reached'),
    };
    const warned = await asPass(
      async (run) => {
        await run.port<typeof port>('guardPort')!.forget();
        await renameForm('after the call');
        await renameOrganization('directly').catch(() => undefined);
        await run.port<typeof port>('guardPort')!.reach();
      },
      { guardPort: port },
    );
    expect(await legalName()).toBe('forgotten');
    expect(await formName()).toBe('after the call');
    expect(warned.slice(0, 2)).toEqual([refusalOf('organizations', 'update'), refusalOf('forms', 'update', 'organizations')]);
  });

  it("leaves another module's subscriber to its own work", async () => {
    const events = h.container.resolve<EventBus>('eventBus');
    const off = events.on('forms.guard_probe' as never, (async () => void (await renameOrganization('by its owner'))) as never, { subscriber: 'organizations' });
    try {
      expect(await asPass(() => events.run(async () => events.emit('forms.guard_probe' as never, {} as never)))).toEqual([]);
    } finally {
      off();
    }
    expect(await legalName()).toBe('by its owner');
  });

  it('touches nothing outside a pass', async () => {
    await renameOrganization('free');
    expect(await legalName()).toBe('free');
  });
});
