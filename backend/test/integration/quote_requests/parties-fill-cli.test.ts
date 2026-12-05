import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { cliCommands } from '@endora-commerce/mod-quote-requests';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

interface Stored {
  payer_organization_id: string | null;
  version: number;
}

/**
 * `specs/199-quote-request-parties/` T041 (FR-013, research R-14; US1-15, US1-19) — the one-time
 * payer fill of quotes that exist at the upgrade, run through the module's own `cliCommands`
 * declaration over the harness's composed container:
 *
 * - the dry run lists each quote with an empty payer and the payer it would get, and writes nothing;
 * - `--apply` sets the preset (here the root) and leaves a branch with several payer links empty;
 * - one `parties-filled` history entry per filled quote, by the system (no administrator);
 * - zero notifications;
 * - a second run changes nothing.
 *
 * The "pre-upgrade" quotes are made by the operator's create and then have their payer emptied,
 * which is the state the migration leaves a legacy row in.
 */
describe('quote_requests parties-fill (199 T041)', () => {
  let h: BackendServerHandle;
  const ids = { head: '', branch: '', several: '' };
  const quotes = { root: '', several: '' };

  const sql = <T>(query: string, params: unknown[] = []) => h.em().fork().getConnection().execute<T[]>(query, params);
  const stored = async (id: string): Promise<Stored> =>
    (await sql<Stored>(`select "payer_organization_id", "version" from "quote_requests" where "id" = ?`, [id]))[0]!;
  const fills = (id: string) =>
    sql<{ actor_admin_user_id: string | null; payload: Record<string, unknown> }>(
      `select "actor_admin_user_id", "payload" from "quote_request_events" where "quote_request_id" = ? and "event_type" = 'parties-filled'`,
      [id],
    );
  const notifications = async (id: string) =>
    Number((await sql<{ n: string }>(`select count(*) as "n" from "quote_request_notifications" where "quote_request_id" = ?`, [id]))[0]!.n);

  async function run(argv: string[]): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    const ctx = { module: { id: 'quote_requests' }, cradle: () => h.container.cradle } as unknown as ModuleContext;
    const command = cliCommands.find((c) => c.name === 'parties-fill')!;
    const code = await command.run({ ctx, argv, out: (line) => lines.push(line), err: (line) => lines.push(line) });
    return { code: code ?? 0, lines };
  }

  async function account(organizationId: string): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `199-fill-${randomUUID().slice(0, 8)}@parties-fill.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: 'fill',
    });
    await em.persist(created).flush();
    return created.id;
  }

  async function legacyQuote(organizationId: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: { organizationId, customerAccountId: await account(organizationId), items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    await sql(`update "quote_requests" set "payer_organization_id" = null where "id" = ?`, [id]);
    return id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await withSystemScope('199 parties fill: a tree', async () => {
      const em = h.em().fork();
      const org = (name: string) =>
        em.create(Organization, {
          name: `${name} ${randomUUID().slice(0, 6)}`,
          taxId: `PL199F${randomUUID().replace(/\D/g, '').slice(0, 8)}`,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
        });
      const head = org('199 fill head');
      const branch = org('199 fill branch');
      const several = org('199 fill several');
      await em.persist([head, branch, several]).flush();
      branch.parentId = head.id;
      branch.path = `/${head.id}/${branch.id}/`;
      await em.flush();
      await bindOrganizationsToFixtureChannelsSql(em, [head.id, branch.id, several.id]);
      Object.assign(ids, { head: head.id, branch: branch.id, several: several.id });
    });
    quotes.root = await legacyQuote(ids.branch);
    quotes.several = await legacyQuote(ids.several);
    const setting = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(setting.statusCode, setting.body).toBe(200);
    for (const label of ['payer one', 'payer two']) {
      const payer = await makeOrganization(h.em(), `199 fill ${label}`);
      await makeAddress(h.em(), payer, 'billing');
      const link = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${ids.several}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: payer },
      });
      expect(link.statusCode, link.body).toBe(201);
    }
  }, 180_000);

  afterAll(async () => {
    await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: false },
    });
    await teardownBackendServer(h);
  });

  it('the dry run lists each quote and its payer, and writes nothing (US1-15)', async () => {
    const before = [await stored(quotes.root), await stored(quotes.several)];
    const { code, lines } = await run([]);
    expect(code).toBe(0);
    expect(lines.find((l) => l.includes(quotes.root))).toContain(`payer=${ids.head}`);
    expect(lines.find((l) => l.includes(quotes.several))).toContain('payer stays empty');
    expect(lines.at(-1)).toContain('dry run: nothing was written');
    expect([await stored(quotes.root), await stored(quotes.several)]).toEqual(before);
    expect(await fills(quotes.root)).toEqual([]);
  });

  it('--apply sets the preset, leaves several links empty, records one system entry and notifies nobody (US1-19)', async () => {
    const before = await stored(quotes.root);
    const notified = await notifications(quotes.root);
    const { code, lines } = await run(['--apply']);
    expect(code, lines.join('\n')).toBe(0);
    expect(await stored(quotes.root)).toEqual({ payer_organization_id: ids.head, version: before.version + 1 });
    expect((await stored(quotes.several)).payer_organization_id).toBeNull();
    const entries = await fills(quotes.root);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actor_admin_user_id: null, payload: { type: 'parties-filled', payer: { before: null, after: ids.head } } });
    expect(await fills(quotes.several)).toEqual([]);
    expect(await notifications(quotes.root)).toBe(notified);
    const history = await h.app.inject({ method: 'GET', url: `${QR}/${quotes.root}/history`, cookies: ADMIN });
    const kinds = (history.json() as { data: { entries: Array<{ kind: string }> } }).data.entries.map((e) => e.kind);
    expect(kinds).toContain('parties_filled');
  });

  it('a second run changes nothing', async () => {
    const before = [await stored(quotes.root), await stored(quotes.several)];
    const { code, lines } = await run(['--apply']);
    expect(code).toBe(0);
    expect(lines.find((l) => l.includes(quotes.root))).toBeUndefined();
    expect([await stored(quotes.root), await stored(quotes.several)]).toEqual(before);
    expect(await fills(quotes.root)).toHaveLength(1);
  });

  it('an unknown argument is refused, and nothing runs', async () => {
    const { code, lines } = await run(['--force']);
    expect(code).toBe(2);
    expect(lines[0]).toContain('unknown argument: --force');
  });
});
