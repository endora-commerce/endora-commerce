import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldMerge } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { registerCustomersAdminRoutes, type CustomersAdminDeps } from './routes.admin.js';

/**
 * `specs/193-admin-form-extensions/` WP-E3, T049 (FR-013, FR-015, D-300.1) —
 * the customer page's read wire and its slot values on the custom-field write,
 * at the route.
 *
 * - `GET …/customers/:id?extensions=…` hands the record it authorised to the
 *   platform's extension reader on `customer_accounts`' table, once, and
 *   answers what it attached as `extensions`; without the parameter it asks
 *   nothing and the detail is what it was.
 * - `PATCH …/customers/:id/custom-fields` takes `extensions` off the bag and
 *   hands it to `customerAccountCommandPort.setCustomFieldValues` as the
 *   Command's `extensions`. With no stored customer field keyed `extensions`
 *   (D-300.56) it is the envelope whatever its value, and a value the envelope
 *   schema refuses answers 422 before anything is written; with one, the key
 *   means that field.
 *
 * The database-backed proof — the Command refusing an unclaimed key — is
 * `backend/test/contract/customers/admin-customer-extensions.contract.test.ts`.
 */

const ID = '00000000-0000-4000-8000-0000000000c1';
const DETAIL = { id: ID, email: 'buyer@example.test', customFieldValues: {} };
const EM = { marker: 'em' };

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A stored customer definition keyed `key`, as `custom_fields`' read port answers it. */
const stored = (key: string) => ({ definition: { key, entityType: 'customer', valueType: 'text' }, options: [] });

async function serve(overrides: Partial<CustomersAdminDeps> = {}, definitions: readonly string[] = ['loyalty_tier']) {
  const listForEntity = vi.fn(async () => definitions.map(stored));
  const attach = vi.fn(async () => new Map([[ID, { acme_erp: { erpCode: 'E-0' } }]]));
  const setCustomFieldValues = vi.fn(async (_id: string, merge: CustomFieldMerge) => {
    await merge({ stored: 'kept' });
    return {} as never;
  });
  const validateAndMerge = vi.fn(async (_type: string, current: Record<string, unknown>, patch: Record<string, unknown>) => ({ ...current, ...patch }));
  app = Fastify();
  // The composition root's Zod compiler is not this test's subject: bodies reach the handler as sent.
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  // …nor its error handler: the envelope's code and details, as the platform's carries them.
  app.setErrorHandler((error: { statusCode?: number; code?: string; details?: unknown }, _request, reply) =>
    reply.code(error.statusCode ?? 500).send({ error: { code: error.code, details: error.details } }),
  );
  await registerCustomersAdminRoutes(app, {
    accounts: { findById: async () => ({ id: ID }) } as never,
    accountWrites: { setCustomFieldValues } as never,
    organizationRoles: {} as never,
    requireAdmin: () => async () => undefined,
    resolveModerationActor: async () => ({ adminUserId: 'admin-1', isPlatformAdmin: true }),
    moderationService: {} as never,
    queryService: { getDetail: async () => ({ ...DETAIL }) } as never,
    orgAssignmentService: {} as never,
    organizationAddresses: {} as never,
    addressBookRetirement: {} as never,
    cartQueryService: {} as never,
    orderList: {} as never,
    rfqService: {} as never,
    communicationConsents: {} as never,
    vatValidator: {} as never,
    impersonationService: {} as never,
    deletionService: {} as never,
    presenceService: {} as never,
    passwordResetService: {} as never,
    mailer: {} as never,
    storefrontAddressFor: async () => 'https://shop.example.test',
    customFieldValues: { validateAndMerge } as never,
    emFactory: () => EM as never,
    schemaExtensionReads: { attach } as never,
    customFieldDefinitions: { listForEntity } as never,
    ...overrides,
  });
  return { attach, setCustomFieldValues, validateAndMerge, listForEntity };
}

describe('the customer detail read wire (FR-015, D-300.1)', () => {
  it('attaches the requested modules’ values from customer_accounts’ table, once, as extensions', async () => {
    const { attach } = await serve();
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/customers/${ID}?extensions=acme_erp,acme_crm` });
    expect(res.statusCode, res.body).toBe(200);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledWith(EM, 'customer_accounts', [expect.objectContaining({ id: ID })], ['acme_erp', 'acme_crm']);
    expect(res.json().data.extensions).toEqual({ acme_erp: { erpCode: 'E-0' } });
  });

  it('answers an empty extensions object when no requested module serves the customer', async () => {
    await serve({ schemaExtensionReads: { attach: async () => new Map() } as never });
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/customers/${ID}?extensions=acme_erp` });
    expect(res.json().data.extensions).toEqual({});
  });

  it('asks nothing and answers the detail it always did without the parameter', async () => {
    const { attach } = await serve();
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/customers/${ID}` });
    expect(res.statusCode).toBe(200);
    expect(attach).not.toHaveBeenCalled();
    expect(res.json().data).toEqual(DETAIL);
  });
});

describe('the custom-field write carries the slot values (FR-013, FR-016)', () => {
  it('takes extensions off the bag and hands it to the Command', async () => {
    const { setCustomFieldValues, validateAndMerge } = await serve();
    const extensions = { acme_erp: { erpCode: 'E-1' } };
    const res = await app!.inject({
      method: 'PATCH',
      url: `/api/v1/admin/customers/${ID}/custom-fields`,
      payload: { loyalty_tier: 'silver', extensions },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(setCustomFieldValues).toHaveBeenCalledWith(ID, expect.any(Function), { extensions });
    expect(validateAndMerge).toHaveBeenCalledWith('customer', { stored: 'kept' }, { loyalty_tier: 'silver' });
  });

  it('sends no extensions when the body has none, as before', async () => {
    const { setCustomFieldValues, validateAndMerge } = await serve();
    await app!.inject({ method: 'PATCH', url: `/api/v1/admin/customers/${ID}/custom-fields`, payload: { loyalty_tier: 'silver' } });
    expect(setCustomFieldValues).toHaveBeenCalledWith(ID, expect.any(Function), {});
    expect(validateAndMerge).toHaveBeenCalledWith('customer', { stored: 'kept' }, { loyalty_tier: 'silver' });
  });

  it('reads extensions as the slot envelope whatever its value when no customer field is keyed so: a non-object answers 422 (D-300.56)', async () => {
    const { setCustomFieldValues, validateAndMerge, listForEntity } = await serve();
    for (const extensions of ['gold', ['acme_erp'], null, 7]) {
      const res = await app!.inject({ method: 'PATCH', url: `/api/v1/admin/customers/${ID}/custom-fields`, payload: { extensions } });
      expect(res.statusCode, JSON.stringify(extensions)).toBe(422);
      expect(res.json().error).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(res.json().error.details[0].path).toMatch(/^extensions/u);
    }
    expect(listForEntity).toHaveBeenCalledWith('customer');
    expect(setCustomFieldValues).not.toHaveBeenCalled();
    expect(validateAndMerge).not.toHaveBeenCalled();
  });

  it('answers 422 for a malformed envelope, as for a non-object', async () => {
    const { setCustomFieldValues } = await serve();
    const res = await app!.inject({ method: 'PATCH', url: `/api/v1/admin/customers/${ID}/custom-fields`, payload: { extensions: { 'Not-A-Module': {} } } });
    expect(res.statusCode).toBe(422);
    expect(setCustomFieldValues).not.toHaveBeenCalled();
  });

  it('asks for the customer definitions only when the body names extensions', async () => {
    const { listForEntity } = await serve();
    await app!.inject({ method: 'PATCH', url: `/api/v1/admin/customers/${ID}/custom-fields`, payload: { loyalty_tier: 'gold' } });
    expect(listForEntity).not.toHaveBeenCalled();
  });
});

describe('a stored customer field keyed extensions (D-300.56)', () => {
  it('keeps meaning that field: its value goes to the bag, and no slot values are sent', async () => {
    const { setCustomFieldValues, validateAndMerge } = await serve({}, ['loyalty_tier', 'extensions']);
    const res = await app!.inject({ method: 'PATCH', url: `/api/v1/admin/customers/${ID}/custom-fields`, payload: { extensions: 'gold' } });
    expect(res.statusCode, res.body).toBe(200);
    expect(setCustomFieldValues).toHaveBeenCalledWith(ID, expect.any(Function), {});
    expect(validateAndMerge).toHaveBeenCalledWith('customer', { stored: 'kept' }, { extensions: 'gold' });
  });

  it('refuses a slot envelope with 422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN, writing nothing', async () => {
    const { setCustomFieldValues } = await serve({}, ['extensions']);
    const res = await app!.inject({
      method: 'PATCH',
      url: `/api/v1/admin/customers/${ID}/custom-fields`,
      payload: { extensions: { acme_erp: { erpCode: 'E-1' } } },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: 'CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN', details: { key: 'extensions' } });
    expect(setCustomFieldValues).not.toHaveBeenCalled();
  });

  // #2046 review, item 9 — `custom_fields` switched off: its definitions read answers 503 and the
  // write is not attempted (XVII), rather than reading the key one way or the other.
  it('answers 503 and writes nothing when custom_fields is switched off', async () => {
    const { setCustomFieldValues } = await serve({
      customFieldDefinitions: {
        listForEntity: async () => {
          throw new ModuleDisabledError('custom_fields');
        },
      } as never,
    });
    const res = await app!.inject({
      method: 'PATCH',
      url: `/api/v1/admin/customers/${ID}/custom-fields`,
      payload: { extensions: { acme_erp: { erpCode: 'E-1' } } },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toMatchObject({ code: 'MODULE_DISABLED' });
    expect(setCustomFieldValues).not.toHaveBeenCalled();
  });
});
