import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  channelUrlLanguages,
  storefrontPagePath,
  type CatalogCategoryCommandPort,
  type ChannelUrlFacts,
  type CatalogCategoryReadPort,
  type CustomFieldValuePort,
} from '@endora-commerce/contracts';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { expectPortParity, observeWrite, type ParityObservation } from '../../helpers/aggregate-port-parity.js';

/**
 * `specs/186-aggregate-ports/` T083, T085 (issue #1826, US8; research R-20) —
 * `catalogCategoryCommandPort` runs the Command the admin route for the same
 * operation runs. Each case performs the operation twice, once through the
 * route and once through the port under the same administrator, on two
 * categories in the same state, and holds what each wrote to the other
 * (`expectPortParity`): the audit entries, the hooks, the outbox rows, and a
 * side-effect probe — the `category.updated.v1` events, which drive the search
 * re-index and the storefront navigation flush, and the default-channel bind of
 * a create.
 *
 * `setCustomFieldValues` is measured against the admin `PATCH` carrying only
 * custom-field values (R-20.2); `setInventoryThresholds` against `inventory`'s
 * `PATCH …/thresholds`, which now reaches the category through this port and
 * no longer counts it in its own summary (R-20.3 — the no-double-audit case).
 * Then the port's own additions: `source`, unclaimed extensions, the refusals.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const CATEGORIES = '/api/v1/admin/catalog/categories';
const DEFINITIONS = '/api/v1/admin/custom-fields/definitions';

describe('catalogCategoryCommandPort — the admin routes’ Commands (#1826)', () => {
  let h: BackendServerHandle;
  let port: CatalogCategoryCommandPort;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  let seq = 0;
  const slug = (): string => `p186c-${stamp}-${seq++}`;
  const definitions: string[] = [];
  const updatedEvents: string[] = [];
  let offUpdated: () => void = () => {};

  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScopeActingFor(TEST_ADMIN_ID, 'test: catalog category command port', fn);

  async function route(method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, status = 200) {
    const res = await h.app.inject({ method, url, cookies: ADMIN, ...(payload ? { payload } : {}) });
    expect(res.statusCode, res.body).toBe(status);
    return res.body ? (res.json() as { data: Record<string, unknown> }) : null;
  }

  /** The `category.updated.v1` events for one category — search re-index and navigation flush. */
  const updatedFor = (id: string) => () => updatedEvents.filter((e) => e === id).length;

  function observe<T>(
    objectId: string | ((result: T) => string),
    write: () => Promise<T>,
    probe?: (result: T) => unknown,
  ): Promise<ParityObservation> {
    return observeWrite<T>(
      { em: () => h.em().fork(), objectType: 'category', objectId, ...(probe ? { probe } : {}) },
      write,
    ).then(({ observation }) => observation);
  }

  /** A fresh root category, created by the admin route. */
  async function fresh(extra: Record<string, unknown> = {}): Promise<string> {
    const s = slug();
    const res = await route('POST', CATEGORIES, { name: { en: `Port ${s}` }, slug: s, ...extra }, 201);
    return res!.data['id'] as string;
  }

  async function refusal(promise: Promise<unknown>): Promise<{ statusCode: number; code: string }> {
    try {
      await promise;
    } catch (error) {
      const e = error as { statusCode?: number; code?: string };
      return { statusCode: e.statusCode ?? 0, code: e.code ?? String(error) };
    }
    throw new Error('expected a refusal');
  }

  const entries = (objectId: string) =>
    h.em().fork().find(AuditLogEntry, { objectType: 'category', objectId }, { orderBy: { actedAt: 'asc' } });

  const channelCount = async (categoryId: string): Promise<number> => {
    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ n: string }>>(
        'select count(*)::text as n from "sales_channel_categories" where "category_id" = ?',
        [categoryId],
      );
    expect(rows).toHaveLength(1);
    return Number(rows[0]!.n);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<CatalogCategoryCommandPort>('catalogCategoryCommandPort');
    offUpdated = h.eventBus.on('category.updated.v1' as never, (payload: unknown) => {
      updatedEvents.push((payload as { categoryId: string }).categoryId);
    });
    const res = await h.app.inject({
      method: 'POST',
      url: DEFINITIONS,
      cookies: ADMIN,
      payload: {
        entityType: 'category',
        key: `p186c_note_${stamp}`,
        labelDefault: 'Port note',
        label: {},
        valueType: 'text',
        required: false,
        audience: 'internal',
        sortOrder: 0,
        config: {},
        carryTo: [],
        options: [],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    definitions.push((res.json().data as { id: string }).id);
  });

  afterAll(async () => {
    offUpdated();
    for (const id of definitions) {
      await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS}/${id}`, cookies: ADMIN });
    }
    await teardownBackendServer(h);
  });

  it('create — category.create, bound to the default channel, as the admin create', async () => {
    const body = () => {
      const s = slug();
      return { name: { en: `Created ${s}` }, slug: s, sortOrder: 3 };
    };
    const { port: viaPort } = await expectPortParity({
      viaRoute: () =>
        observe<{ data: Record<string, unknown> } | null>(
          (res) => res!.data['id'] as string,
          () => route('POST', CATEGORIES, body(), 201),
          (res) => channelCount(res!.data['id'] as string),
        ),
      viaPort: () =>
        observe(
          (record) => record.id,
          () => asAdmin(() => port.create(body())),
          (record) => channelCount(record.id),
        ),
    });
    expect(viaPort.audit.map((e) => e.action)).toEqual(['category.create']);
    expect(viaPort.sideEffects).toBe(1);
  });

  it('update — category.update and the navigation event, as the admin PATCH', async () => {
    const [a, b] = [await fresh(), await fresh()];
    const { port: viaPort } = await expectPortParity({
      viaRoute: () =>
        observe(a, () => route('PATCH', `${CATEGORIES}/${a}`, { name: { en: 'Renamed A' }, isActive: false }), updatedFor(a)),
      viaPort: () =>
        observe(b, () => asAdmin(() => port.update(b, { name: { en: 'Renamed B' }, isActive: false })), updatedFor(b)),
    });
    expect(viaPort.audit.map((e) => e.action)).toEqual(['category.update']);
    expect(viaPort.sideEffects).toBe(1);
  });

  it('move — category.update with the parent and sort order, the navigation refreshed, as the admin PATCH', async () => {
    const [parentA, parentB] = [await fresh(), await fresh()];
    const [a, b] = [await fresh(), await fresh()];
    const { port: viaPort } = await expectPortParity({
      viaRoute: () =>
        observe(a, () => route('PATCH', `${CATEGORIES}/${a}`, { parentCategoryId: parentA, sortOrder: 7 }), updatedFor(a)),
      viaPort: () =>
        observe(b, () => asAdmin(() => port.move(b, { parentId: parentB, position: 7 })), updatedFor(b)),
    });
    expect(viaPort.audit.map((e) => e.action)).toEqual(['category.update']);
    expect(viaPort.audit[0]!.stateAfter).toMatchObject({ parentCategoryId: parentB, sortOrder: 7 });
    expect(viaPort.sideEffects).toBe(1);

    // Back to the root, the sort order left as it is.
    const moved = await asAdmin(() => port.move(b, { parentId: null }));
    expect(moved.parentCategoryId).toBeNull();
    expect(moved.sortOrder).toBe(7);
  });

  it('move — a parent under the category itself is refused 409 CATEGORY_MOVE_CYCLE, nothing written', async () => {
    const parent = await fresh();
    const child = await fresh({ parentCategoryId: parent });
    const before = (await entries(parent)).length;
    expect(await refusal(asAdmin(() => port.move(parent, { parentId: child })))).toEqual({
      statusCode: 409,
      code: ERROR_CODES.CATEGORY_MOVE_CYCLE,
    });
    expect((await entries(parent)).length).toBe(before);
  });

  it('delete — category.delete, as the admin DELETE; live children refused 409 CATEGORY_HAS_CHILDREN', async () => {
    const [a, b] = [await fresh(), await fresh()];
    const { port: viaPort } = await expectPortParity({
      viaRoute: () => observe(a, () => route('DELETE', `${CATEGORIES}/${a}`, undefined, 204)),
      viaPort: () => observe(b, () => asAdmin(() => port.delete(b))),
    });
    expect(viaPort.audit.map((e) => e.action)).toEqual(['category.delete']);

    const parent = await fresh();
    await fresh({ parentCategoryId: parent });
    expect(await refusal(asAdmin(() => port.delete(parent)))).toEqual({
      statusCode: 409,
      code: ERROR_CODES.CATEGORY_HAS_CHILDREN,
    });
  });

  it('setCustomFieldValues — category.update, as the admin PATCH carrying only values (R-20.2)', async () => {
    const key = `p186c_note_${stamp}`;
    const values = h.container.resolve<CustomFieldValuePort>('customFieldValueService');
    const [a, b] = [await fresh(), await fresh()];
    const { route: viaRoute, port: viaPort } = await expectPortParity({
      viaRoute: () =>
        observe(a, () => route('PATCH', `${CATEGORIES}/${a}`, { customFieldValues: { [key]: 'From the admin' } }), updatedFor(a)),
      viaPort: () =>
        observe(
          b,
          () =>
            asAdmin(() =>
              port.setCustomFieldValues(b, (current) =>
                values.validateAndMerge('category', current, { [key]: 'From the port' }),
              ),
            ),
          updatedFor(b),
        ),
    });
    expect(viaPort.audit.map((e) => e.action)).toEqual(['category.update']);
    // Issue #1972 — both entries name the custom field that changed, never its value.
    for (const { audit } of [viaRoute, viaPort]) {
      expect(audit[0]!.stateAfter).toMatchObject({ changedCustomFields: [key] });
      expect(JSON.stringify([audit[0]!.stateBefore, audit[0]!.stateAfter])).not.toContain('From the');
    }
    const read = h.container.resolve<CatalogCategoryReadPort>('catalogCategoryReadPort');
    expect((await read.findById(b))!.customFieldValues).toEqual({ [key]: 'From the port' });

    // A refusal the merge throws propagates unchanged and writes nothing.
    const before = (await entries(b)).length;
    const refused = await refusal(
      asAdmin(() =>
        port.setCustomFieldValues(b, async () => {
          throw Object.assign(new Error('refused by the caller'), { statusCode: 422, code: 'CALLER_REFUSED' });
        }),
      ),
    );
    expect(refused).toEqual({ statusCode: 422, code: 'CALLER_REFUSED' });
    expect((await entries(b)).length).toBe(before);
    expect((await read.findById(b))!.customFieldValues).toEqual({ [key]: 'From the port' });
  });

  it('setInventoryThresholds — category.inventory_thresholds.set, once, as inventory’s threshold PATCH (no double audit)', async () => {
    const [a, b] = [await fresh(), await fresh()];
    const summaries = () => h.em().fork().count(AuditLogEntry, { action: 'low_stock_threshold.update' });
    const summariesBefore = await summaries();
    const { route: viaRoute, port: viaPort } = await expectPortParity({
      viaRoute: () =>
        observe(a, () =>
          route('PATCH', '/api/v1/admin/inventory/thresholds', {
            perCategory: [{ categoryId: a, high: 50, medium: 10, low: 2 }],
          }),
          updatedFor(a),
        ),
      viaPort: () =>
        observe(b, () => asAdmin(() => port.setInventoryThresholds(b, { high: 50, medium: 10, low: 2 })), updatedFor(b)),
    });
    expect(viaRoute.audit.map((e) => e.action)).toEqual(['category.inventory_thresholds.set']);
    expect(viaPort.audit[0]!.stateAfter).toEqual({
      inventoryThresholdHigh: 50,
      inventoryThresholdMedium: 10,
      inventoryThresholdLow: 2,
    });
    // No search re-index or navigation flush for a threshold patch.
    expect(viaPort.sideEffects).toBe(0);
    // `inventory` audits its own settings only: a categories-only patch adds no summary row.
    expect(await summaries()).toBe(summariesBefore);

    // The same values again change nothing and record nothing.
    const before = (await entries(b)).length;
    await asAdmin(() => port.setInventoryThresholds(b, { high: 50 }));
    expect((await entries(b)).length).toBe(before);
  });

  it('setInventoryThresholds — a patch that changes nothing writes no audit entry, through the port and through inventory’s PATCH (#1999)', async () => {
    const id = await fresh();
    await asAdmin(() => port.setInventoryThresholds(id, { high: 40, medium: 8, low: null }));
    const before = (await entries(id)).length;
    const unchanged = await asAdmin(() => port.setInventoryThresholds(id, { high: 40, medium: 8, low: null }));
    expect(unchanged).toMatchObject({ id });
    await route('PATCH', '/api/v1/admin/inventory/thresholds', { perCategory: [{ categoryId: id, high: 40, medium: 8, low: null }] });
    const after = await entries(id);
    expect(after.length).toBe(before);
    expect(after.filter((e) => e.action === 'category.inventory_thresholds.set')).toHaveLength(1);
  });

  it('setInventoryThresholds — unknown keys are ignored and integer strings accepted, as before the port (#1999)', async () => {
    const id = await fresh();
    await asAdmin(() => port.setInventoryThresholds(id, { high: '12', medium: 4, legacy: true } as never));
    const [last] = (await entries(id)).slice(-1);
    expect(last!.action).toBe('category.inventory_thresholds.set');
    expect(last!.stateAfter).toEqual({ inventoryThresholdHigh: 12, inventoryThresholdMedium: 4, inventoryThresholdLow: null });
  });

  it('create — parentCategoryId given as undefined creates a root category (#1999)', async () => {
    const s = slug();
    const created = await asAdmin(() => port.create({ name: { en: `Root ${s}` }, slug: s, parentCategoryId: undefined }));
    expect(created.parentCategoryId).toBeNull();
    const [entry] = await entries(created.id);
    expect(entry!.action).toBe('category.create');
    expect(entry!.stateAfter).toMatchObject({ parentCategoryId: null });
  });

  describe('the port’s own options and refusals', () => {
    it('refuses a malformed expectedVersion 422 VALIDATION_FAILED, as the Product port does, nothing written (#1999)', async () => {
      const id = await fresh();
      const before = (await entries(id)).length;
      for (const expectedVersion of [-1, 2.5]) {
        expect(await refusal(asAdmin(() => port.update(id, { sortOrder: 4 }, { expectedVersion })))).toEqual({
          statusCode: 422,
          code: ERROR_CODES.VALIDATION_FAILED,
        });
      }
      expect((await entries(id)).length).toBe(before);
    });

    it('records source beside the actor; ignores expectedVersion', async () => {
      const id = await fresh();
      await asAdmin(() => port.move(id, { parentId: null, position: 9 }, { source: 'erp.categories', expectedVersion: 99 }));
      const [last] = (await entries(id)).slice(-1);
      expect(last!.action).toBe('category.update');
      expect(last!.actorAdminUserId).toBe(TEST_ADMIN_ID);
      // Issue #2672 — the caller's code is the entry's own column, not a key of the state.
      expect(last!.callerSource).toBe('erp.categories');
      expect(last!.stateAfter).toMatchObject({ sortOrder: 9 });
      expect(last!.stateAfter).not.toHaveProperty('source');
    });

    it('refuses a malformed source 422 VALIDATION_FAILED before anything is written', async () => {
      const id = await fresh();
      const before = (await entries(id)).length;
      expect(await refusal(asAdmin(() => port.update(id, { sortOrder: 1 }, { source: 'Not A Code' })))).toEqual({
        statusCode: 422,
        code: ERROR_CODES.VALIDATION_FAILED,
      });
      expect((await entries(id)).length).toBe(before);
    });

    it('refuses an extension key no hook module claims 422 COMMAND_EXTENSION_UNCLAIMED, nothing written', async () => {
      const id = await fresh();
      const before = (await entries(id)).length;
      expect(
        await refusal(asAdmin(() => port.update(id, { sortOrder: 2 }, { extensions: { nobody: { x: 1 } } }))),
      ).toEqual({ statusCode: 422, code: ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED });
      expect((await entries(id)).length).toBe(before);
    });

    it('answers the admin route’s refusals', async () => {
      expect(await refusal(asAdmin(() => port.update(randomUUID(), { sortOrder: 1 })))).toEqual({
        statusCode: 404,
        code: ERROR_CODES.NOT_FOUND,
      });
      expect(await refusal(asAdmin(() => port.update('not-a-uuid', { sortOrder: 1 })))).toEqual({
        statusCode: 404,
        code: ERROR_CODES.NOT_FOUND,
      });
      expect(await refusal(asAdmin(() => port.create({ name: { en: 'Bad' }, slug: 'Not Kebab' })))).toEqual({
        statusCode: 422,
        code: ERROR_CODES.VALIDATION_FAILED,
      });
      expect(
        await refusal(asAdmin(() => port.move(randomUUID(), { parentId: 'not-a-uuid' }))),
      ).toEqual({ statusCode: 422, code: ERROR_CODES.VALIDATION_FAILED });
      const taken = slug();
      await asAdmin(() => port.create({ name: { en: 'Taken' }, slug: taken }));
      expect(await refusal(asAdmin(() => port.create({ name: { en: 'Taken again' }, slug: taken })))).toEqual({
        statusCode: 409,
        code: ERROR_CODES.CATEGORY_SLUG_TAKEN,
      });
      expect(
        await refusal(asAdmin(() => port.setInventoryThresholds(randomUUID(), { high: 1.5 } as never))),
      ).toEqual({ statusCode: 422, code: ERROR_CODES.VALIDATION_FAILED });
    });
  });

  /**
   * Feature 214 (T066; ruling OQ-4a, research R-19) — `setUrlKeys` is integration mode: a key at
   * the exact source of an enabled URL redirects rule is written, never refused, and its outcome
   * carries a `shadows_redirect` warning per rule. With `url_redirects` off nothing is asked. A
   * language rule meets the logical path `/c/<key>`, a language-neutral rule the browser path
   * (`/en/c/<key>`), as the request-time matcher compares them (url_redirects PR #2890).
   */
  describe('setUrlKeys over a URL redirects rule\'s source (214 T066)', () => {
    const rules: string[] = [];
    let channelId: string;
    let lang: string;
    let facts: ChannelUrlFacts;
    /** Where a category at `key` is served in `lang` — what a language-neutral rule meets. */
    const browserPath = (key: string): string => storefrontPagePath({ path: `/c/${key}`, languageCode: lang, channel: facts });

    async function createRule(body: Record<string, unknown>): Promise<string> {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/url-redirects/rules',
        cookies: ADMIN,
        payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', target: { kind: 'path', path: '/elsewhere' }, ...body },
      });
      expect(res.statusCode, res.body).toBe(201);
      const id = (res.json() as { data: { id: string } }).data.id;
      rules.push(id);
      return id;
    }

    beforeAll(async () => {
      const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
      channelId = channel.id;
      lang = channel.defaultLanguage;
      const languages = [...new Set([channel.defaultLanguage, ...((channel.languages as string[] | null) ?? [])])];
      facts = { languages, defaultLanguage: channel.defaultLanguage, prefixDefaultLanguage: channel.prefixDefaultLanguage };
    });

    afterAll(async () => {
      for (const id of rules) await h.em().fork().getConnection().execute('delete from "url_redirect_rules" where "id" = ?', [id]);
    });

    it('writes the key and answers warnings[{ kind: shadows_redirect, ruleId, applies }] on its outcome', async () => {
      const id = await fresh();
      const key = `${slug()}-shadow`;
      const always = await createRule({ source: `/c/${key}`, languageCode: lang });
      const lazy = await createRule({ source: browserPath(key), applies: 'if_not_found', salesChannelId: null });
      const { outcomes } = await asAdmin(() =>
        port.setUrlKeys(id, [
          { channelId, languageCode: lang, key },
          { channelId, languageCode: null, key: `${key}-quiet` },
        ]),
      );
      expect(outcomes).toHaveLength(2);
      expect(outcomes[0]).toMatchObject({ channelId, key, written: true });
      const warnings = (outcomes[0] as { warnings?: unknown[] }).warnings ?? [];
      expect(new Set(warnings.map((w) => JSON.stringify(w)))).toEqual(
        new Set([
          JSON.stringify({ kind: 'shadows_redirect', ruleId: always, applies: 'always' }),
          JSON.stringify({ kind: 'shadows_redirect', ruleId: lazy, applies: 'if_not_found' }),
        ]),
      );
      expect(outcomes[1]).toEqual({ channelId, languageCode: null, key: `${key}-quiet`, written: true });
      const keys = await h.em().fork().getConnection().execute<Array<{ key: string }>>(
        'select "key" from "category_url_keys" where "category_id" = ? order by "key"',
        [id],
      );
      expect(keys.map((row) => row.key)).toEqual([key, `${key}-quiet`]);
    });

    it('a language-neutral rule meets the browser path /<prefix>/c/<key>, not the bare /c/<key>, for a key in a prefixed language', async () => {
      const url = channelUrlLanguages(facts).find((language) => language.languageCode === lang)!;
      expect(url.prefixed, `the test channel serves ${lang} under a prefix`).toBe(true);
      const id = await fresh();
      const key = `${slug()}-browser`;
      expect(browserPath(key)).toBe(`/${url.prefix}/c/${key}`);
      const browser = await createRule({ source: browserPath(key) });
      await createRule({ source: `/c/${key}` });
      const { outcomes } = await asAdmin(() => port.setUrlKeys(id, [{ channelId, languageCode: lang, key }]));
      expect(outcomes).toEqual([
        { channelId, languageCode: lang, key, written: true, warnings: [{ kind: 'shadows_redirect', ruleId: browser, applies: 'always' }] },
      ]);
    });

    it('with url_redirects off: written with no warning', async () => {
      const id = await fresh();
      const key = `${slug()}-off`;
      await createRule({ source: browserPath(key) });
      const { outcomes } = await withModuleOff('url_redirects', 'deactivated', () =>
        asAdmin(() => port.setUrlKeys(id, [{ channelId, languageCode: lang, key }])),
      );
      expect(outcomes).toEqual([{ channelId, languageCode: lang, key, written: true }]);
    });
  });
});
