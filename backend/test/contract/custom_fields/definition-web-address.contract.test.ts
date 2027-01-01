import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { customFieldDefinitionSchema } from '@endora-commerce/contracts';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Category } from '../../helpers/package-entities.js';

/**
 * `specs/223-project-value-and-parties/` FR-044, contracts/admin-api.md §1 —
 * the web-address mark over the admin definition API: set on create, set and
 * removed later, refused on a field that is not text, dropped when the type
 * moves away from text, and never touching a value a record holds [real DB].
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const URL = '/api/v1/admin/custom-fields/definitions';
const RUN = randomUUID().slice(0, 8);

function body(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    entityType: 'category',
    label: {},
    labelDefault: 'Field',
    valueType: 'text',
    required: false,
    sortOrder: 0,
    config: {},
    options: [],
    ...overrides,
  };
}

describe('Custom Fields — the web-address mark on definitions [contract]', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = (overrides: Record<string, unknown>) =>
    h.app.inject({ method: 'POST', url: URL, ...ADMIN, payload: body(overrides) });
  const patch = (id: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, ...ADMIN, payload });
  const read = async (id: string) =>
    customFieldDefinitionSchema.parse((await h.app.inject({ method: 'GET', url: `${URL}/${id}`, ...ADMIN })).json().data);

  function expectRefusedAtWebAddress(res: Awaited<ReturnType<typeof create>>): void {
    expect(res.statusCode, res.body).toBe(400);
    const error = res.json().error as { code: string; details: Array<{ path: string }> };
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details.map((d) => d.path)).toEqual(['webAddress']);
  }

  it('creates a text field marked as a web address, and one created without the mark is not', async () => {
    const marked = await create({ key: `wa_${RUN}_created`, webAddress: true });
    expect(marked.statusCode, marked.body).toBe(201);
    expect(customFieldDefinitionSchema.parse(marked.json().data).webAddress).toBe(true);

    const plain = await create({ key: `wa_${RUN}_plain` });
    expect(plain.statusCode, plain.body).toBe(201);
    expect(customFieldDefinitionSchema.parse(plain.json().data).webAddress).toBe(false);
  });

  it('marks a field in use later and unmarks it, leaving every stored value as it was', async () => {
    const key = `wa_${RUN}_later`;
    const created = await create({ key });
    const id = (created.json().data as { id: string }).id;
    const categoryId = randomUUID();
    const stored = { [key]: 'not an address' };
    const em = h.em();
    em.create(Category, {
      id: categoryId,
      name: { en: 'Web address category' },
      slug: `wa-${RUN}`,
      sortOrder: 0,
      customFieldValues: stored,
    });
    await em.flush();

    const markedRes = await patch(id, { webAddress: true });
    expect(markedRes.statusCode, markedRes.body).toBe(200);
    expect((await read(id)).webAddress).toBe(true);
    // A patch that does not name the mark keeps it.
    expect((await patch(id, { labelDefault: 'Renamed' })).statusCode).toBe(200);
    expect((await read(id)).webAddress).toBe(true);
    expect((await h.em().findOneOrFail(Category, { id: categoryId })).customFieldValues).toEqual(stored);

    expect((await patch(id, { webAddress: false })).statusCode).toBe(200);
    expect((await read(id)).webAddress).toBe(false);
    expect((await h.em().findOneOrFail(Category, { id: categoryId })).customFieldValues).toEqual(stored);
  });

  it('refuses the mark on a field that is not text, on create and on update, and writes nothing', async () => {
    const key = `wa_${RUN}_number`;
    expectRefusedAtWebAddress(await create({ key, valueType: 'number', webAddress: true }));
    const list = await h.app.inject({ method: 'GET', url: `${URL}?entityType=category`, ...ADMIN });
    expect((list.json().data as Array<{ key: string }>).some((d) => d.key === key)).toBe(false);

    const created = await create({ key, valueType: 'number' });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json().data as { id: string }).id;
    expectRefusedAtWebAddress(await patch(id, { webAddress: true, labelDefault: 'Not written' }));
    const after = await read(id);
    expect(after.webAddress).toBe(false);
    expect(after.labelDefault).toBe('Field');
  });

  it('refuses a patch that moves the type away from text while marking it', async () => {
    const created = await create({ key: `wa_${RUN}_retype_marked` });
    const id = (created.json().data as { id: string }).id;
    expectRefusedAtWebAddress(await patch(id, { valueType: 'number', webAddress: true }));
    expect((await read(id)).valueType).toBe('text');
  });

  it('drops the mark when the type moves away from text', async () => {
    const created = await create({ key: `wa_${RUN}_retype`, webAddress: true });
    const id = (created.json().data as { id: string }).id;
    const res = await patch(id, { valueType: 'number' });
    expect(res.statusCode, res.body).toBe(200);
    const after = await read(id);
    expect(after.valueType).toBe('number');
    expect(after.webAddress).toBe(false);
  });
});
