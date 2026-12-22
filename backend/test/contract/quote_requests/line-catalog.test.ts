import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_LINE_CATALOG_NEUTRAL_ENTRY,
  quoteLineCatalogKey,
  quoteLineCatalogSchema,
  type CatalogProductReadPort,
  type QuoteLineCatalog,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  AdminRole,
  AdminUser,
  Organization,
  OrganizationSalesRepAssignment,
  Product,
  ProductVariant,
} from '../../helpers/package-entities.js';
import { ADMIN, roleWith, scopePort, type TestRole } from '../../integration/product_visibility_rules/fixtures.js';

/**
 * `specs/208-quote-line-editing/` T041 (R-7; `contracts/quote-line-api.md` §3; FR-007, FR-009,
 * FR-010; Q-13, S2, S10) — the two line-catalogue routes:
 *
 *  - `GET /api/v1/admin/quote-requests/:id/line-catalog` — `rfqs:handle` and the quote's reach;
 *  - `POST /api/v1/admin/quote-requests/line-catalog` — `rfqs:handle` and `catalog:read`.
 *
 * Both narrow to the requesting administrator's visible lines: a hidden product (`102`) and a
 * hidden variant of a visible product (the configurable product's blue variant) answer the one
 * neutral entry an unknown id answers, exactly the lines the write side refuses with `422
 * PRODUCT_NOT_IN_VISIBILITY_CATEGORY`. The catalogue is `visibility-lines-fixture.ts`'s.
 *
 * The two line settings are `hidden`, so the generic settings routes answer 404 for them: they are
 * set through the settings admin service (which runs the write validator and invalidates the
 * cached reader the routes read through), after their attributes exist, and reset the same way.
 */
const QR = '/api/v1/admin/quote-requests';
const COLUMNS = 'quote_requests.line_attribute_columns';
const KIND = 'quote_requests.kind_attribute';
const PREFIX = `t041_${randomUUID().slice(0, 6)}_`;
const FINISH = `${PREFIX}finish`;
const KIND_KEY = `${PREFIX}kind`;
const ACTOR = { actorAdminUserId: null } as const;
const stamp = Date.now();
const REP_SESSION = `stub-208-rep-${stamp}`;
const REP = { b2b_session: REP_SESSION };

describe('quote_requests — the line catalogue routes (spec 208 T041)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  /** `rfqs:handle` only, no `catalog:read`. */
  let handlerOnly: TestRole;
  /** `rfqs:handle` and `catalog:read`, no mapping: `no_category` while the fixture's category exists. */
  let unmapped: TestRole;
  let quoteId: string;
  const otherRepId = randomUUID();

  const inject = async (method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: unknown) => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null };
  };
  const getCatalog = (cookies: Record<string, string>, id = quoteId) => inject('GET', `${QR}/${id}/line-catalog`, cookies);
  const postCatalog = (cookies: Record<string, string>, payload: unknown) => inject('POST', `${QR}/line-catalog`, cookies, payload);
  const catalogOf = (res: { status: number; raw: string; body: { data: unknown } }): QuoteLineCatalog => {
    expect(res.status, res.raw).toBe(200);
    return quoteLineCatalogSchema.parse(res.body.data);
  };

  const lines = () => [
    { productId: SEED_PRODUCT_101_ID, variantId: null },
    { productId: SEED_PRODUCT_102_ID, variantId: null },
    { productId: fx.cfg.id, variantId: fx.cfg.red },
    { productId: fx.cfg.id, variantId: fx.cfg.blue },
  ];
  const k = (line: { productId: string; variantId: string | null }) => quoteLineCatalogKey(line.productId, line.variantId);

  const createAttribute = async (key: string, valueType: string, options: string[] = []) => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: {
        key,
        label: { 'en-US': `${key} label` },
        labelDefault: key,
        valueType,
        isSearchable: false,
        isFilterable: false,
        isVariantAxis: false,
        ...(options.length > 0 ? { options: options.map((value) => ({ value, labelDefault: value.toUpperCase(), label: {}, isDefault: false })) } : {}),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    handlerOnly = await roleWith(h, ['rfqs:handle'], 'lch');
    unmapped = await roleWith(h, ['rfqs:handle', 'catalog:read'], 'lcu');

    await createAttribute(FINISH, 'string');
    await createAttribute(KIND_KEY, 'select', ['lamp', 'cable']);
    await h.settings.adminService.setValueForAllChannels(COLUMNS, [FINISH], null, ACTOR);
    await h.settings.adminService.setValueForAllChannels(KIND, KIND_KEY, null, ACTOR);
    const em = h.em();
    await em.nativeUpdate(Product, { id: fx.cfg.id }, { attributeValues: { [FINISH]: 'oak', [KIND_KEY]: 'lamp' } });
    await em.nativeUpdate(ProductVariant, { id: fx.cfg.red }, { variantAttributeValues: { color: 'red', [FINISH]: 'walnut' } });

    const created = await inject('POST', QR, ADMIN, {
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      items: lines().map((line) => ({ productId: line.productId, ...(line.variantId ? { variantId: line.variantId } : {}), quantity: 1 })),
    });
    expect(created.status, created.raw).toBe(201);
    quoteId = created.body.data.id;

    // A sales representative assigned to another organisation only; the seeded organisation is
    // another representative's, so it is outside this one's reach (the `GET :id` 404 rule).
    await withSystemScope('208 T041: a representative of another organisation', async () => {
      const fork = h.orm.em.fork();
      let role = await fork.findOne(AdminRole, { code: 'sales_representative' });
      const grants = ['rfqs:handle', 'price_lists:read', 'catalog:read'];
      if (!role) role = fork.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
      else role.permissions = Array.from(new Set([...role.permissions, ...grants]));
      await fork.persist(role).flush();
      const org = fork.create(Organization, {
        name: `208 foreign ${stamp}`,
        taxId: `PL208F${String(stamp).slice(-7)}`,
        status: 'active',
        vatStatus: 'vat_payer',
        registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-100', country: 'PL' },
      });
      const rep = fork.create(AdminUser, {
        email: `208-rep-${stamp}@scope.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '208',
        lastName: 'Rep',
      });
      await fork.persist([org, rep]).flush();
      await fork
        .persist([
          fork.create(OrganizationSalesRepAssignment, { organizationId: org.id, adminUserId: rep.id }),
          fork.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: otherRepId }),
        ])
        .flush();
      ADMIN_COOKIES[REP_SESSION] = { adminUserId: rep.id };
    });
  }, 5 * 60_000);

  afterAll(async () => {
    if (!h) return;
    delete ADMIN_COOKIES[REP_SESSION];
    await h.em().getConnection().execute('delete from organization_sales_rep_assignments where admin_user_id = ?', [otherRepId]);
    await h.settings.adminService.setValueForAllChannels(COLUMNS, [], null, ACTOR);
    await h.settings.adminService.setValueForAllChannels(KIND, '', null, ACTOR);
    for (const key of [FINISH, KIND_KEY]) {
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/attributes/${key}`, cookies: ADMIN });
    }
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  describe('guards (S10)', () => {
    it('GET with rfqs:handle and without catalog:read → 200', async () => {
      catalogOf(await getCatalog(handlerOnly.cookies));
    });

    it('a quote outside the administrator’s reach → 404, as GET :id; an unknown quote → 404', async () => {
      expect((await inject('GET', `${QR}/${quoteId}`, REP)).status).toBe(404);
      expect((await getCatalog(REP)).status).toBe(404);
      expect((await getCatalog(ADMIN, randomUUID())).status).toBe(404);
      expect((await getCatalog(ADMIN, 'not-a-uuid')).status).toBe(404);
    });

    it('GET loads the quote through the scoped read before any catalogue or visibility read', async () => {
      const catalog = h.container.resolve<CatalogProductReadPort>('catalogProductReadPort') as unknown as Record<string, unknown>;
      const visibility = scopePort(h) as unknown as Record<string, unknown>;
      const originals = { findByIds: catalog['findByIds'], resolveScope: visibility['resolveScope'] };
      const calls: string[] = [];
      catalog['findByIds'] = async (...args: unknown[]) => {
        calls.push('findByIds');
        return (originals.findByIds as (...a: unknown[]) => unknown).apply(catalog, args);
      };
      visibility['resolveScope'] = async (...args: unknown[]) => {
        calls.push('resolveScope');
        return (originals.resolveScope as (...a: unknown[]) => unknown).apply(visibility, args);
      };
      try {
        expect((await getCatalog(REP)).status).toBe(404);
        expect((await getCatalog(fx.restricted.cookies, randomUUID())).status).toBe(404);
        expect(calls).toEqual([]);
        catalogOf(await getCatalog(fx.restricted.cookies));
        expect(calls[0]).toBe('resolveScope');
      } finally {
        catalog['findByIds'] = originals.findByIds;
        visibility['resolveScope'] = originals.resolveScope;
      }
    });

    it('POST without catalog:read → 403', async () => {
      expect((await postCatalog(handlerOnly.cookies, { lines: [{ productId: SEED_PRODUCT_101_ID, variantId: null }] })).status).toBe(403);
    });

    it('more than 200 lines → 400; an unknown key → 400', async () => {
      const line = { productId: SEED_PRODUCT_101_ID, variantId: null };
      expect((await postCatalog(ADMIN, { lines: Array.from({ length: 201 }, () => line) })).status).toBe(400);
      expect((await postCatalog(ADMIN, { lines: [line], extra: true })).status).toBe(400);
      expect((await postCatalog(ADMIN, { lines: [{ ...line, quantity: 1 }] })).status).toBe(400);
      expect((await postCatalog(ADMIN, { lines: [] })).status).toBe(400);
    });

    it('an invalid body and no catalog:read → 403, not 400: the permission array runs first', async () => {
      expect((await postCatalog(handlerOnly.cookies, { lines: 'nonsense', extra: 1 })).status).toBe(403);
    });

    it('without a session → 401 on both', async () => {
      expect((await getCatalog({})).status).toBe(401);
      expect((await postCatalog({}, { nonsense: true })).status).toBe(401);
    });
  });

  describe('what a platform administrator reads', () => {
    it('full entries for every line, the configured column and the kind', async () => {
      for (const reply of [catalogOf(await getCatalog(ADMIN)), catalogOf(await postCatalog(ADMIN, { lines: lines() }))]) {
        expect(reply.columns).toEqual([{ key: FINISH, label: `${FINISH} label` }]);
        expect(reply.kind).toEqual({
          key: KIND_KEY,
          label: `${KIND_KEY} label`,
          options: [
            { value: 'lamp', label: 'LAMP' },
            { value: 'cable', label: 'CABLE' },
          ],
        });
        for (const line of lines()) expect(reply.entries[k(line)]?.exists, k(line)).toBe(true);
        const red = reply.entries[k({ productId: fx.cfg.id, variantId: fx.cfg.red })]!;
        expect(red.sku).toMatch(/^VLF-R-/);
        expect(red.values).toEqual({ [FINISH]: 'walnut' });
        expect(red.kindValue).toBe('lamp');
        const blue = reply.entries[k({ productId: fx.cfg.id, variantId: fx.cfg.blue })]!;
        expect(blue.values).toEqual({ [FINISH]: 'oak' });
      }
    });

    it('an unknown id answers the neutral entry', async () => {
      const unknown = { productId: randomUUID(), variantId: null };
      const reply = catalogOf(await postCatalog(ADMIN, { lines: [unknown] }));
      expect(reply.entries[k(unknown)]).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
    });

    it('ids in upper case answer under the lower-case key', async () => {
      const upper = { productId: fx.cfg.id.toUpperCase(), variantId: fx.cfg.red.toUpperCase() };
      const reply = catalogOf(await postCatalog(ADMIN, { lines: [upper] }));
      expect(Object.keys(reply.entries)).toEqual([quoteLineCatalogKey(fx.cfg.id.toLowerCase(), fx.cfg.red.toLowerCase())]);
      expect(Object.values(reply.entries)[0]!.exists).toBe(true);
    });
  });

  describe('a restricted administrator (Q-13, S2)', () => {
    it('a hidden product and a hidden variant of a visible product answer the neutral entry, from GET and POST alike', async () => {
      const unknown = { productId: randomUUID(), variantId: null };
      const post = catalogOf(await postCatalog(fx.restricted.cookies, { lines: [...lines(), unknown] }));
      const get = catalogOf(await getCatalog(fx.restricted.cookies));
      const neutral = JSON.stringify(post.entries[k(unknown)]);
      expect(post.entries[k(unknown)]).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
      for (const reply of [post, get]) {
        const [p101, p102, red, blue] = lines().map((line) => reply.entries[k(line)]!);
        expect(JSON.stringify(p102)).toBe(neutral);
        expect(JSON.stringify(blue)).toBe(neutral);
        expect(p101!.exists).toBe(true);
        expect(red!.exists).toBe(true);
        expect(red!.values).toEqual({ [FINISH]: 'walnut' });
        // `columns` and `kind` are not narrowed.
        expect(reply.columns.map((c) => c.key)).toEqual([FINISH]);
        expect(reply.kind?.key).toBe(KIND_KEY);
      }
    });

    it('the neutral lines are exactly the lines the write side refuses', async () => {
      const refused = await inject('POST', QR, fx.restricted.cookies, {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: lines().map((line) => ({ productId: line.productId, ...(line.variantId ? { variantId: line.variantId } : {}), quantity: 1 })),
      });
      expect(refused.status, refused.raw).toBe(422);
      expect(refused.body.error.code).toBe('PRODUCT_NOT_IN_VISIBILITY_CATEGORY');
      const refusedPaths = (refused.body.error.details as Array<{ path: string }>).map((d) => d.path);
      const reply = catalogOf(await postCatalog(fx.restricted.cookies, { lines: lines() }));
      const neutralPaths = lines().flatMap((line, i) => (reply.entries[k(line)]!.exists ? [] : [`items.${i}`]));
      expect(neutralPaths).toEqual(refusedPaths);
    });

    it('a role with no mapping (`no_category`) gets only neutral entries', async () => {
      for (const reply of [catalogOf(await getCatalog(unmapped.cookies)), catalogOf(await postCatalog(unmapped.cookies, { lines: lines() }))]) {
        for (const entry of Object.values(reply.entries)) expect(entry).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
        expect(Object.keys(reply.entries)).toHaveLength(4);
        expect(reply.columns.map((c) => c.key)).toEqual([FINISH]);
      }
      // GET needs no catalog:read: the handler without it sees only neutral entries too.
      const handler = catalogOf(await getCatalog(handlerOnly.cookies));
      for (const entry of Object.values(handler.entries)) expect(entry).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
    });
  });
});
