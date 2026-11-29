import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/193-admin-form-extensions/` D-300.56 as re-ruled (research R-29.4,
 * T126) — the generic definition route refuses a **new customer** definition
 * keyed `extensions` with `422 CUSTOM_FIELD_KEY_RESERVED`, storing nothing: the
 * customer page sends its slot values under that key beside the flat
 * custom-field bag. Another entity is not this rule's.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

function definition(entityType: string, key: string): Record<string, unknown> {
  return {
    entityType,
    key,
    label: { en: 'Extensions' },
    labelDefault: 'Extensions',
    valueType: 'text',
    required: false,
    audience: 'internal',
    sortOrder: 0,
    config: {},
    carryTo: [],
    options: [],
  };
}

describe('Custom Fields — the reserved customer key extensions [contract]', () => {
  let h: BackendServerHandle;

  const create = (entityType: string, key: string) =>
    h.app.inject({ method: 'POST', url: '/api/v1/admin/custom-fields/definitions', ...ADMIN, payload: definition(entityType, key) });
  const keysOf = async (entityType: string): Promise<string[]> => {
    const list = await h.app.inject({ method: 'GET', url: `/api/v1/admin/custom-fields/definitions?entityType=${entityType}`, ...ADMIN });
    return (list.json() as { data: Array<{ key: string }> }).data.map((row) => row.key);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('refuses a customer definition keyed extensions with 422 CUSTOM_FIELD_KEY_RESERVED, storing nothing', async () => {
    const res = await create('customer', 'extensions');
    expect(res.statusCode, res.body).toBe(422);
    const body = res.json() as { error: { code: string; details?: Record<string, unknown> } };
    expect(body.error.code).toBe('CUSTOM_FIELD_KEY_RESERVED');
    expect(body.error.details).toMatchObject({ key: 'extensions', entityType: 'customer' });
    expect(await keysOf('customer')).not.toContain('extensions');
  });

  it('does not refuse the key on another entity', async () => {
    const res = await create('order', 'extensions');
    expect(res.statusCode, res.body).toBe(201);
    expect(await keysOf('order')).toContain('extensions');
  });
});
