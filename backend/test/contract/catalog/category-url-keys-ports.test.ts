import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  categoryUrlKeysUpdatedEventSchema,
  type CatalogCategoryCommandPort,
  type CatalogCategoryReadPort,
} from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Feature 214 (T020, T017's events; `contracts/ports-and-events.md` §1, §2, §5) —
 * `catalogCategoryCommandPort.setUrlKeys` (`category.url_keys.set`, integration mode: a taken key is
 * skipped and reported, one audit entry, the events) and `catalogCategoryReadPort.effectiveUrlKeys`
 * (every live category, every channel language, unknown channel ⇒ empty, no reachability filter),
 * and the events the admin writes announce: `category.url_keys.updated.v1` for a key change,
 * `category.updated.v1` only beside a Global key change or another field.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/catalog/categories';

describe('214 T020 — the category URL-key port methods and events', () => {
  let h: BackendServerHandle;
  let commands: CatalogCategoryCommandPort;
  let reads: CatalogCategoryReadPort;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const k = (base: string): string => `t214p-${stamp}-${base}`;
  const categories: string[] = [];
  const channels: string[] = [];
  const events: Array<{ name: string; categoryId: string }> = [];
  const offs: Array<() => void> = [];
  let web: string;

  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> => withSystemScopeActingFor(TEST_ADMIN_ID, 'test: 214 category url keys', fn);
  const eventsFor = (id: string) => events.filter((event) => event.categoryId === id).map((event) => event.name);

  async function create(slug: string, extra: Record<string, unknown> = {}, isActive = true): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url: URL, cookies: ADMIN, payload: { name: { 'en-US': slug }, slug, isActive, ...extra } });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json().data as { id: string }).id;
    categories.push(id);
    return id;
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    commands = h.container.resolve<CatalogCategoryCommandPort>('catalogCategoryCommandPort');
    reads = h.container.resolve<CatalogCategoryReadPort>('catalogCategoryReadPort');
    for (const name of ['category.updated.v1', 'category.url_keys.updated.v1', 'category.created.v1']) {
      offs.push(
        h.eventBus.on(name as never, (payload: unknown) => {
          if (name === 'category.url_keys.updated.v1') categoryUrlKeysUpdatedEventSchema.parse(payload);
          events.push({ name, categoryId: (payload as { categoryId: string }).categoryId });
        }),
      );
    }
    web = randomUUID();
    await h.em().fork().getConnection().execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, 'PLN', now(), now())`,
      [web, `t214p-${stamp}-web`],
    );
    channels.push(web);
  });

  afterAll(async () => {
    if (!h) return;
    for (const off of offs) off();
    const connection = h.em().fork().getConnection();
    for (const id of categories) await connection.execute(`delete from "categories" where "id" = ?`, [id]);
    for (const id of channels) await connection.execute(`delete from "sales_channels" where "id" = ?`, [id]);
    await teardownBackendServer(h);
  });

  it('setUrlKeys writes in integration mode: a taken key is skipped and reported, one audit entry, the key event', async () => {
    const holder = await create(k('holder'), { channelUrlKeys: [{ channelId: web, key: k('taken') }] });
    const id = await create(k('target'));
    events.length = 0;
    const { outcomes } = await asAdmin(() =>
      commands.setUrlKeys(id, [
        { channelId: web, languageCode: 'en-US', key: k('target-en') },
        { channelId: web, languageCode: null, key: k('taken') },
      ]),
    );
    expect(outcomes).toEqual([
      { channelId: web, languageCode: 'en-US', key: k('target-en'), written: true },
      { channelId: web, languageCode: null, key: k('taken'), written: false, issue: { kind: 'current', heldByCategoryId: holder } },
    ]);
    const entries = await h.em().fork().find(AuditLogEntry, { objectType: 'category', objectId: id, action: 'category.url_keys.set' });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stateAfter).toMatchObject({ urlKeys: [{ channelId: web, languageCode: 'en-US', key: k('target-en') }], issues: [{ key: k('taken') }] });
    await settle();
    expect(eventsFor(id)).toEqual(['category.url_keys.updated.v1']);
  });

  it('setUrlKeys changing the Global key announces both events; refuses an unknown category 404 and an unknown channel 422', async () => {
    const id = await create(k('global'));
    events.length = 0;
    await asAdmin(() => commands.setUrlKeys(id, [{ channelId: null, languageCode: null, key: k('global-2') }]));
    await settle();
    expect(eventsFor(id).sort()).toEqual(['category.updated.v1', 'category.url_keys.updated.v1']);
    await expect(asAdmin(() => commands.setUrlKeys(randomUUID(), []))).rejects.toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND });
    await expect(
      asAdmin(() => commands.setUrlKeys(id, [{ channelId: randomUUID(), languageCode: null, key: k('x') }])),
    ).rejects.toMatchObject({ statusCode: 422, code: ERROR_CODES.SCOPE_INVALID });
    await expect(asAdmin(() => commands.setUrlKeys(id, [{ channelId: web, languageCode: null, key: 'Not Kebab' }]))).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.VALIDATION_FAILED,
    });
  });

  it('a PATCH of the scoped keys alone announces only the key event; with another field, both', async () => {
    const id = await create(k('patch'));
    events.length = 0;
    const only = await h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, cookies: ADMIN, payload: { channelUrlKeys: [{ channelId: web, key: k('patch-web') }] } });
    expect(only.statusCode, only.body).toBe(200);
    await settle();
    expect(eventsFor(id)).toEqual(['category.url_keys.updated.v1']);
    events.length = 0;
    const both = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${id}`,
      cookies: ADMIN,
      payload: { sortOrder: 7, channelUrlKeys: [{ channelId: web, key: k('patch-web-2') }] },
    });
    expect(both.statusCode, both.body).toBe(200);
    await settle();
    expect(eventsFor(id).sort()).toEqual(['category.updated.v1', 'category.url_keys.updated.v1']);
    events.length = 0;
    const refused = await h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, cookies: ADMIN, payload: { sortOrder: 8, slug: 'Not Kebab' } });
    expect(refused.statusCode).toBe(400);
    await settle();
    expect(eventsFor(id)).toEqual([]);
  });

  it('effectiveUrlKeys answers every live category at every channel language, inactive ones included; an unknown channel answers empty', async () => {
    const a = await create(k('eff-a'), { channelUrlKeys: [{ channelId: web, languageCode: 'en-US', key: k('eff-a-en') }] });
    const inactive = await create(k('eff-b'), {}, false);
    const gone = await create(k('eff-gone'));
    expect((await h.app.inject({ method: 'DELETE', url: `${URL}/${gone}`, cookies: ADMIN })).statusCode).toBe(204);
    const map = await reads.effectiveUrlKeys([a, inactive, gone], web);
    expect(map.get(a)).toEqual(new Map([['pl-PL', k('eff-a')], ['en-US', k('eff-a-en')]]));
    expect(map.get(inactive)).toEqual(new Map([['pl-PL', k('eff-b')], ['en-US', k('eff-b')]]));
    expect(map.has(gone)).toBe(false);
    expect((await reads.effectiveUrlKeys([a], randomUUID())).size).toBe(0);
  });
});
