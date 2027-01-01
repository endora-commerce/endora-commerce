/**
 * The CustomerAccount lifecycle as Commands (`specs/186-aggregate-ports/` T047,
 * T050, issue #1822): block, unblock, soft delete, restore, customer group,
 * standalone registration, profile update and e-mail verification, run by
 * `customerAccountCommandPort` on the **real** `CommandBus` and the **real**
 * `EventBus`, wired as the module wires them (`afterCommit` is
 * `eventBus.afterScope`), over an in-memory EntityManager whose audit entries
 * are kept only when its transaction commits (issue #1966).
 *
 * Until 0.113.0 the first five recorded their entry after the flush, on the
 * audit port's own connection, and the session revocation and the depletion
 * guard of a block lived in `customers`. What is held here is that each is one
 * entry inside the write's transaction, nothing when the write fails, the
 * actor the bus resolved, the sessions ended only after the commit, the
 * depletion guard inside the Command, and the caller's `source` recorded — or
 * refused before anything is read.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT, CustomerAccountEmailVerifiedEventV1Schema } from '@endora-commerce/contracts';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import {
  sealedBuyerSelfServiceCallGrants,
  sealedBuyerSelfServiceGrants,
  sealedCommandHookRegistry,
} from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerAccountCommandService } from '../services/customer-account-command-port.js';
import { createCustomerAccountMemberCommandPort } from '../services/customer-account-ports.js';

const ADMIN = '00000000-0000-4000-8000-000000182201';
const ORG = randomUUID();
const ADMINISTRATOR = randomUUID();
const MEMBER = randomUUID();

type Row = Record<string, unknown>;

class FakeEm {
  readonly accounts: CustomerAccount[] = [];
  flushes = 0;
  failCommit = false;
  committed = 0;
  lockedHolders = 0;
  /** Audit entries recorded on this transaction, kept by `transactional` only when it commits. */
  pendingAudit: RecordAuditInput[] = [];
  readonly committedAudit: RecordAuditInput[] = [];

  /** Open reset links, by account. */
  resetTokens: Array<{ customerAccountId: string; consumedAt: Date | null }> = [];

  async find(_entity: unknown, where: Row): Promise<Array<{ consumedAt: Date | null }>> {
    return this.resetTokens.filter((t) => t.customerAccountId === where['customerAccountId'] && t.consumedAt === null);
  }

  async findOne(_entity: unknown, where: Row): Promise<CustomerAccount | null> {
    return (
      this.accounts.find((row) =>
        Object.entries(where).every(([key, value]) => ((row as unknown as Row)[key] ?? null) === value),
      ) ?? null
    );
  }

  /**
   * Issue #2211 — every lock in the order it was taken: `organization` (the
   * facts' share-locked read), `accounts:<subject>[+administrators]` (the one
   * account-lock statement of `entityManagerAccountRoleStore`), `reload`.
   */
  readonly trace: string[] = [];
  /** Runs inside the account lock, as a write another transaction committed first. */
  beforeLock: (() => void) | null = null;

  /** The account lock of `entityManagerAccountRoleStore`: the subject, and the live, unblocked holders of the role. */
  async execute(_sql: string, params: string[]): Promise<Row[]> {
    const [subjectId, organizationId, roleId] = params;
    const withAdministrators = params.length > 1;
    this.trace.push(`accounts:${subjectId}${withAdministrators ? '+administrators' : ''}`);
    if (withAdministrators) this.lockedHolders += 1;
    this.beforeLock?.();
    return this.accounts
      .filter(
        (a) =>
          a.id === subjectId ||
          (withAdministrators &&
            a.organizationId === organizationId &&
            a.organizationRoleId === roleId &&
            a.deletedAt == null &&
            a.blockedAt == null),
      )
      .map((a) => ({
        id: a.id,
        organization_id: a.organizationId,
        organization_role_id: a.organizationRoleId,
        deleted_at: a.deletedAt ?? null,
        blocked_at: a.blockedAt ?? null,
      }));
  }

  /** The rows are the committed state here, so a reload finds them as they are. */
  async refresh(row: CustomerAccount): Promise<CustomerAccount | null> {
    this.trace.push('reload');
    return this.accounts.includes(row) ? row : null;
  }

  create<T extends object>(_entity: new () => T, data: Partial<T>): T {
    return Object.assign(new CustomerAccount(), data) as unknown as T;
  }

  persist(row: CustomerAccount): this {
    if (!this.accounts.includes(row)) this.accounts.push(row);
    return this;
  }

  async flush(): Promise<void> {
    this.flushes += 1;
  }

  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    this.pendingAudit = [];
    try {
      const result = await fn(this);
      if (this.failCommit) throw new Error('commit failed');
      this.committed += 1;
      this.committedAudit.push(...this.pendingAudit);
      return result;
    } finally {
      // A rolled-back transaction takes its audit entries with it.
      this.pendingAudit = [];
    }
  }

  fork(): this {
    return this;
  }
}

function harness(options: { personal?: boolean; buyerSelfServiceActions?: readonly string[] } = {}) {
  const em = new FakeEm();
  const entries = em.committedAudit;
  const handAudits: RecordAuditInput[] = [];
  const ended: string[] = [];
  const steps: string[] = [];
  const audit = {
    // Into the transaction's unit of work, as the platform's `recordWithin` does.
    recordWithin: (tem: FakeEm, input: RecordAuditInput) => {
      steps.push(`audit:${input.action}`);
      tem.pendingAudit.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handAudits.push(structuredClone(input));
      return input as never;
    },
  };
  // The real bus: work deferred through `afterScope` runs once the Command's
  // transaction has committed, and is dropped when it throws (issue #1926).
  const events = new EventBus();
  // `specs/193-admin-form-extensions/` D-300.10 — the bus admits `buyerSelfService`
  // only on an action a manifest lists; the module's own list by default.
  const declared = (options.buyerSelfServiceActions ?? manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action }));
  const hooks = sealedCommandHookRegistry({
    hookableActions: [],
    moduleDependencies: {},
    hooks: [],
    buyerSelfServiceActions: declared,
  });
  // `specs/189-command-middleware/` D-296.14 — the bus binds the claim against
  // the composition's grants; the port holds the grants its `registerModule`
  // received. A harness whose composition lists other actions mints the port's
  // grants elsewhere, as a module composed against another manifest set would.
  const composition = sealedBuyerSelfServiceGrants(declared);
  const owned = options.buyerSelfServiceActions === undefined
    ? composition
    : sealedBuyerSelfServiceGrants((manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action })));
  const commandBus = new CommandBus({ em } as never, audit as never, events, { hooks, buyerSelfServiceGrants: composition.registry });
  // `specs/189-command-middleware/` D-296.15 — the port checks its caller's
  // grant against the composition's call grants; `customers` holds the
  // registration's, as its manifest lists it.
  const calls = sealedBuyerSelfServiceCallGrants({
    owners: (manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action })),
    calls: [{ moduleId: 'customers', action: 'customer_account.register_standalone' }],
  });
  const provisioned: Array<{ em: unknown; customerAccountId: string; ran: boolean }> = [];
  const facts = { boundTo: [] as unknown[], personalReads: 0 };
  const port = new CustomerAccountCommandService({
    commandBus,
    buyerSelfServiceGrants: {
      create: owned.grantOf('customer_account.create'),
      registerStandalone: owned.grantOf('customer_account.register_standalone'),
    },
    buyerSelfServiceCallChecks: {
      create: calls.checkOf('customer_account.create'),
      registerStandalone: calls.checkOf('customer_account.register_standalone'),
    },
    emFactory: () => em as never,
    twoFactorEnrolments: async () => new Set<string>(),
    // Issue #1966 — `organizations`' facts, bound to the em each Command runs on.
    organizationFacts: (bound) => {
      facts.boundTo.push(bound);
      return {
        organization: async () => null,
        isPersonalLocked: async () => {
          facts.personalReads += 1;
          em.trace.push('organization');
          return options.personal === true;
        },
        isOwnPersonalOrganization: async () => false,
        findRole: async () => null,
        predefinedRoleId: async (_org, kind) => (kind === 'administrator' ? ADMINISTRATOR : MEMBER),
      };
    },
    personalOrganizations: {
      // Issue #2146 — `create` is not run here; the personal-membership rule allows.
      assertMembershipAllowedWithin: async () => undefined,
      // D-300.31 — the provisioning runs as the caller's child Command, through its `run`.
      provisionFor: async ({ em: tem, run }, input) => {
        const ran = await run({
          action: 'organization.personal.provision',
          objectType: 'organization',
          objectId: input.customerAccountId,
          run: async () => ({ result: true, skipAudit: true }),
        });
        provisioned.push({ em: tem, customerAccountId: input.customerAccountId, ran });
        return { id: ORG, administratorRoleId: ADMINISTRATOR };
      },
    },
    sessions: {
      destroyAllForCustomer: async (id) => {
        steps.push('sessions-ended');
        ended.push(id);
      },
    },
    // The module's own wiring (`backend/index.ts`).
    afterCommit: (fn) => events.afterScope(fn),
    hash: async (password) => `hashed:${password}`,
  });
  /** What `customers`' `ctx.buyerSelfServiceCallGrant('customer_account.register_standalone')` answers. */
  const registration = calls.grantOf('customers', 'customer_account.register_standalone');
  return { em, entries, handAudits, ended, steps, port, provisioned, commandBus, facts, registration, events };
}

function seed(em: FakeEm, overrides: Partial<CustomerAccount> = {}): CustomerAccount {
  const account = Object.assign(new CustomerAccount(), {
    id: randomUUID(),
    organizationId: ORG,
    organizationRoleId: MEMBER,
    email: `${randomUUID()}@example.test`,
    passwordHash: 'x',
    firstName: 'Ada',
    lastName: 'Lovelace',
    deletedAt: null,
    blockedAt: null,
    blockReason: null,
    anonymizedAt: null,
    emailVerifiedAt: null,
    customerGroupId: null,
    customFieldValues: {},
    ...overrides,
  });
  em.accounts.push(account);
  return account;
}

const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScopeActingFor(ADMIN, 'customer_accounts lifecycle command test', fn);
const asWorker = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('customer_accounts lifecycle command test', fn);

async function refusal(promise: Promise<unknown>): Promise<{ statusCode: number; code: string }> {
  try {
    await promise;
  } catch (error) {
    const e = error as { statusCode?: number; code?: string };
    return { statusCode: e.statusCode ?? 0, code: e.code ?? String(error) };
  }
  throw new Error('expected a refusal');
}

describe('customer_account.blocked / .unblocked', () => {
  it('records one entry in the transaction, stamps the acting administrator, then ends the sessions', async () => {
    const h = harness();
    const account = seed(h.em);

    const record = await asAdmin(() => h.port.block(account.id, { reason: 'Chargebacks' }));

    expect(record.blockedAt).not.toBeNull();
    expect(account).toMatchObject({ blockSource: 'staff', blockedByAdminUserId: ADMIN, blockReason: 'Chargebacks' });
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'customer_account.blocked',
      objectType: 'customer_account',
      objectId: account.id,
      actorAdminUserId: ADMIN,
      stateBefore: { blockedAt: null, blockSource: null, hasBlockReason: false },
      stateAfter: { blockSource: 'staff', hasBlockReason: true },
    });
    expect(h.handAudits).toEqual([]);
    expect(h.steps).toEqual(['audit:customer_account.blocked', 'sessions-ended']);
    expect(h.ended).toEqual([account.id]);
  });

  it('under a worker’s system scope stamps no administrator and records the caller’s source', async () => {
    const h = harness();
    const account = seed(h.em);

    await asWorker(() => h.port.block(account.id, {}, { source: 'erp.credit-hold' }));

    expect(account.blockedByAdminUserId).toBeNull();
    // Issue #2672 — the caller's code is the entry's own column, not a key of the state.
    expect(h.entries[0]).toMatchObject({ actorAdminUserId: null, callerSource: 'erp.credit-hold' });
    expect(h.entries[0]!.stateAfter).not.toHaveProperty('source');
    expect(h.ended).toEqual([account.id]);
  });

  it('is idempotent: an account already blocked records nothing and ends no session', async () => {
    const h = harness();
    const account = seed(h.em, { blockedAt: new Date(), blockSource: 'staff' });

    await asAdmin(() => h.port.block(account.id, { reason: null }));

    expect(h.entries).toEqual([]);
    expect(h.ended).toEqual([]);
  });

  it('refuses the last administrator of a company Organization, under the holders’ lock', async () => {
    const h = harness();
    const account = seed(h.em, { organizationRoleId: ADMINISTRATOR });

    expect(await refusal(asAdmin(() => h.port.block(account.id, {})))).toEqual({
      statusCode: 409,
      code: 'ORG_OWNER_DEPLETION',
    });
    expect(h.em.lockedHolders).toBe(1);
    expect(account.blockedAt).toBeNull();
    expect(h.entries).toEqual([]);
    expect(h.ended).toEqual([]);
  });

  /**
   * Issue #1966 — the depletion guard reads `organizations`' facts on the
   * Command's own transaction (the bus hands the fake em through
   * `transactional`), and asks the locked personal flag of an administrator
   * only: a member's block reads nothing of the Organization's row.
   */
  it.each([
    ['block', (h: ReturnType<typeof harness>, id: string) => h.port.block(id, {})],
    ['soft delete', (h: ReturnType<typeof harness>, id: string) => h.port.softDelete(id)],
  ] as const)('a %s reads the facts on the bus’s em, and the locked personal flag for an administrator only', async (_name, write) => {
    const h = harness({ personal: true });
    const member = seed(h.em);
    const admin = seed(h.em, { organizationRoleId: ADMINISTRATOR });

    await asAdmin(() => write(h, member.id));
    expect(h.facts.personalReads).toBe(0);
    await asAdmin(() => write(h, admin.id));
    expect(h.facts.personalReads).toBe(1);
    expect(h.facts.boundTo).toEqual([h.em, h.em]);
  });

  it('blocks an administrator another active administrator stands beside, and a personal Organization’s sole one', async () => {
    const company = harness();
    const first = seed(company.em, { organizationRoleId: ADMINISTRATOR });
    seed(company.em, { organizationRoleId: ADMINISTRATOR });
    await asAdmin(() => company.port.block(first.id, {}));
    expect(first.blockedAt).not.toBeNull();

    const personal = harness({ personal: true });
    const sole = seed(personal.em, { organizationRoleId: ADMINISTRATOR });
    await asAdmin(() => personal.port.block(sole.id, {}));
    expect(sole.blockedAt).not.toBeNull();
    expect(personal.em.lockedHolders).toBe(0);
  });

  /**
   * Issue #2211 — the lock order of `lockOrganizations`: an administrator's
   * Organization (`for share`) before the one account lock, which carries the
   * administrators only when the guard applies; then the reload, on which every
   * decision is taken.
   */
  it.each([
    ['block', (h: ReturnType<typeof harness>, id: string) => h.port.block(id, {})],
    ['soft delete', (h: ReturnType<typeof harness>, id: string) => h.port.softDelete(id)],
  ] as const)('a %s takes the Organization, then one account lock, then reloads (#2211)', async (_name, write) => {
    const company = harness();
    const member = seed(company.em);
    const admin = seed(company.em, { organizationRoleId: ADMINISTRATOR });
    seed(company.em, { organizationRoleId: ADMINISTRATOR });
    await asAdmin(() => write(company, member.id));
    expect(company.em.trace).toEqual([`accounts:${member.id}`, 'reload']);
    company.em.trace.length = 0;
    await asAdmin(() => write(company, admin.id));
    expect(company.em.trace).toEqual(['organization', `accounts:${admin.id}+administrators`, 'reload']);

    const personal = harness({ personal: true });
    const sole = seed(personal.em, { organizationRoleId: ADMINISTRATOR });
    await asAdmin(() => write(personal, sole.id));
    expect(personal.em.trace).toEqual(['organization', `accounts:${sole.id}`, 'reload']);
  });

  it.each([
    ['block', (h: ReturnType<typeof harness>, id: string) => h.port.block(id, {})],
    ['soft delete', (h: ReturnType<typeof harness>, id: string) => h.port.softDelete(id)],
  ] as const)('a %s is refused 409 VERSION_CONFLICT when the account’s role changed while it waited (#2211)', async (_name, write) => {
    const h = harness();
    const admin = seed(h.em, { organizationRoleId: ADMINISTRATOR });
    seed(h.em, { organizationRoleId: ADMINISTRATOR });
    h.em.beforeLock = () => {
      admin.organizationRoleId = MEMBER;
    };
    expect(await refusal(asAdmin(() => write(h, admin.id)))).toEqual({ statusCode: 409, code: 'VERSION_CONFLICT' });
    expect(admin.blockedAt).toBeNull();
    expect(admin.deletedAt).toBeNull();
    expect(h.entries).toEqual([]);
  });

  it('decides on the reloaded row: a block that finds the account blocked meanwhile records nothing (#2211)', async () => {
    const h = harness();
    const account = seed(h.em);
    h.em.beforeLock = () => {
      account.blockedAt = new Date();
    };
    await asAdmin(() => h.port.block(account.id, {}));
    expect(h.entries).toEqual([]);
    expect(h.ended).toEqual([]);
  });

  /**
   * Issue #1966 — on the real `EventBus` and the module's `afterScope` wiring:
   * the Command has run to its end (its entry recorded, the revocation queued)
   * and only then does the transaction fail, so a revocation run before the
   * commit, or an entry kept outside the transaction, would show here.
   */
  it.each([
    ['customer_account.blocked', (h: ReturnType<typeof harness>, id: string) => h.port.block(id, {})],
    ['customer_account.deleted', (h: ReturnType<typeof harness>, id: string) => h.port.softDelete(id)],
  ] as const)('%s ends no session and records nothing when the transaction does not commit', async (action, write) => {
    const h = harness();
    const account = seed(h.em);
    h.em.failCommit = true;

    await expect(asAdmin(() => write(h, account.id))).rejects.toThrow('commit failed');
    expect(h.steps).toEqual([`audit:${action}`]);
    expect(h.ended).toEqual([]);
    expect(h.entries).toEqual([]);
    expect(h.em.committed).toBe(0);
  });

  it('refuses a reason over the admin body’s limit, and a malformed source, before anything is read', async () => {
    const h = harness();
    const account = seed(h.em);

    expect(await refusal(asAdmin(() => h.port.block(account.id, { reason: 'x'.repeat(1001) })))).toEqual({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
    });
    expect(await refusal(asAdmin(() => h.port.block(account.id, {}, { source: 'ERP Sync!' })))).toEqual({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
    });
    expect(account.blockedAt).toBeNull();
    expect(h.em.flushes).toBe(0);
  });

  it('answers 404 CUSTOMER_NOT_FOUND for a removed, unknown or malformed id', async () => {
    const h = harness();
    const removed = seed(h.em, { deletedAt: new Date() });
    for (const id of [removed.id, randomUUID(), 'not-a-uuid']) {
      expect(await refusal(asAdmin(() => h.port.block(id, {})))).toEqual({ statusCode: 404, code: 'CUSTOMER_NOT_FOUND' });
    }
  });

  it('unblocks, clearing the block, and records nothing for an account not blocked', async () => {
    const h = harness();
    const account = seed(h.em, { blockedAt: new Date(), blockSource: 'staff', blockReason: 'x', blockedByAdminUserId: ADMIN });

    await asAdmin(() => h.port.unblock(account.id));
    await asAdmin(() => h.port.unblock(account.id));

    expect(account).toMatchObject({ blockedAt: null, blockSource: null, blockReason: null, blockedByAdminUserId: null });
    expect(h.entries.map((e) => e.action)).toEqual(['customer_account.unblocked']);
    expect(h.entries[0]?.stateAfter).toEqual({ blockedAt: null, blockSource: null, hasBlockReason: false });
  });
});

describe('customer_account.deleted / .restored', () => {
  it('soft-deletes, names the requesting administrator, then ends the sessions', async () => {
    const h = harness();
    const account = seed(h.em);

    await asAdmin(() => h.port.softDelete(account.id));

    expect(account.deletedAt).not.toBeNull();
    expect(account.deletionRequestedByAdminUserId).toBe(ADMIN);
    expect(h.entries[0]).toMatchObject({ action: 'customer_account.deleted', stateBefore: { deletedAt: null } });
    expect(h.steps).toEqual(['audit:customer_account.deleted', 'sessions-ended']);
  });

  it('refuses a second deletion and the last company administrator, writing nothing', async () => {
    const h = harness();
    const deleted = seed(h.em, { deletedAt: new Date() });
    const admin = seed(h.em, { organizationRoleId: ADMINISTRATOR });

    expect(await refusal(asAdmin(() => h.port.softDelete(deleted.id)))).toEqual({
      statusCode: 409,
      code: 'CUSTOMER_ALREADY_DELETED',
    });
    expect(await refusal(asAdmin(() => h.port.softDelete(admin.id)))).toEqual({
      statusCode: 409,
      code: 'ORG_OWNER_DEPLETION',
    });
    expect(admin.deletedAt).toBeNull();
    expect(h.entries).toEqual([]);
    expect(h.ended).toEqual([]);
  });

  it('restores a deleted account; refuses one not deleted and one already anonymised', async () => {
    const h = harness();
    const deleted = seed(h.em, { deletedAt: new Date(), deletionRequestedByAdminUserId: ADMIN });
    const live = seed(h.em);
    const anonymized = seed(h.em, { deletedAt: new Date(), anonymizedAt: new Date() });

    await asAdmin(() => h.port.restore(deleted.id));
    expect(deleted).toMatchObject({ deletedAt: null, deletionRequestedByAdminUserId: null });
    expect(await refusal(asAdmin(() => h.port.restore(live.id)))).toEqual({ statusCode: 409, code: 'CUSTOMER_NOT_DELETED' });
    expect(await refusal(asAdmin(() => h.port.restore(anonymized.id)))).toEqual({
      statusCode: 409,
      code: 'CUSTOMER_RESTORE_WINDOW_ELAPSED',
    });
    expect(h.entries.map((e) => [e.action, e.stateBefore, e.stateAfter])).toEqual([
      ['customer_account.restored', { deletedAt: 'set' }, { deletedAt: null }],
    ]);
  });
});

describe('the withdrawal of an account is announced after its commit', () => {
  /** Every announcement of `names`, in order, recorded beside the harness's own steps. */
  function announcements(h: ReturnType<typeof harness>, ...names: string[]): Array<{ name: string; payload: Row }> {
    const seen: Array<{ name: string; payload: Row }> = [];
    for (const name of names) {
      h.events.on(name, (payload) => {
        h.steps.push(`event:${name}`);
        seen.push({ name, payload: payload as unknown as Row });
      });
    }
    return seen;
  }

  it('announces customer_account.blocked.v1 once, after the commit and the end of the sessions', async () => {
    const h = harness();
    const account = seed(h.em);
    const seen = announcements(h, 'customer_account.blocked.v1');

    await asAdmin(() => h.port.block(account.id, { reason: null }));

    expect(seen).toEqual([
      {
        name: 'customer_account.blocked.v1',
        payload: {
          eventId: expect.any(String),
          occurredAt: expect.any(String),
          customerAccountId: account.id,
          organizationId: ORG,
        },
      },
    ]);
    expect(h.steps).toEqual(['audit:customer_account.blocked', 'sessions-ended', 'event:customer_account.blocked.v1']);
  });

  it('announces nothing for an account already blocked, for an unblock or for a refused block', async () => {
    const h = harness();
    const blocked = seed(h.em, { blockedAt: new Date(), blockSource: 'staff' });
    const administrator = seed(h.em, { organizationRoleId: ADMINISTRATOR });
    const seen = announcements(h, 'customer_account.blocked.v1', 'customer_account.deleted.v1');

    await asAdmin(() => h.port.block(blocked.id, { reason: null }));
    await asAdmin(() => h.port.unblock(blocked.id));
    await refusal(asAdmin(() => h.port.block(administrator.id, { reason: null })));

    expect(seen).toEqual([]);
  });

  it('announces customer_account.deleted.v1 once a soft delete commits, and nothing for a restore', async () => {
    const h = harness();
    const account = seed(h.em);
    const seen = announcements(h, 'customer_account.deleted.v1');

    await asAdmin(() => h.port.softDelete(account.id));
    await asAdmin(() => h.port.restore(account.id));

    expect(seen).toEqual([
      {
        name: 'customer_account.deleted.v1',
        payload: {
          eventId: expect.any(String),
          occurredAt: expect.any(String),
          customerAccountId: account.id,
          organizationId: ORG,
        },
      },
    ]);
  });

  it('announces nothing when the write does not commit', async () => {
    const h = harness();
    const account = seed(h.em);
    const seen = announcements(h, 'customer_account.blocked.v1', 'customer_account.deleted.v1');
    h.em.failCommit = true;

    await expect(asAdmin(() => h.port.block(account.id, { reason: null }))).rejects.toThrow('commit failed');
    await expect(asAdmin(() => h.port.softDelete(account.id))).rejects.toThrow('commit failed');

    expect(seen).toEqual([]);
  });
});

describe('customer_account.group_assigned', () => {
  it('sets and clears the direct group, the ids on both sides', async () => {
    const h = harness();
    const account = seed(h.em);
    const group = randomUUID();

    await asAdmin(() => h.port.setCustomerGroup(account.id, { customerGroupId: group }));
    await asAdmin(() => h.port.setCustomerGroup(account.id, { customerGroupId: null }));

    expect(account.customerGroupId).toBeNull();
    expect(h.entries.map((e) => [e.stateBefore, e.stateAfter])).toEqual([
      [{ customerGroupId: null }, { customerGroupId: group }],
      [{ customerGroupId: group }, { customerGroupId: null }],
    ]);
    expect(await refusal(asAdmin(() => h.port.setCustomerGroup(account.id, { customerGroupId: 'nope' })))).toEqual({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
    });
  });
});

describe('customer_account.register_standalone', () => {
  it('provisions the personal Organization on the Command’s transaction and records the creation by name', async () => {
    const h = harness();

    const record = await asWorker(() =>
      h.port.createStandalone({ email: 'Ada@Example.TEST', password: 'pw', firstName: 'Ada', lastName: 'L', preferredLanguage: 'pl-PL' }),
    );

    expect(h.provisioned).toEqual([{ em: h.em, customerAccountId: record.id, ran: true }]);
    expect(record).toMatchObject({ email: 'ada@example.test', organizationId: ORG, organizationRoleId: ADMINISTRATOR });
    expect(h.em.accounts[0]).toMatchObject({ passwordHash: 'hashed:pw', preferredLanguage: 'pl-PL' });
    // Issue #2023 — the account row is written by the child
    // `customer_account.create`, whose entry is recorded beside the root's.
    expect(h.entries.map((entry) => entry.action).sort()).toEqual([
      'customer_account.create',
      'customer_account.register_standalone',
    ]);
    const root = h.entries.find((entry) => entry.action === 'customer_account.register_standalone');
    const child = h.entries.find((entry) => entry.action === 'customer_account.create');
    expect(root).toMatchObject({
      objectId: record.id,
      actorAdminUserId: null,
      stateBefore: null,
      stateAfter: { organizationRoleId: ADMINISTRATOR, emailVerified: false },
    });
    expect(child).toMatchObject({
      objectId: record.id,
      actorAdminUserId: null,
      stateBefore: null,
      stateAfter: { organizationRoleId: ADMINISTRATOR, emailVerified: false },
    });
    expect(child?.stateAfter).not.toHaveProperty('buyerSelfServiceCaller');
    expect(JSON.stringify(h.entries)).not.toContain('ada@example.test');
  });

  it('puts a caller’s buyerSelfService on the Command, which the manifest lists (D-300.10 as amended, 189 D-296.15)', async () => {
    expect(manifest.buyerSelfServiceActions).toContain('customer_account.register_standalone');
    const h = harness();
    const record = await asWorker(() =>
      h.port.createStandalone({ email: 'buyer@example.test', password: 'pw', firstName: 'B', lastName: 'Y' }, { buyerSelfService: h.registration }),
    );
    expect(record.organizationId).toBe(ORG);
    // Issue #2250 — the entry names the module whose call grant was checked.
    // The child `customer_account.create` inherits the claim and names no caller.
    expect(h.entries.find((entry) => entry.action === 'customer_account.register_standalone')?.stateAfter).toMatchObject({
      buyerSelfServiceCaller: 'customers',
    });
    expect(h.entries.find((entry) => entry.action === 'customer_account.create')?.stateAfter).not.toHaveProperty(
      'buyerSelfServiceCaller',
    );
    // Refused outright where no manifest lists the action: the claim did reach the Command.
    const undeclared = harness({ buyerSelfServiceActions: [] });
    await expect(
      asWorker(() =>
        undeclared.port.createStandalone(
          { email: 'buyer2@example.test', password: 'pw', firstName: 'B', lastName: 'Y' },
          { buyerSelfService: undeclared.registration },
        ),
      ),
    ).rejects.toMatchObject({ name: 'UndeclaredBuyerSelfServiceActionError' });
    // Without the option the Command carries no flag, so a system caller is bound.
    const bare = harness({ buyerSelfServiceActions: [] });
    await asWorker(() => bare.port.createStandalone({ email: 'system@example.test', password: 'pw', firstName: 'S', lastName: 'Y' }));
    expect(bare.provisioned).toHaveLength(1);
    for (const entry of bare.entries) expect(entry.stateAfter).not.toHaveProperty('buyerSelfServiceCaller');
  });

  it('refuses an address already registered, provisioning nothing', async () => {
    const h = harness();
    seed(h.em, { email: 'taken@example.test' });

    expect(
      await refusal(asWorker(() => h.port.createStandalone({ email: 'TAKEN@example.test', password: 'pw', firstName: 'A', lastName: 'B' }))),
    ).toEqual({ statusCode: 409, code: 'EMAIL_ALREADY_REGISTERED' });
    expect(h.provisioned).toEqual([]);
    expect(h.entries).toEqual([]);
  });
});

describe('customer_account.update_profile / .email_verified', () => {
  it('names the changed fields; a new address clears the confirmation', async () => {
    const h = harness();
    const account = seed(h.em, { emailVerifiedAt: new Date() });

    await asAdmin(() => h.port.updateProfile(account.id, { email: 'New@Example.test', firstName: 'Grace' }));

    expect(account).toMatchObject({ email: 'new@example.test', firstName: 'Grace', emailVerifiedAt: null });
    expect(h.entries[0]).toMatchObject({
      action: 'customer_account.update_profile',
      stateBefore: null,
      stateAfter: { changedFields: ['email', 'emailVerifiedAt', 'firstName'] },
    });
    expect(h.handAudits).toEqual([]);
  });

  it('ends the open reset links of an account that gets another address, and only then', async () => {
    const h = harness();
    const account = seed(h.em);
    const link = { customerAccountId: account.id, consumedAt: null as Date | null };
    const other = { customerAccountId: randomUUID(), consumedAt: null };
    h.em.resetTokens.push(link, other);

    await asAdmin(() => h.port.updateProfile(account.id, { email: account.email, firstName: 'Grace' }));
    expect(link.consumedAt).toBeNull();

    await asAdmin(() => h.port.updateProfile(account.id, { email: 'new@example.test' }));
    expect(link.consumedAt).toBeInstanceOf(Date);
    expect(other.consumedAt).toBeNull();
  });

  it('refuses an address another live account holds', async () => {
    const h = harness();
    seed(h.em, { email: 'held@example.test' });
    const account = seed(h.em);

    expect(await refusal(asAdmin(() => h.port.updateProfile(account.id, { email: 'held@example.test' })))).toEqual({
      statusCode: 409,
      code: 'EMAIL_ALREADY_REGISTERED',
    });
    expect(h.entries).toEqual([]);
  });

  it('stamps the confirmation once and records only the first', async () => {
    const h = harness();
    const account = seed(h.em);
    const first = new Date('2026-11-01T10:00:00Z');

    const announced: unknown[] = [];
    h.events.on(CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT, (payload) => {
      announced.push(CustomerAccountEmailVerifiedEventV1Schema.parse(payload));
    });

    await asWorker(() => h.port.markEmailVerified(account.id, { verifiedAt: first }));
    await asWorker(() => h.port.markEmailVerified(account.id, { verifiedAt: new Date() }));

    // Ids only, and only for the stamp that was set.
    expect(announced).toEqual([
      expect.objectContaining({ customerAccountId: account.id, organizationId: account.organizationId }),
    ]);

    expect(account.emailVerifiedAt).toBe(first);
    expect(h.entries.map((e) => [e.action, e.stateBefore, e.stateAfter])).toEqual([
      ['customer_account.email_verified', { emailVerifiedAt: null }, { emailVerifiedAt: first.toISOString() }],
    ]);
    expect(await refusal(asWorker(() => h.port.markEmailVerified(randomUUID(), { verifiedAt: first })))).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
  });

  it('stamps only the address that was proven, a verified account included (#3174)', async () => {
    const h = harness();
    const account = seed(h.em, { email: 'now@example.test' });
    const stamp = (expectedEmail: string) =>
      asWorker(() =>
        h.commandBus.run(
          createCustomerAccountMemberCommandPort(NO_CREATE).markEmailVerifiedCommand(account.id, {
            verifiedAt: new Date(),
            expectedEmail,
          }) as unknown as Command<unknown>,
        ),
      );
    const refused = { statusCode: 400, code: 'TOKEN_INVALID_OR_EXPIRED' };

    expect(await refusal(stamp('before@example.test'))).toEqual(refused);
    expect(account.emailVerifiedAt).toBeNull();
    expect(h.entries).toEqual([]);

    const read = vi.spyOn(h.em, 'findOne');
    await stamp('now@example.test');
    expect(read.mock.calls.at(-1)![2 as never], 'the address compared is the one in the database').toMatchObject({ refresh: true });
    expect(account.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await refusal(stamp('before@example.test'))).toEqual(refused);
  });

  /**
   * Issue #2128 — `organizations`' verification link runs the stamp as a child
   * of its own `organization.email_verified`, so the stamp, the token and both
   * entries commit together. `customerAccountMemberCommandPort` publishes the
   * same Command the port above runs top-level.
   */
  // The e-mail stamp never creates an account, so it never asks the
  // personal-organization rule (#2146).
  const NO_CREATE = {
    personalMembership: () => {
      throw new Error('test: the e-mail stamp does not create an account');
    },
  };

  it('publishes the same stamp as a child Command: its own entry, in the caller\'s one transaction', async () => {
    const h = harness();
    const account = seed(h.em);
    const first = new Date('2026-11-01T10:00:00Z');
    const factory = createCustomerAccountMemberCommandPort(NO_CREATE);
    const parent = (verifiedAt: Date): Command<unknown> => ({
      action: 'organization.email_verified',
      objectType: 'organization',
      objectId: ORG,
      run: async ({ run }) => ({
        result: await run!(factory.markEmailVerifiedCommand(account.id, { verifiedAt }) as unknown as Command<unknown>),
        after: { customerAccountId: account.id },
      }),
    });

    const stamped = await asWorker(() => h.commandBus.run(parent(first)));
    const repeated = await asWorker(() => h.commandBus.run(parent(new Date())));

    expect(stamped).toEqual({ customerAccountId: account.id, emailVerifiedAt: first, alreadyVerified: false });
    // A repeat keeps the first stamp and records nothing of its own.
    expect(repeated).toEqual({ customerAccountId: account.id, emailVerifiedAt: first, alreadyVerified: true });
    expect(h.em.committed).toBe(2);
    expect(h.entries.map((e) => [e.action, e.objectId, e.stateBefore, e.stateAfter])).toEqual([
      ['customer_account.email_verified', account.id, { emailVerifiedAt: null }, { emailVerifiedAt: first.toISOString() }],
      ['organization.email_verified', ORG, null, { customerAccountId: account.id }],
      ['organization.email_verified', ORG, null, { customerAccountId: account.id }],
    ]);
    expect(factory.markEmailVerifiedCommand(account.id, { verifiedAt: first })).toMatchObject({
      action: 'customer_account.email_verified',
      objectType: 'customer_account',
      objectId: account.id,
    });
  });

  it('refuses an unknown account inside the caller\'s Command, which then records nothing', async () => {
    const h = harness();
    const factory = createCustomerAccountMemberCommandPort(NO_CREATE);
    const parent: Command<unknown> = {
      action: 'organization.email_verified',
      objectType: 'organization',
      objectId: ORG,
      run: async ({ run }) => ({
        result: await run!(factory.markEmailVerifiedCommand(randomUUID(), { verifiedAt: new Date() }) as unknown as Command<unknown>),
      }),
    };

    expect(await refusal(asWorker(() => h.commandBus.run(parent)))).toEqual({ statusCode: 404, code: 'NOT_FOUND' });
    expect(h.entries).toEqual([]);
    expect(h.em.committed).toBe(0);
  });
});
