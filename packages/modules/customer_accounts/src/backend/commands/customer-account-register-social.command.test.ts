/**
 * `customer_account.register_social` (`specs/193-admin-form-extensions/`
 * D-300.10, D-300.31): the federated sign-in's account and personal
 * organisation as one Command — a buyer's own write, so it says so and its
 * children inherit it — recording the entry the seam used to write by hand.
 *
 * Issue #2023 — the account row is written by the child `customer_account.create`,
 * prepared by the caller, so a module's hook on the creation runs on a first
 * federated sign-in too.
 */
import { describe, expect, it } from 'vitest';
import type { Command } from '@endora-commerce/platform/commands';
import { sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { toCustomerAccountRecord } from '../services/customer-account-ports.js';
import { prepareCustomerAccountCreate } from './customer-account-create.command.js';
import { makeRegisterSocialCommand } from './customer-account-register-social.command.js';

// The grant `registerModule` would receive for the federated sign-in.
const GRANT = sealedBuyerSelfServiceGrants([{ moduleId: 'customer_accounts', action: 'customer_account.register_social' }]).grantOf(
  'customer_account.register_social',
);

const ORG = '00000000-0000-4000-8000-000000193c02';
const ROLE = '00000000-0000-4000-8000-000000193c03';
const CHANNEL = '00000000-0000-4000-8000-000000193c04';

describe('customer_account.register_social', () => {
  it('is a buyer self-service action the manifest lists', () => {
    expect(manifest.buyerSelfServiceActions).toContain('customer_account.register_social');
  });

  it('provisions the personal organisation, then runs the prepared customer_account.create as its child on the same em', async () => {
    const steps: string[] = [];
    const provisioned: { em: unknown; run: unknown; input: unknown }[] = [];
    const persisted: Record<string, unknown>[] = [];
    const children: Command<unknown>[] = [];
    const em = {
      create: (_entity: unknown, data: Record<string, unknown>) => Object.assign(new CustomerAccount(), data),
      findOne: async () => null,
      persist: (row: Record<string, unknown>) => {
        persisted.push(row);
        return { flush: async () => undefined };
      },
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
    const account = await prepareCustomerAccountCreate(
      { email: 'ada@example.test', password: 'random', firstName: '', lastName: '', emailVerified: true, preferredLanguage: 'pl' },
      { toRecord: (row) => toCustomerAccountRecord(row, false), personalMembership: () => membership, hash: async () => 'h' },
      { passwordChosen: false },
    );
    const command = makeRegisterSocialCommand(
      {
        personalOrganizations: {
          provisionFor: async (context, input) => {
            steps.push('provision');
            provisioned.push({ em: context.em, run: context.run, input });
            return { id: ORG, administratorRoleId: ROLE };
          },
        },
        buyerSelfService: GRANT,
      },
      { account, email: 'ada@example.test', salesChannelId: CHANNEL },
    );
    expect(command).toMatchObject({
      action: 'customer_account.register_social',
      objectType: 'customer_account',
      objectId: account.customerAccountId,
    });
    // `specs/189-command-middleware/` D-296.14 — the claim is the module's grant, by identity.
    expect(command.buyerSelfService).toBe(GRANT);

    const outcome = await command.run({ em, run } as never);

    // The organisation records the prepared id as its account link before the row exists.
    expect(provisioned).toEqual([
      { em, run, input: { customerAccountId: account.customerAccountId, email: 'ada@example.test', salesChannelId: CHANNEL } },
    ]);
    expect(steps).toEqual([
      'provision',
      'child:customer_account.create',
      `membership:${ORG}:${account.customerAccountId}`,
    ]);
    // The child carries no grant of its own: it inherits its parent's.
    expect(children[0]).not.toHaveProperty('buyerSelfService');
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      id: account.customerAccountId,
      email: 'ada@example.test',
      organizationId: ORG,
      organizationRoleId: ROLE,
      // Issue #222 — no password was chosen, so none is on record.
      passwordSetAt: null,
      firstName: '',
      lastName: '',
      preferredLanguage: 'pl',
    });
    expect(persisted[0]!['emailVerifiedAt']).toBeInstanceOf(Date);
    expect(outcome.result).toEqual({ id: account.customerAccountId, organizationId: ORG });
    expect(outcome.before).toBeNull();
    expect(outcome.after).toMatchObject({ emailVerified: true, organizationRoleId: ROLE });
    expect(JSON.stringify(outcome.after)).not.toContain('ada@example.test');
  });

  it('declares no hook data: it is not a field-set writer, its child is (D-300.96)', () => {
    const command = makeRegisterSocialCommand(
      { personalOrganizations: { provisionFor: async () => ({ id: ORG, administratorRoleId: ROLE }) }, buyerSelfService: GRANT },
      { account: { customerAccountId: ORG, command: () => ({}) as never }, email: 'ada@example.test', salesChannelId: CHANNEL },
    );
    expect(command.hookData).toBeUndefined();
  });
});
