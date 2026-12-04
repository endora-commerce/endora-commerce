/**
 * `specs/191-membership-join-requests/` T020 (`contracts/membership-port.md`
 * §4) — `customer_account.organization.change` in the mode `move`, held to its
 * ref and run on a real `CommandBus` with a sealed hook registry: a hook is
 * handed ids and codes, the outbox row carries list-1 values only, and a
 * `beforeCommit` veto leaves no audit entry, no event and no outbox row. The
 * rollback of the row itself over a real database is
 * `backend/test/integration/customer_accounts/membership-worker-move.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS as ACCOUNTS,
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  type CustomerAccountOrganizationChangeHookData,
  type CustomerAccountRecord,
  type OrganizationRecord,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal, type CommandHookEntry } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectHookableCommand, recordingCommandHooks, sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';
import type { CustomerAccount } from '../entities/customer-account.entity.js';
import { makeChangeOrganizationCommand, type ChangeOrganizationCommandDeps } from './customer-account-change-organization.command.js';

const PERSONAL = '00000000-0000-4000-8000-000000191d01';
const COMPANY = '00000000-0000-4000-8000-000000191d02';
const ACCOUNT = '00000000-0000-4000-8000-000000191d03';
const PERSONAL_ADMIN = '00000000-0000-4000-8000-000000191d04';
const COMPANY_MEMBER = '00000000-0000-4000-8000-000000191d05';
const HOOK_MODULE = 'acme_erp';

function harness(entries: readonly CommandHookEntry[]) {
  const account = {
    id: ACCOUNT,
    email: 'anna@example.test',
    organizationId: PERSONAL,
    organizationRoleId: PERSONAL_ADMIN,
    deletedAt: null,
  } as unknown as CustomerAccount;
  const outbox: unknown[] = [];
  const em = {
    findOne: async () => account,
    flush: async () => undefined,
    // Issue #2211 — the account lock and its reload.
    execute: async () => [],
    refresh: async (row: unknown) => row,
    persist(row: { constructor: { name: string } }) {
      if (row.constructor.name === 'CommandOutboxEntry') outbox.push((row as unknown as { data: unknown }).data);
      return this;
    },
    create: <T extends object>(entity: new () => T, data: Partial<T>) => Object.assign(new entity(), data),
    transactional: async <T>(fn: (em: unknown) => Promise<T>) => fn(em),
    fork() {
      return this;
    },
  };
  const audits: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      audits.push(input);
      return input as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const registry = sealedCommandHookRegistry({
    hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'customer_accounts', ...declaration })),
    moduleDependencies: { [HOOK_MODULE]: ['customer_accounts'] },
    hooks: [{ moduleId: HOOK_MODULE, entries }],
  });
  const bus = new CommandBus({ em } as never, audit as never, events as never, { hooks: registry });
  const deps: ChangeOrganizationCommandDeps = {
    organizationFacts: () => ({
      findRole: async (organizationId, roleId) =>
        organizationId === COMPANY && roleId === COMPANY_MEMBER ? ({ id: roleId, kind: 'member', name: 'Member' } as never) : null,
      predefinedRoleId: async () => COMPANY_MEMBER,
      organization: async (id: string) =>
        ({ id, isPersonal: id === PERSONAL, deletedAt: null, mergedIntoOrganizationId: null }) as unknown as OrganizationRecord,
      isPersonalLocked: async () => {
        throw new Error('test: the move reads the source through organization(), not the depletion guard’s read');
      },
      isOwnPersonalOrganization: async () => false,
    }),
    personalMembership: () => ({ assertMembershipAllowedWithin: async () => undefined }),
    recordMerge: () => ({ getWithin: async () => null }),
    personalOrganizations: () => ({
      provisionFor: async () => ({ id: PERSONAL, administratorRoleId: PERSONAL_ADMIN }),
    }),
    toRecord: async (row) => ({ id: row.id, organizationId: row.organizationId }) as unknown as CustomerAccountRecord,
  };
  const command = () =>
    makeChangeOrganizationCommand(deps, { customerAccountId: ACCOUNT, organizationId: COMPANY, source: 'integration' });
  return { account, outbox, audits, events, bus, deps, command };
}

const asWorker = <T>(fn: () => Promise<T>) => withSystemScope('customer_accounts unit test: membership hooks', fn);

const afterCommit: CommandHookEntry = {
  id: 'follow-membership',
  on: ACCOUNTS.changeOrganization,
  phase: 'afterCommit',
  handler: async () => undefined,
};

describe('customer_account.organization.change is hookable (191 T020)', () => {
  it('supplies hookData and list-1 outboxData for a move', async () => {
    const h = harness([]);
    const command = h.command();
    const outcome = await command.run({ em: { findOne: async () => h.account, flush: async () => undefined, execute: async () => [], refresh: async (row: unknown) => row } } as never);
    expectHookableCommand(command, ACCOUNTS.changeOrganization, { result: outcome.result, sentinels: ['anna@example.test'] });
  });

  it('hands a hook ids and codes, writes one outbox row and one event', async () => {
    const recording = recordingCommandHooks();
    const h = harness([recording.on(ACCOUNTS.changeOrganization), afterCommit]);

    await asWorker(() => h.bus.run(h.command()));

    const data = recording.calls[0]?.data as CustomerAccountOrganizationChangeHookData;
    expect(data).toEqual({
      customerAccountId: ACCOUNT,
      fromOrganizationId: PERSONAL,
      toOrganizationId: COMPANY,
      fromOrganizationIsPersonal: true,
      toOrganizationIsPersonal: false,
      organizationRoleId: COMPANY_MEMBER,
      mode: 'move',
      source: 'integration',
      mergeId: null,
    });
    expect(h.outbox).toEqual([
      {
        customerAccountId: ACCOUNT,
        fromOrganizationId: PERSONAL,
        toOrganizationId: COMPANY,
        organizationRoleId: COMPANY_MEMBER,
        mode: 'move',
        source: 'integration',
        organizationId: COMPANY,
      },
    ]);
    expect(h.audits.map((entry) => entry.action)).toEqual(['customer_account.organization.change']);
    expect(h.events.emit).toHaveBeenCalledTimes(1);
    expect(h.events.emit.mock.calls[0]?.[0]).toBe(CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT);
  });

  it('a beforeCommit veto records no entry, emits no event and writes no outbox row', async () => {
    const recording = recordingCommandHooks();
    const h = harness([
      recording.on(ACCOUNTS.changeOrganization, {
        then: () => {
          throw new CommandHookRefusal(409, 'FORBIDDEN', 'Moves into this company are closed.');
        },
      }),
      afterCommit,
    ]);

    await expect(asWorker(() => h.bus.run(h.command()))).rejects.toMatchObject({ statusCode: 409 });

    expect(recording.calls).toHaveLength(1);
    expect(h.audits).toEqual([]);
    expect(h.outbox).toEqual([]);
    expect(h.events.emit).not.toHaveBeenCalled();
  });
});
