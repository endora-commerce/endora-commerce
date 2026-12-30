/**
 * Issue #2474 — a transactional e-mail write is a Command (Constitution XIII).
 *
 * The writes the e-mail admin screens make on this module's own tables — a
 * reusable block's and a reusable template's create, update, content save and
 * removal, and an e-mail body's save and reset — run through the **real**
 * `CommandBus` here, with a recording audit port and an in-memory
 * EntityManager. The bus writes the one entry, naming the operator, in the
 * write's own transaction; the services write none by hand.
 *
 * `EmailBlock`, `EmailTemplate`, `TransactionalEmail`, their content rows and
 * their sales-channel bridges are `@GlobalEntity` and are about no
 * tenant-scoped record, so an entry may carry values
 * (`specs/conventions/audit-state.md` §5). The action names, the objects and
 * the recorded state are the ones written by hand before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { EmailBlock } from '../entities/email-block.entity.js';
import { EmailBlockSalesChannel } from '../entities/email-block-sales-channel.entity.js';
import { EmailTemplate } from '../entities/email-template.entity.js';
import { EmailTemplateSalesChannel } from '../entities/email-template-sales-channel.entity.js';
import { TransactionalEmail } from '../entities/transactional-email.entity.js';
import { TransactionalEmailContent } from '../entities/transactional-email-content.entity.js';
import type { BrandingService } from './branding.service.js';
import type { ContentResolver } from './content-resolver.js';
import { EmailBlockService } from './email-block.service.js';
import { EmailDefaultsRegistry } from './email-defaults-registry.js';
import { EmailTemplateService } from './email-template.service.js';
import type { EmbedResolver } from './embed-resolver.js';
import { TransactionalEmailService } from './transactional-email.service.js';

const ADMIN_USER = randomUUID();
const CHANNEL = randomUUID();
const EMAIL_ID = randomUUID();

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value !== null && typeof value === 'object' && '$ne' in value) {
      return row[key] !== (value as { $ne: unknown }).$ne;
    }
    return row[key] === value;
  });
}

const ENTITIES = [
  EmailBlock,
  EmailBlockSalesChannel,
  EmailTemplate,
  EmailTemplateSalesChannel,
  TransactionalEmail,
  TransactionalEmailContent,
] as const;

/**
 * Two views of the module's tables: the Command's transactional `em` (what the
 * bus forks) and the services' own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: Map<unknown, Row[]>) {
  const tables = new Map<unknown, Row[]>(ENTITIES.map((entity) => [entity, [...(stored.get(entity) ?? [])]]));
  const writesOutside: string[] = [];
  const table = (entity: unknown): Row[] => tables.get(entity) ?? [];
  const each = (rows: Row | Row[]): Row[] => (Array.isArray(rows) ? rows : [rows]);
  const reads = {
    findOne: async (entity: unknown, where: Row): Promise<Row | null> =>
      table(entity).find((row) => matches(row, where)) ?? null,
    find: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)).length,
  };
  const write = {
    // `em.create` persists what it creates, as MikroORM's `persistOnCreate`
    // does: the e-mail body save relies on it.
    create: (entity: new () => object, data: Row) => {
      const row = Object.assign(new entity(), data) as Row;
      table(entity).push(row);
      return row;
    },
    persist(rows: Row | Row[]) {
      for (const row of each(rows)) {
        const into = table(row.constructor);
        if (!into.includes(row)) into.push(row);
      }
      return this;
    },
    remove(rows: Row | Row[]) {
      for (const row of each(rows)) {
        const from = table(row.constructor);
        const at = from.indexOf(row);
        if (at >= 0) from.splice(at, 1);
      }
      return this;
    },
    flush: async () => undefined,
  };
  const tx = {
    ...reads,
    ...write,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    ...reads,
    create: (entity: new () => object, data: Row) => {
      writesOutside.push('create');
      return write.create(entity, data);
    },
    persist(rows: Row | Row[]) {
      writesOutside.push('persist');
      write.persist.call(this, rows);
      return this;
    },
    remove(rows: Row | Row[]) {
      writesOutside.push('remove');
      write.remove.call(this, rows);
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { table, tx, outside, writesOutside };
}

function storedBlock(extra: Row = {}): Row {
  return Object.assign(new EmailBlock(), {
    id: randomUUID(),
    code: 'promo_banner',
    name: 'Promo banner',
    description: null,
    active: true,
    content: { schema_version: 1, languages: {} },
    languages: ['en-US'],
    isSystem: false,
    version: 1,
    ...extra,
  }) as unknown as Row;
}

function storedTemplate(extra: Row = {}): Row {
  return Object.assign(new EmailTemplate(), {
    id: randomUUID(),
    code: 'newsletter_shell',
    name: 'Newsletter shell',
    description: null,
    content: { schema_version: 1, languages: {} },
    languages: ['en-US'],
    isSystem: false,
    version: 1,
    ...extra,
  }) as unknown as Row;
}

function storedEmail(): Row {
  return Object.assign(new TransactionalEmail(), {
    id: EMAIL_ID,
    code: 'order_confirmation',
    name: 'Order confirmation',
    ownerModule: 'orders',
    groupCode: 'orders',
    description: null,
    languages: ['en-US'],
    defaultSubject: { 'en-US': 'Order' },
    defaultContent: { schema_version: 1, languages: {} },
    variables: [],
    active: true,
  }) as unknown as Row;
}

function storedBody(extra: Row = {}): Row {
  return Object.assign(new TransactionalEmailContent(), {
    id: randomUUID(),
    emailId: EMAIL_ID,
    salesChannelId: null,
    language: 'en-US',
    subject: 'Stored',
    content: { root: { props: {} }, content: [] },
    version: 1,
    ...extra,
  }) as unknown as Row;
}

const tree = (text: string) => ({
  root: { props: {} },
  content: [{ type: 'transactional_emails.EmailText', props: { id: 't1', text, align: 'left' } }],
  zones: {},
});

function harness(stored: Map<unknown, Row[]> = new Map()) {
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
  // A writer that still records by hand reaches this port, not the bus's, so
  // its rows are counted in `handWritten` rather than as the Command's entry.
  const handPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return input as never;
    },
    record: auditPort.record,
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, events as never);
  const run = bus.run.bind(bus);
  const em = () => ems.outside as unknown as EntityManager;
  const assets = { visibleToCaller: async (ids: readonly string[]) => new Set(ids) };
  const contentResolver = {
    resolve: async (_em: unknown, _email: unknown, opts: { language: string }) => ({
      subject: 'Order',
      content: { root: { props: {} }, content: [] },
      source: 'default',
      version: null,
      language: opts.language,
    }),
  } as unknown as ContentResolver;

  // The second argument answers both the shape it has now (the Command Bus)
  // and the one it had before the Commands (the audit writer), so a service
  // still built the old way fails on what it records rather than on a
  // missing method.
  const busOrAudit = Object.assign({ run }, handPort) as never;
  // Issue #3776 — a channel offering Polish, so a save may add `pl-PL`.
  const channels = async () => [{ defaultLanguage: 'en-US', languages: ['en-US', 'pl-PL'] }];
  const blocks = new EmailBlockService(em, busOrAudit, undefined, assets, channels);
  const templates = new EmailTemplateService(em, busOrAudit, undefined, assets, channels);
  const emails = new TransactionalEmailService({
    emFactory: em,
    contentResolver,
    branding: {} as unknown as BrandingService,
    embeds: {} as unknown as EmbedResolver,
    defaults: new EmailDefaultsRegistry(),
    assets,
    auditLog: handPort,
    commandBus: { run },
  } as never);
  return { blocks, templates, emails, entries, handWritten, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'transactional e-mails command test', fn);
}

describe.each([
  {
    kind: 'block',
    objectType: 'email_block',
    entity: EmailBlock,
    bridge: EmailBlockSalesChannel,
    stored: storedBlock,
    service: (h: ReturnType<typeof harness>) => h.blocks,
    create: { code: 'promo_banner', name: 'Promo banner', languages: ['en-US'] },
  },
  {
    kind: 'template',
    objectType: 'email_template',
    entity: EmailTemplate,
    bridge: EmailTemplateSalesChannel,
    stored: storedTemplate,
    service: (h: ReturnType<typeof harness>) => h.templates,
    create: { code: 'newsletter_shell', name: 'Newsletter shell', languages: ['en-US'] },
  },
])('a reusable $kind write is a Command (#2474)', ({ objectType, entity, bridge, stored, service, create }) => {
  it(`create records one \`${objectType}.create\` entry naming the operator, on the transaction`, async () => {
    const h = harness();

    const detail = await asAdmin(() => service(h).create({ ...create, salesChannelIds: [CHANNEL] }));

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: `${objectType}.create`,
      objectType,
      objectId: detail.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { code: create.code, name: create.name },
    });
    expect(h.table(entity).map((r) => r['id'])).toEqual([detail.id]);
    expect(h.table(bridge).map((r) => r['salesChannelId'])).toEqual([CHANNEL]);
    expect(detail.salesChannelIds).toEqual([CHANNEL]);
  });

  it('a refused create (the code is taken) writes nothing and records nothing', async () => {
    const h = harness(new Map([[entity, [stored()]]]));

    await expect(asAdmin(() => service(h).create(create))).rejects.toMatchObject({ statusCode: 409 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.table(entity)).toHaveLength(1);
  });

  it(`patch records one \`${objectType}.update\` entry with the code and name`, async () => {
    const row = stored();
    const h = harness(new Map([[entity, [row]]]));

    await asAdmin(() => service(h).patch(row['id'] as string, { name: 'Renamed', salesChannelIds: [CHANNEL] }));

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: `${objectType}.update`,
      objectType,
      objectId: row['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { code: row['code'], name: 'Renamed' },
    });
    expect(row['name']).toBe('Renamed');
    expect(h.table(bridge).map((r) => r['salesChannelId'])).toEqual([CHANNEL]);
  });

  it('a refused patch (stale version) writes nothing and records nothing', async () => {
    const row = stored({ version: 3 });
    const h = harness(new Map([[entity, [row]]]));

    await expect(
      asAdmin(() => service(h).patch(row['id'] as string, { name: 'Renamed', expectedVersion: 2 })),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(row['name']).not.toBe('Renamed');
  });

  it(`setContent records one \`${objectType}.set_content\` entry with the language and new version`, async () => {
    const row = stored();
    const h = harness(new Map([[entity, [row]]]));

    await asAdmin(() =>
      service(h).setContent(row['id'] as string, 'pl-PL', { content: tree('Promo') as never, expectedVersion: 1 }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: `${objectType}.set_content`,
      objectType,
      objectId: row['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { language: 'pl-PL', version: 2 },
    });
    expect(row['version']).toBe(2);
    expect(row['languages']).toEqual(['en-US', 'pl-PL']);
  });

  it(`delete records one \`${objectType}.delete\` entry with the code, on the transaction`, async () => {
    const row = stored();
    const h = harness(new Map([[entity, [row]]]));

    await asAdmin(() => service(h).delete(row['id'] as string));

    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: `${objectType}.delete`,
      objectType,
      objectId: row['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { code: row['code'] },
      stateAfter: null,
    });
    expect(h.table(entity)).toEqual([]);
  });

  it('a refused delete (a system row) writes nothing and records nothing', async () => {
    const row = stored({ isSystem: true });
    const h = harness(new Map([[entity, [row]]]));

    await expect(asAdmin(() => service(h).delete(row['id'] as string))).rejects.toMatchObject({ statusCode: 409 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.table(entity)).toHaveLength(1);
  });
});

describe('an e-mail body write is a Command (#2474)', () => {
  const scope = { salesChannelId: null, language: 'en-US' };

  it('saveContent records one `transactional_email.content.saved` entry naming the operator, on the transaction', async () => {
    const h = harness(new Map([[TransactionalEmail, [storedEmail()]]]));

    const saved = await asAdmin(() =>
      h.emails.saveContent('order_confirmation', scope, { subject: 'Thanks', content: tree('Hi') as never }),
    );

    expect(saved).toMatchObject({ subject: 'Thanks', source: 'global', version: 1 });
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'transactional_email.content.saved',
      objectType: 'transactional_email',
      objectId: 'order_confirmation',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { scope },
    });
    expect(h.table(TransactionalEmailContent).map((r) => r['subject'])).toEqual(['Thanks']);
  });

  it('saveContent over a stored body bumps its version and records one entry', async () => {
    const body = storedBody({ version: 4 });
    const h = harness(new Map<unknown, Row[]>([[TransactionalEmail, [storedEmail()]], [TransactionalEmailContent, [body]]]));

    await asAdmin(() =>
      h.emails.saveContent('order_confirmation', scope, {
        subject: 'Again',
        content: tree('Hi') as never,
        expectedVersion: 4,
      }),
    );

    expect(body).toMatchObject({ subject: 'Again', version: 5 });
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries.map((e) => e.action)).toEqual(['transactional_email.content.saved']);
  });

  it('a refused save (stale version) writes nothing and records nothing', async () => {
    const body = storedBody({ version: 4 });
    const h = harness(new Map<unknown, Row[]>([[TransactionalEmail, [storedEmail()]], [TransactionalEmailContent, [body]]]));

    await expect(
      asAdmin(() =>
        h.emails.saveContent('order_confirmation', scope, {
          subject: 'Again',
          content: tree('Hi') as never,
          expectedVersion: 3,
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(body).toMatchObject({ subject: 'Stored', version: 4 });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('resetContent records one `transactional_email.content.reset` entry, on the transaction', async () => {
    const h = harness(new Map<unknown, Row[]>([[TransactionalEmail, [storedEmail()]], [TransactionalEmailContent, [storedBody()]]]));

    await asAdmin(() => h.emails.resetContent('order_confirmation', scope));

    expect(h.table(TransactionalEmailContent)).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'transactional_email.content.reset',
      objectType: 'transactional_email',
      objectId: 'order_confirmation',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { scope },
    });
  });

  it('resetContent with no stored body writes nothing and records nothing', async () => {
    const h = harness(new Map([[TransactionalEmail, [storedEmail()]]]));

    const resolved = await asAdmin(() => h.emails.resetContent('order_confirmation', scope));

    expect(resolved.source).toBe('default');
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });
});
