import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_CREATED_EVENT,
  ERROR_CODES,
  type CustomerAccountMemberCommandPort,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { AuditLogEntry, enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { makeRegistrationJoinRequestCommand } from '../../../../packages/modules/organizations/src/backend/commands/join-request-create.command.js';
import { makeProvisionPersonalOrganizationCommand } from '../../../../packages/modules/organizations/src/backend/commands/provision-personal-organization.command.js';
import { PersonalOrganizationService } from '../../../../packages/modules/organizations/src/backend/services/personal-organization-service.js';

/**
 * `specs/191-membership-join-requests/` T034, the **registration** origin of
 * `organization.join_request.create` (research R-10, FR-030, FR-042, FR-045;
 * deferred from WP-2 by architect verdict A3): one transaction writes the
 * personal Organization (a child, with the status the channel allows), the
 * account (the child `customer_account.create`, its own entry), the request
 * (`awaiting_email_confirmation`, `origin: 'registration'`) and the e-mail
 * token. A failure in any step leaves none of them; a target that changed
 * since the pre-check answers `409 REGISTRATION_CONFLICT_CHANGED`.
 */
describe('organization.join_request.create — the registration origin (191 T034)', () => {
  let h: BackendServerHandle;
  let accounts: CustomerAccountMemberCommandPort;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const announced: string[] = [];
  let stopHearing: () => void = () => {};
  const hear = (payload: unknown): void => {
    announced.push((payload as { customerAccountId: string }).customerAccountId);
  };
  const bus = () => (h.container.cradle as unknown as { commandBus: { run<T>(command: Command<T>): Promise<T> } }).commandBus;
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;
  const asSystem = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: registration join requests', fn);

  async function command(options: {
    organizationId: string;
    taxId: string;
    email?: string;
    personalStatus?: 'active' | 'pending_verification';
  }) {
    const email = options.email ?? `join-reg-${stamp}-${seq++}@example.test`;
    const account = await accounts.prepareCreate({
      email,
      password: 'a-very-strong-password-191',
      firstName: 'Reg',
      lastName: 'Istrant',
      customFieldValues: {},
      preferredLanguage: 'pl',
    });
    const built = makeRegistrationJoinRequestCommand(
      {
        settings: async () => ({ expiryDays: 14, dailyLimit: 20, timeZone: 'Europe/Warsaw' }),
        provisionCommand: (input) =>
          makeProvisionPersonalOrganizationCommand({ name: PersonalOrganizationService.personalName }, input, { child: true }),
        // `specs/189-command-middleware/` D-296.14 — no `buyerSelfService`: the
        // grant the composed module received is closed over in its
        // `registerModule` and unreachable from here, by design. Under the
        // composition's own field rules nothing this test writes is refused.
      },
      {
        taxId: options.taxId,
        expectedOrganizationId: options.organizationId,
        requestedName: 'S191-TYPED-NAME',
        note: 'S191-NOTE',
        salesChannelId: null,
        personalStatus: options.personalStatus ?? 'active',
        account,
        person: { email, firstName: 'Reg', lastName: 'Istrant' },
        language: 'pl',
      },
    );
    return { built, accountId: account.customerAccountId, email };
  }

  const rowsFor = async (accountId: string) => ({
    organizations: await sql<Array<{ id: string; status: string; is_personal: boolean }>>(
      `select "id", "status", "is_personal" from "organizations" where "personal_account_id" = ?`,
      [accountId],
    ),
    accounts: await sql<Array<{ organization_id: string }>>(`select "organization_id" from "customer_accounts" where "id" = ?`, [accountId]),
    requests: await sql<Array<Record<string, unknown>>>(`select * from "organization_join_requests" where "customer_account_id" = ?`, [accountId]),
    tokens: await sql(`select 1 from "email_verification_tokens" where "customer_account_id" = ?`, [accountId]),
  });

  beforeAll(async () => {
    h = await setupBackendServer();
    accounts = h.container.resolve<CustomerAccountMemberCommandPort>('customerAccountMemberCommandPort');
    stopHearing = h.eventBus.on(CUSTOMER_ACCOUNT_CREATED_EVENT, hear);
  });

  beforeEach(() => {
    announced.length = 0;
  });

  afterAll(async () => {
    stopHearing();
    await teardownBackendServer(h);
  });

  it('writes the personal Organization, the account, the request and the token on one transaction', async () => {
    const company = await seedAdHocOrganization(h.em().fork(), `Join reg ${stamp} ${seq++}`);
    const { built, accountId } = await command({ organizationId: company.id, taxId: company.taxId!, personalStatus: 'pending_verification' });

    const result = await asSystem(() => bus().run(built));

    expect(result.view).toMatchObject({
      organizationId: company.id,
      customerAccountId: accountId,
      state: 'awaiting_email_confirmation',
      origin: 'registration',
      routing: null,
    });
    expect(result.verificationToken).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(result.customerAccount.id).toBe(accountId);
    const rows = await rowsFor(accountId);
    expect(rows.organizations).toEqual([{ id: expect.any(String), status: 'pending_verification', is_personal: true }]);
    expect(rows.accounts).toEqual([{ organization_id: rows.organizations[0]!.id }]);
    expect(rows.requests).toHaveLength(1);
    expect(rows.requests[0]).toMatchObject({
      requested_name: 'S191-TYPED-NAME',
      note: 'S191-NOTE',
      requested_tax_id: company.taxId,
      language: 'pl',
    });
    expect(rows.tokens).toHaveLength(1);
    expect(announced).toEqual([accountId]);

    // One entry for the request, one for the child account; the personal
    // Organization is recorded by the caller's entry (its child is `skipAudit`).
    const em = h.em().fork();
    const requestEntries = await em.find(AuditLogEntry, { objectType: 'organization_join_request', objectId: result.view.id });
    expect(requestEntries.map((entry) => entry.action)).toEqual(['organization.join_request.create']);
    const serialised = JSON.stringify(requestEntries.map((entry) => [entry.stateBefore, entry.stateAfter]));
    for (const sentinel of ['S191-TYPED-NAME', 'S191-NOTE', company.taxId!, result.verificationToken]) {
      expect(serialised).not.toContain(sentinel);
    }
    const accountEntries = await em.find(AuditLogEntry, { objectType: 'customer_account', objectId: accountId, action: 'customer_account.create' });
    expect(accountEntries).toHaveLength(1);
  });

  it('a refusal in any step leaves none of them: a taken e-mail refused by the child', async () => {
    const company = await seedAdHocOrganization(h.em().fork(), `Join reg ${stamp} ${seq++}`);
    const first = await command({ organizationId: company.id, taxId: company.taxId! });
    await asSystem(() => bus().run(first.built));

    const second = await command({ organizationId: company.id, taxId: company.taxId!, email: first.email });
    await expect(asSystem(() => bus().run(second.built))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.EMAIL_ALREADY_REGISTERED,
    });

    expect(await rowsFor(second.accountId)).toEqual({ organizations: [], accounts: [], requests: [], tokens: [] });
  });

  it('announces no account when the registration fails after the account was written (#2654)', async () => {
    const company = await seedAdHocOrganization(h.em().fork(), `Join reg ${stamp} ${seq++}`);
    const { built, accountId } = await command({ organizationId: company.id, taxId: company.taxId! });
    let written = 0;
    const failsLate: typeof built = {
      ...built,
      run: async (ctx) => {
        await built.run(ctx);
        written = (await ctx.em.getConnection().execute('select 1 from customer_accounts where id = ?', [accountId], 'all', ctx.em.getTransactionContext())).length;
        throw new Error('fails after the account');
      },
    };

    await expect(asSystem(() => bus().run(failsLate))).rejects.toThrow('fails after the account');
    expect(written, 'the account was written before the failure').toBe(1);
    expect(await rowsFor(accountId)).toEqual({ organizations: [], accounts: [], requests: [], tokens: [] });
    expect(announced).toEqual([]);
  });

  it.each([
    ['deleted', (id: string) => sql(`update "organizations" set "deleted_at" = now() where "id" = ?`, [id])],
    ['re-assigned its tax ID', (id: string) => sql(`update "organizations" set "tax_id" = ? where "id" = ?`, [`PL0${Date.now()}`.slice(0, 12), id])],
  ])('answers 409 REGISTRATION_CONFLICT_CHANGED when the target was %s since the pre-check, writing nothing', async (_label, change) => {
    const company = await seedAdHocOrganization(h.em().fork(), `Join reg ${stamp} ${seq++}`);
    const { built, accountId } = await command({ organizationId: company.id, taxId: company.taxId! });
    await change(company.id);

    await expect(asSystem(() => bus().run(built))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.REGISTRATION_CONFLICT_CHANGED,
    });
    expect(await rowsFor(accountId)).toEqual({ organizations: [], accounts: [], requests: [], tokens: [] });
  });

  it('answers 409 REGISTRATION_CONFLICT_CHANGED when the tax ID now names another company', async () => {
    const company = await seedAdHocOrganization(h.em().fork(), `Join reg ${stamp} ${seq++}`);
    const other = await seedAdHocOrganization(h.em().fork(), `Join reg ${stamp} ${seq++}`);
    const { built, accountId } = await command({ organizationId: other.id, taxId: company.taxId! });

    await expect(asSystem(() => bus().run(built))).rejects.toMatchObject({ code: ERROR_CODES.REGISTRATION_CONFLICT_CHANGED });
    expect(await rowsFor(accountId)).toEqual({ organizations: [], accounts: [], requests: [], tokens: [] });
  });
});
