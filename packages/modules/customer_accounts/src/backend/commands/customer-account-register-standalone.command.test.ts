/**
 * `customer_account.register_standalone` (`specs/186-aggregate-ports/` T050,
 * issue #1822) — an individual's self-registration: the personal Organization
 * and the account, in the Command's one transaction (D-178).
 *
 * Issue #2023 — the account row is written by the child `customer_account.create`
 * the caller prepared, after the personal Organization was provisioned for the
 * prepared id, so a module's hook on the creation runs on a storefront
 * registration too. The root keeps the e-mail pre-check, so a taken address is
 * refused before anything is provisioned, and its own entry.
 */
import { describe, expect, it } from 'vitest';
import type { Command } from '@endora-commerce/platform/commands';
import { sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { toCustomerAccountRecord } from '../services/customer-account-ports.js';
import { prepareCustomerAccountCreate } from './customer-account-create.command.js';
import { makeRegisterStandaloneCommand } from './customer-account-register-standalone.command.js';

const GRANT = sealedBuyerSelfServiceGrants([
  { moduleId: 'customer_accounts', action: 'customer_account.register_standalone' },
]).grantOf('customer_account.register_standalone');

const ORG = '00000000-0000-4000-8000-000000202301';
const ADMINISTRATOR = '00000000-0000-4000-8000-000000202302';

type Row = Record<string, unknown>;

function fixture(existing: Row[] = []) {
  const steps: string[] = [];
  const rows: Row[] = [...existing];
  const children: Command<unknown>[] = [];
  const provisioned: unknown[] = [];
  const em = {
    create: (_entity: unknown, data: Row) => Object.assign(new CustomerAccount(), data),
    findOne: async (_entity: unknown, where: Row) =>
      rows.find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
    persist: (row: Row) => ({
      flush: async () => {
        rows.push(row);
      },
    }),
  };
  const run = async <T>(command: Command<T>): Promise<T> => {
    steps.push(`child:${command.action}`);
    children.push(command as Command<unknown>);
    return (await command.run({ em } as never)).result;
  };
  const membership = {
    assertMembershipAllowedWithin: async (_em: unknown, organizationId: string, customerAccountId: string) => {
      steps.push(`membership:${organizationId}:${customerAccountId}`);
    },
  };
  const personalOrganizations = {
    provisionFor: async (context: { em: unknown; run: unknown }, input: { customerAccountId: string }) => {
      steps.push(`provision:${input.customerAccountId}`);
      provisioned.push({ em: context.em, run: context.run, input });
      return { id: ORG, administratorRoleId: ADMINISTRATOR };
    },
  };
  const prepare = () =>
    prepareCustomerAccountCreate(
      { email: 'Ada@Example.TEST', password: 'pw', firstName: 'Ada', lastName: 'L', preferredLanguage: 'pl-PL' },
      { toRecord: (row) => toCustomerAccountRecord(row, false), personalMembership: () => membership, hash: async () => 'hashed:pw' },
    );
  return { steps, rows, children, provisioned, em, run, personalOrganizations, prepare };
}

describe('customer_account.register_standalone runs customer_account.create as its child (#2023)', () => {
  it('provisions for the prepared id, then runs the child with the Organization and its Administrator role', async () => {
    const f = fixture();
    const account = await f.prepare();
    const command = makeRegisterStandaloneCommand(
      { personalOrganizations: f.personalOrganizations },
      { email: 'Ada@Example.TEST', firstName: 'Ada', lastName: 'L', preferredLanguage: 'pl-PL', account },
    );
    expect(command).toMatchObject({
      action: 'customer_account.register_standalone',
      objectType: 'customer_account',
      objectId: account.customerAccountId,
    });
    // Not a field-set writer since D-300.96: the child is.
    expect(command.hookData).toBeUndefined();

    const outcome = await command.run({ em: f.em, run: f.run } as never);

    expect(f.steps).toEqual([
      `provision:${account.customerAccountId}`,
      'child:customer_account.create',
      `membership:${ORG}:${account.customerAccountId}`,
    ]);
    expect(f.provisioned).toEqual([
      {
        em: f.em,
        run: f.run,
        input: { customerAccountId: account.customerAccountId, email: 'ada@example.test', firstName: 'Ada', lastName: 'L', salesChannelId: null },
      },
    ]);
    expect(f.children[0]).toMatchObject({ action: 'customer_account.create', objectId: account.customerAccountId });
    expect(f.children[0]).not.toHaveProperty('buyerSelfService');
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]).toMatchObject({
      id: account.customerAccountId,
      email: 'ada@example.test',
      passwordHash: 'hashed:pw',
      organizationId: ORG,
      organizationRoleId: ADMINISTRATOR,
      preferredLanguage: 'pl-PL',
    });
    expect(f.rows[0]!['passwordSetAt']).toBeInstanceOf(Date);
    expect(outcome.result).toMatchObject({ id: account.customerAccountId, email: 'ada@example.test', organizationId: ORG });
    expect(outcome.before).toBeNull();
    expect(outcome.after).toMatchObject({
      changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
      organizationRoleId: ADMINISTRATOR,
      emailVerified: false,
    });
    expect(outcome.after).not.toHaveProperty('buyerSelfServiceCaller');
  });

  it('refuses a taken address from its own pre-check, before anything is provisioned or run', async () => {
    const f = fixture([{ id: 'other', email: 'ada@example.test' }]);
    const account = await f.prepare();
    const command = makeRegisterStandaloneCommand(
      { personalOrganizations: f.personalOrganizations },
      { email: 'ADA@example.test', firstName: 'Ada', lastName: 'L', account },
    );

    await expect(command.run({ em: f.em, run: f.run } as never)).rejects.toMatchObject({
      statusCode: 409,
      code: 'EMAIL_ALREADY_REGISTERED',
    });
    expect(f.steps).toEqual([]);
    expect(f.rows).toHaveLength(1);
  });

  it('carries the buyer-self-service claim on the root only, and names the caller only when given', async () => {
    const f = fixture();
    const account = await f.prepare();
    const claimed = makeRegisterStandaloneCommand(
      { personalOrganizations: f.personalOrganizations },
      { email: 'ada@example.test', firstName: 'Ada', lastName: 'L', account },
      { buyerSelfService: GRANT, buyerSelfServiceCaller: 'customers' },
    );
    expect(claimed.buyerSelfService).toBe(GRANT);
    const outcome = await claimed.run({ em: f.em, run: f.run } as never);
    expect(outcome.after).toMatchObject({ buyerSelfServiceCaller: 'customers' });
    expect(f.children[0]).not.toHaveProperty('buyerSelfService');

    const g = fixture();
    const bare = makeRegisterStandaloneCommand(
      { personalOrganizations: g.personalOrganizations },
      { email: 'ada@example.test', firstName: 'Ada', lastName: 'L', account: await g.prepare() },
    );
    expect(bare).not.toHaveProperty('buyerSelfService');
    expect((await bare.run({ em: g.em, run: g.run } as never)).after).not.toHaveProperty('buyerSelfServiceCaller');
  });
});
