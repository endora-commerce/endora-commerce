import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { makeCreateOrganizationCommand } from './create-organization.command.js';
import { makeRegisterOrganizationCommand } from './register-organization.command.js';
import { makeConvertToCompanyCommand } from './convert-to-company.command.js';

/**
 * Issue #3292 — a new Polish tax id with a wrong check digit is refused by the commands that write a
 * tax id, before anything is written: `422 ORGANIZATION_TAX_ID_INVALID`, naming the field. Not a 409
 * or a schema refusal — the wrappers around these commands map database refusals to 409, and this
 * one passes through them unchanged. change-tax-id's own cases are in its test file.
 *
 * Synthetic ids: `1234567890` fails the check digit (the issue's example), `5260000005` passes.
 */

const ORG_ID = '00000000-0000-4000-8000-00000000b001';

/** An entity manager that fails the test if the command touches it before refusing. */
function untouched(): CommandContext {
  const refuse = (): never => {
    throw new Error('the command reached the database before checking the tax id');
  };
  const em = new Proxy({}, { get: () => refuse });
  return { em, actor: { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, kind: 'admin' } } as unknown as CommandContext;
}

async function refusal(run: Promise<unknown>): Promise<HttpError> {
  const err = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpError);
  return err as HttpError;
}

function expectInvalid(err: HttpError, field: string): void {
  expect(err.statusCode).toBe(422);
  expect(err.code).toBe(ERROR_CODES.ORGANIZATION_TAX_ID_INVALID);
  expect(err.details).toEqual({ field, problem: 'tax_id_checksum' });
  expect(err.message).toBe('Check the tax ID: the last digit does not match.');
}

const address = (country: string) => ({ street: 'Prosta 1', city: 'Warszawa', postalCode: '00-001', country });

function createInput(taxId: string, country = 'PL') {
  return { name: 'Firma', taxId, registeredAddress: address(country), salesChannelIds: [] } as never;
}

describe('organization.create — a Polish tax id’s check digit (#3292)', () => {
  it('refuses a wrong check digit with 422 ORGANIZATION_TAX_ID_INVALID on taxId, before any write', async () => {
    const command = makeCreateOrganizationCommand({} as never, createInput('123-456-78-90'));
    expectInvalid(await refusal(command.run(untouched())), 'taxId');
  });

  it('checks a PL prefix whatever the country, and leaves another country’s id alone', async () => {
    const prefixed = makeCreateOrganizationCommand({} as never, createInput('PL1234567890', 'DE'));
    expectInvalid(await refusal(prefixed.run(untouched())), 'taxId');
    // Another country's prefix with a Polish address is a foreign company: not checked, so the
    // command goes on to the database (the untouched manager says so).
    const foreign = makeCreateOrganizationCommand({} as never, createInput('DE123456789', 'PL'));
    await expect(foreign.run(untouched())).rejects.toThrow('reached the database');
  });
});

describe('organization.create under a parent — its stored id is never questioned (review of #3335)', () => {
  const PARENT_ID = '00000000-0000-4000-8000-00000000b0a1';
  /** A manager whose parent holds `stored`; anything past the parent read throws a marker. */
  function withParent(stored: string): CommandContext {
    const parent = { id: PARENT_ID, taxId: stored, deletedAt: null, path: `/${PARENT_ID}/` };
    const past = (): never => {
      throw new Error('past the tax id check');
    };
    const em = new Proxy({ findOne: async () => parent }, { get: (target, key) => (key === 'findOne' ? target.findOne : past) });
    return { em, actor: { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, kind: 'admin' } } as unknown as CommandContext;
  }
  const branch = (taxId: string) => ({ ...(createInput(taxId) as object), parentId: PARENT_ID }) as never;

  it('lets a branch share its parent’s stored id, wrong digit and all, however it is written', async () => {
    const command = makeCreateOrganizationCommand({ tree: {} } as never, branch('123-456-78-90'));
    await expect(command.run(withParent('PL1234567890'))).rejects.toThrow('past the tax id check');
  });

  it('still checks a branch whose id is not its parent’s', async () => {
    const command = makeCreateOrganizationCommand({ tree: {} } as never, branch('PL1234567891'));
    expectInvalid(await refusal(command.run(withParent('PL1234567890'))), 'taxId');
  });
});

describe('organization.register — a Polish tax id’s check digit (#3292)', () => {
  it('refuses a wrong check digit on organization.taxId, before any write', async () => {
    const command = makeRegisterOrganizationCommand({} as never, {
      request: { organization: { name: 'Firma', taxId: '1234567890', registeredAddress: address('PL') } },
      taxId: '1234567890',
    } as never);
    expectInvalid(await refusal(command.run(untouched())), 'organization.taxId');
  });
});

describe('organization.convert_to_company — a Polish tax id’s check digit (#3292)', () => {
  it('refuses a wrong check digit on taxId, before the organization is changed', async () => {
    let flushed = 0;
    const org = { id: ORG_ID, isPersonal: true, deletedAt: null, taxId: null, path: `/${ORG_ID}/` };
    const em = {
      execute: async (sql: string) => (sql.includes('for update') ? [{ id: ORG_ID }] : []),
      findOne: async () => org,
      flush: async () => {
        flushed += 1;
      },
    };
    const ctx = { em, actor: { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, kind: 'admin' } } as unknown as CommandContext;
    const command = makeConvertToCompanyCommand({} as never, {
      organizationId: ORG_ID,
      input: { legalName: 'Firma', taxId: 'PL 123 456 78 90', registeredAddress: address('PL') } as never,
    });
    expectInvalid(await refusal(command.run(ctx)), 'taxId');
    expect(flushed).toBe(0);
    expect(org.isPersonal).toBe(true);
  });
});
