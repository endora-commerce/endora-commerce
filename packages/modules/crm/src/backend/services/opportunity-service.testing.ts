/**
 * The crm Opportunity service on a real `CommandBus` over a small in-memory
 * EntityManager — what `crm`'s co-located Command tests drive the module's own
 * code through (`specs/193-admin-form-extensions/` WP-H2, WP-E4). What is under
 * test there is what a Command hands the bus, not SQL. Module-local: never
 * emitted, so the package cannot ship it (`tsconfig.build.json`).
 */
import { randomUUID } from 'node:crypto';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { CrmOpportunityStatus } from '../entities/crm-opportunity-status.entity.js';
import { OpportunityCommandService, type OpportunityCommandServiceDeps } from './opportunity-command-port.js';
import { OpportunityService } from './opportunity-service.js';

export const ADMIN = '00000000-0000-4000-8000-000000193201';
export const ORG = '00000000-0000-4000-8000-000000193202';
export const CONTACT = '00000000-0000-4000-8000-000000193203';
export const HOOK_MODULE = 'acme_erp';
export const SENTINEL = 'S193H2-';

// ---------------------------------------------------------------------------
// An in-memory EntityManager: enough of MikroORM's surface for the two Commands.
// ---------------------------------------------------------------------------
type Row = Record<string, unknown>;

export class FakeEm {
  readonly tables = new Map<string, Row[]>();
  #sequence = 0;

  table(name: string): Row[] {
    let rows = this.tables.get(name);
    if (!rows) {
      rows = [];
      this.tables.set(name, rows);
    }
    return rows;
  }

  #matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, wanted]) => {
      if (wanted !== null && typeof wanted === 'object' && !Array.isArray(wanted)) {
        const operators = wanted as Record<string, unknown>;
        return Array.isArray(operators.$in) ? operators.$in.includes(row[key]) : true;
      }
      return row[key] === wanted;
    });
  }

  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    const row = Object.assign(new entity(), data);
    this.table(entity.name).push(row as Row);
    return row;
  }

  persist(row: object): this {
    const rows = this.table(row.constructor.name);
    if (!rows.includes(row as Row)) rows.push(row as Row);
    return this;
  }

  async findOne(entity: { name: string }, where: Row): Promise<Row | null> {
    return this.table(entity.name).find((row) => this.#matches(row, where)) ?? null;
  }

  async find(entity: { name: string }, where: Row = {}): Promise<Row[]> {
    return this.table(entity.name).filter((row) => this.#matches(row, where));
  }

  async count(entity: { name: string }, where: Row = {}): Promise<number> {
    // A Sales Channel is a platform record this stand-in does not hold: it exists.
    if (entity.name === 'SalesChannel') return 1;
    return (await this.find(entity, where)).length;
  }

  remove(row: object): this {
    const rows = this.table(row.constructor.name);
    const index = rows.indexOf(row as Row);
    if (index >= 0) rows.splice(index, 1);
    return this;
  }

  async nativeDelete(entity: { name: string }, where: Row): Promise<number> {
    const rows = this.table(entity.name);
    const doomed = rows.filter((row) => this.#matches(row, where));
    for (const row of doomed) rows.splice(rows.indexOf(row), 1);
    return doomed.length;
  }

  async execute(sql: string): Promise<Array<{ value: number }>> {
    return sql.includes('nextval') ? [{ value: (this.#sequence += 1) }] : [];
  }

  async flush(): Promise<void> {}

  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }

  fork(): this {
    return this;
  }
}

/**
 * `registry` is the sealed command-hook registry the bus consults — built by
 * the test from `crm`'s manifest and its hooks (`sealedCommandHookRegistry`),
 * or one with a field-rule check attached (`specs/193-admin-form-extensions/`
 * WP-E4). Taken from the caller so this module imports no test-kit: it is a
 * source file to the package manifest generator.
 */
/** What the bus is handed as `hooks`. */
type HookRegistry = NonNullable<NonNullable<ConstructorParameters<typeof CommandBus>[3]>['hooks']>;

export function harness(registry: HookRegistry, options: { readonly defaultAssignee?: string | null } = {}) {
  // command-coverage-ignore: a co-located tests' in-memory stand-in for the
  // EntityManager; it seeds a status row in memory and writes no database.
  const em = new FakeEm();
  em.create(CrmOpportunityStatus, { code: 'new', kind: 'open' } as never);
  const audits: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      audits.push(structuredClone(input));
      return input as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const bus = new CommandBus({ em } as never, audit as never, events as never, { hooks: registry });
  const commands: Array<{ command: Command<unknown>; result?: unknown }> = [];
  /** What the service said to the operator's log, and the refusal notices it asked for. */
  const warnings: Array<{ fields: Record<string, unknown>; message: string }> = [];
  const refusalNotices: unknown[] = [];
  const capturingBus = {
    run: async <T>(command: Command<T>): Promise<T> => {
      const seen: { command: Command<unknown>; result?: unknown } = { command: command as Command<unknown> };
      commands.push(seen);
      const result = await bus.run(command);
      seen.result = result;
      return result;
    },
  };
  const service = new OpportunityService({
    emFactory: () => em,
    commandBus: capturingBus,
    workflowRead: { loadGraph: async () => ({ initial: () => ({ code: 'new' }) }) },
    organizations: { findById: async (id: string) => ({ id }) },
    customerAccounts: { findInOrganization: async (id: string) => ({ id }) },
    adminUsers: { findByIds: async () => [] },
    assignment: {
      resolveDefault: async () => options.defaultAssignee ?? null,
      assertAssignable: async () => undefined,
      notifyAssigned: async () => undefined,
      notifyAutomaticCreationRefused: async (notice: unknown) => {
        refusalNotices.push(notice);
      },
    },
    tags: { resolve: async (_em: unknown, ids: readonly string[]) => ids.map((id) => ({ id, name: `${SENTINEL}TAG` })) },
    customFields: {
      validateAndMerge: async (_type: string, current: Record<string, unknown>, patch: Record<string, unknown>) => ({
        ...current,
        ...patch,
      }),
    },
    customFieldCarry: { plan: async () => ({ values: {}, carried: [], skipped: [] }) },
    references: { rowsFor: () => [] },
    mentions: { tell: async () => undefined },
    recalculateValue: async () => undefined,
    warn: (fields: Record<string, unknown>, message: string) => {
      warnings.push({ fields, message });
    },
  } as never);
  const port = new OpportunityCommandService({
    emFactory: () => em,
    workflowRead: { loadGraph: async () => ({}) },
    opportunities: () => service,
    assignment: () => ({}),
    transitions: () => ({}),
    links: () => ({}),
    comments: () => ({}),
    records: { findById: async (id: string) => ({ id }) },
    quoteTriggerRegistry: { has: () => false },
    quoteTriggers: () => ({}),
  } as unknown as OpportunityCommandServiceDeps);
  return { em, audits, commands, service, port, warnings, refusalNotices, outbox: () => em.table('CommandOutboxEntry') };
}

export const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScopeActingFor(ADMIN, 'crm unit test: hookable actions', fn);

export function seed(em: FakeEm): CrmOpportunity {
  // command-coverage-ignore: a co-located tests' fixture row on the in-memory
  // stand-in EntityManager; no database is written.
  return em.create(CrmOpportunity, {
    id: randomUUID(),
    number: 'OPP-000193',
    title: `${SENTINEL}TITLE`,
    description: `${SENTINEL}DESCRIPTION`,
    organizationId: ORG,
    customerAccountId: CONTACT,
    statusCode: 'new',
    valueMode: 'manual',
    manualValue: '193.19',
    currency: 'PLN',
    customFieldValues: { risk: `${SENTINEL}CF` },
    version: 2,
  });
}


export const createBody = {
  title: `${SENTINEL}TITLE`,
  description: `${SENTINEL}DESCRIPTION`,
  organizationId: ORG,
  customerAccountId: CONTACT,
  assignedAdminUserId: null,
  manualValue: '193.19',
  currency: 'PLN',
  customFieldValues: { risk: `${SENTINEL}CF` },
};
