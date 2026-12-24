import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import { readSitemap, withSitemapOrigin } from '../../helpers/sitemap.js';

/**
 * `seo` off-state — Constitution XVII item 6.
 *
 * The module's prior off-state coverage is
 * `_admin_surfaces/batch-eight-palette-off-state.test.ts`, which asserts that a
 * module declaring no palette action advertises none while off. That is
 * feature 091's question; item 6's are here, and the palette assertion is not
 * repeated.
 *
 * The four surfaces item 6 asks for map onto this module as follows:
 *
 *  * **API rejection** — the admin per-channel sitemap listing and a
 *    regeneration write. Both halves are named because a listing that keeps
 *    answering renders a screen an operator can believe is live, while a write
 *    that lands republishes a document for a capability they withdrew;
 *  * **storefront absence** — the storefront's sitemap, robots and crawler-file
 *    reads, and the sitemap's XML routes in the last case below;
 *  * **admin absence** — the presence projection both frontends gate on, plus
 *    the `/admin-roles` permission catalogue the harness sweeps unasked;
 *  * **restoration** — asserted by the harness after both axes. Off is
 *    non-destructive: generated sitemaps and every per-entity meta override
 *    stay, and the restored probes hold the routes to it;
 *  * **non-editable configuration** — `seo.default_robots`
 *    (`specs/144-seo-search-engine-robots/`, FR-032), in the third test below
 *    and not through the harness's `settingWrite`: that probe sends a body the
 *    settings API refuses for its shape whatever the module's state, so a
 *    refusal there would not be the off state's. The third test sends a write
 *    the API accepts while the module is on and names the code it is refused
 *    with while off. `seo.robots_txt_custom` and `seo.llms_txt_additional` are
 *    held the same way in the cases after it. `seo.enabled` is the module's activation control — the single
 *    exception — and is driven by nothing here.
 *
 * The **deactivated-while-platform-available** case is the first axis the
 * harness drives, and it is the one an operator creates: withdrawing sitemap
 * publication from `/platform/modules` never touches the lifecycle registry.
 */
describe('seo off-state (Constitution XVII)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const channel = { 'x-sales-channel': 'default' };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  // The crawler-file preview asks a channel's storefront, at the address the
  // channel is configured with. The harness loads `backend/.env`, whose
  // `STOREFRONT_BASE_URL` would be that address; emptied, no channel here has
  // one, so the probe below answers `address-unknown` while the module is on
  // and no request leaves the process in any phase.
  beforeEach(() => {
    vi.stubEnv('STOREFRONT_BASE_URL', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is absent from every admin surface while off, on both axes, and restored after', async () => {
    await expectModuleAbsent(h, 'seo', {
      routes: [
        { url: '/api/v1/admin/seo/sitemap', cookies: admin },
        // The storefront's question about a channel's default robots. Refused
        // like any other route of an absent module: the storefront reads
        // `MODULE_DISABLED` as "this feature does not exist" and applies no
        // policy, which is a different answer from "no restriction" at `200`.
        { url: '/api/v1/storefront/seo/robots-policy', headers: channel },
        // What the storefront builds `robots.txt` from. `MODULE_DISABLED` is
        // what makes it serve the system-generated rules alone; any other
        // failure would make it answer `503` or keep an earlier text.
        { url: '/api/v1/storefront/seo/crawler-files', headers: channel },
        // Issue #2688 — a category's or CMS page's overrides. `MODULE_DISABLED`
        // is what makes the storefront render the page head it derives itself,
        // exactly as before overrides existed. While on, an id naming nothing
        // answers `404`, which is not the module's absence.
        {
          url: '/api/v1/storefront/seo/meta/category/00000000-0000-4000-8000-000000000000?language=en-US',
          headers: channel,
        },
        // The preview beside *Custom robots.txt instructions* on the Settings
        // screen (`specs/144-seo-search-engine-robots/`, FR-034, FR-038). The
        // row it sits on stays visible and read-only while the module is off;
        // the preview must not — and this is the half of that the server
        // holds: the endpoint refuses, so a stale tab cannot go on previewing
        // a file the module no longer shapes, and the backend stops asking
        // the storefront on anybody's behalf.
        {
          url: '/api/v1/admin/seo/crawler-files/preview?file=robots&salesChannelCode=default',
          cookies: admin,
        },
        // …and the one beside *Additional llms.txt content* (FR-044).
        {
          url: '/api/v1/admin/seo/crawler-files/preview?file=llms&salesChannelCode=default',
          cookies: admin,
        },
        {
          method: 'POST',
          url: '/api/v1/admin/seo/sitemap/default/regenerate',
          cookies: admin,
          payload: {},
        },
        // The SEO metadata sheet's recent imports, and the undo of one (spec 216).
        { url: '/api/v1/admin/seo/meta-imports', cookies: admin },
        {
          method: 'POST',
          url: '/api/v1/admin/seo/meta-imports/00000000-0000-4000-8000-000000000000/revert',
          cookies: admin,
          payload: {},
        },
        // The sitemap card's other reads (`specs/217-sitemap-index/` T065).
        { url: '/api/v1/admin/seo/sitemap/default/status', cookies: admin },
        { url: '/api/v1/admin/seo/sitemap/default/files', cookies: admin },
        { url: '/api/v1/admin/seo/sitemap/default/xml', cookies: admin },
        { url: '/api/v1/admin/seo/sitemap/default/xml?file=sitemap-products-1.xml', cookies: admin },
        // The channel's sitemap. Its files and `GET /api/v1/catalog/sitemap.xml`
        // answer `404` on a channel with no storefront address, as here; the case
        // at the end of this file holds them on a channel that has one.
        { url: '/api/v1/storefront/seo/sitemap', headers: channel },
      ],
      adminPresence: { cookies: admin },
    });
  });

  /**
   * *Default robots* while the module is off, and after
   * (`specs/144-seo-search-engine-robots/`, FR-030, FR-032, FR-034).
   *
   * The deactivated-while-platform-available case, because it is the one an
   * operator creates. Four things are held, and the order matters: the value is
   * stored and served first, so that every later assertion is about a module
   * that had something to withdraw.
   *
   *  1. the storefront's endpoint stops answering the policy — a `503`
   *     `MODULE_DISABLED`, not a `200` saying "no restriction";
   *  2. the setting is reported `editable: false`, and a write and a reset are
   *     both refused with the code that says why;
   *  3. the stored value survives all of that untouched;
   *  4. switching the module back on serves the stored value again, with no
   *     write in between.
   */
  it('withdraws the default robots policy while off, keeps the stored value, and serves it again after', async () => {
    const SETTING = '/api/v1/admin/settings/seo.default_robots';
    const policy = async () =>
      h.app.inject({ method: 'GET', url: '/api/v1/storefront/seo/robots-policy', headers: channel });
    /** The setting as the Settings screen reads it: editability, and what is stored. */
    const detail = async () => {
      const body = (await h.app.inject({ method: 'GET', url: SETTING, cookies: admin })).json() as {
        editable: boolean;
        globalValue: unknown;
        valuesByChannel: { salesChannelCode: string; value: unknown; updatedAt: string }[];
      };
      return {
        editable: body.editable,
        values: { global: body.globalValue, byChannel: body.valuesByChannel },
      };
    };

    const stored = await h.app.inject({
      method: 'PUT',
      url: `${SETTING}/value`,
      cookies: admin,
      payload: { scope: 'subset', salesChannelCodes: ['default'], value: 'NOINDEX, NOFOLLOW' },
    });
    expect(stored.statusCode, stored.body).toBe(200);

    try {
      // Positive control.
      const on = await policy();
      expect(on.statusCode).toBe(200);
      expect(on.json()).toEqual({ data: { index: false, follow: false, listings: { noindexFromFilterCount: 2 } } });
      expect((await detail()).editable).toBe(true);
      const valuesWhileOn = (await detail()).values;
      expect(valuesWhileOn.global).toBeNull();
      expect(valuesWhileOn.byChannel).toEqual([
        expect.objectContaining({ salesChannelCode: 'default', value: 'NOINDEX, NOFOLLOW' }),
      ]);

      await withModuleOff('seo', 'deactivated', async () => {
        const off = await policy();
        expect(off.statusCode, 'the policy endpoint must refuse while seo is off').toBe(503);
        expect((off.json() as { error?: { code?: string } }).error?.code).toBe('MODULE_DISABLED');

        const whileOff = await detail();
        expect(whileOff.editable, 'the setting must be read-only while seo is off').toBe(false);
        expect(whileOff.values, 'the stored value must still be shown').toEqual(valuesWhileOn);

        const write = await h.app.inject({
          method: 'PUT',
          url: `${SETTING}/value`,
          cookies: admin,
          payload: { scope: 'subset', salesChannelCodes: ['default'], value: 'INDEX, FOLLOW' },
        });
        expect(write.statusCode).toBe(400);
        expect((write.json() as { error: { code: string } }).error.code).toBe(
          'MODULE_SETTING_READ_ONLY',
        );

        const reset = await h.app.inject({
          method: 'DELETE',
          url: `${SETTING}/values?salesChannelCodes=default`,
          cookies: admin,
        });
        expect(reset.statusCode).toBe(400);
        expect((reset.json() as { error: { code: string } }).error.code).toBe(
          'MODULE_SETTING_READ_ONLY',
        );

        expect((await detail()).values, 'a refused write must change nothing').toEqual(
          valuesWhileOn,
        );
      });

      const back = await policy();
      expect(back.statusCode).toBe(200);
      expect(back.json(), 'the stored value must be served again, unchanged').toEqual({
        data: { index: false, follow: false, listings: { noindexFromFilterCount: 2 } },
      });
      expect((await detail()).editable).toBe(true);
    } finally {
      await h.app.inject({
        method: 'DELETE',
        url: `${SETTING}/values?salesChannelCodes=default`,
        cookies: admin,
      });
    }
  });

  /**
   * *Custom robots.txt instructions* while the module is off, and after
   * (`specs/144-seo-search-engine-robots/`, FR-030 – FR-032, FR-034).
   *
   * Same shape as the test above, for the text. What differs is what the
   * refusal means to its reader: the storefront takes `MODULE_DISABLED` as
   * "serve the system-generated rules alone" — the operator's text is
   * withdrawn with the module, and `robots.txt` itself never is (FR-031).
   */
  it.each([
    // The storefront takes the refusal as "serve the system-generated rules alone"…
    { code: 'seo.robots_txt_custom', member: 'robotsTxtCustom' },
    // …and as "there is no llms.txt" (FR-030): the file goes with the module.
    { code: 'seo.llms_txt_additional', member: 'llmsTxtAdditional' },
  ] as const)('withdraws $code while off, keeps the stored text, and serves it again after', async ({ code, member }) => {
    const SETTING = `/api/v1/admin/settings/${code}`;
    const TEXT = 'User-agent: GPTBot\nDisallow: /\n';
    const files = async () =>
      h.app.inject({ method: 'GET', url: '/api/v1/storefront/seo/crawler-files', headers: channel });
    const detail = async () => {
      const body = (await h.app.inject({ method: 'GET', url: SETTING, cookies: admin })).json() as {
        editable: boolean;
        multiline?: boolean;
        globalValue: unknown;
        valuesByChannel: { salesChannelCode: string; value: unknown }[];
      };
      return {
        editable: body.editable,
        multiline: body.multiline,
        values: {
          global: body.globalValue,
          byChannel: body.valuesByChannel.map(({ salesChannelCode, value }) => ({
            salesChannelCode,
            value,
          })),
        },
      };
    };

    const stored = await h.app.inject({
      method: 'PUT',
      url: `${SETTING}/value`,
      cookies: admin,
      payload: { scope: 'subset', salesChannelCodes: ['default'], value: TEXT },
    });
    expect(stored.statusCode, stored.body).toBe(200);

    try {
      // Positive control.
      const on = await files();
      expect(on.statusCode).toBe(200);
      expect((on.json() as { data: Record<string, string> }).data[member]).toBe(TEXT);
      const whileOn = await detail();
      expect(whileOn.editable).toBe(true);
      expect(whileOn.multiline, 'the Settings screen must offer a multi-line field').toBe(true);
      expect(whileOn.values).toEqual({
        global: null,
        byChannel: [{ salesChannelCode: 'default', value: TEXT }],
      });

      await withModuleOff('seo', 'deactivated', async () => {
        const off = await files();
        expect(off.statusCode, 'the crawler-files endpoint must refuse while seo is off').toBe(503);
        expect((off.json() as { error?: { code?: string } }).error?.code).toBe('MODULE_DISABLED');
        expect(off.body, 'the withdrawn text must not be in the refusal').not.toContain('GPTBot');

        const whileOff = await detail();
        expect(whileOff.editable, 'the setting must be read-only while seo is off').toBe(false);
        expect(whileOff.values, 'the stored text must still be shown').toEqual(whileOn.values);

        for (const refused of [
          await h.app.inject({
            method: 'PUT',
            url: `${SETTING}/value`,
            cookies: admin,
            payload: { scope: 'subset', salesChannelCodes: ['default'], value: 'Disallow: /' },
          }),
          await h.app.inject({
            method: 'PUT',
            url: `${SETTING}/value`,
            cookies: admin,
            payload: { scope: 'all', value: 'Disallow: /' },
          }),
          await h.app.inject({
            method: 'DELETE',
            url: `${SETTING}/values?salesChannelCodes=default`,
            cookies: admin,
          }),
        ]) {
          expect(refused.statusCode).toBe(400);
          expect((refused.json() as { error: { code: string } }).error.code).toBe(
            'MODULE_SETTING_READ_ONLY',
          );
        }
        expect((await detail()).values, 'a refused write must change nothing').toEqual(
          whileOn.values,
        );
      });

      const back = await files();
      expect(back.statusCode).toBe(200);
      expect(
        (back.json() as { data: Record<string, string> }).data[member],
        'the stored text must be served again, unchanged, with no write in between',
      ).toBe(TEXT);
      expect((await detail()).editable).toBe(true);
    } finally {
      await h.app.inject({
        method: 'DELETE',
        url: `${SETTING}/values?salesChannelCodes=default`,
        cookies: admin,
      });
    }
  });

  /** Spec 217 (T027, FR-070) — the stored files outlive the switch and are served again, refreshed. */
  it('refuses every sitemap route while off, keeps the files, and serves them again after', async () => {
    const rows = (): Promise<unknown[]> =>
      h.em().fork().execute(
        `select f.type, f.part, f.generation, f.content_hash from sitemap_file f join sales_channels c on c.id = f.sales_channel_id
          where c.code = 'pl_retail' order by f.type, f.part`,
      );
    const reconciledAt = async (): Promise<number> => {
      const [row] = await h.em().fork().execute<Array<{ at: Date | string }>>(
        `select s.last_reconciled_at as at from sitemap_channel_state s join sales_channels c on c.id = s.sales_channel_id where c.code = 'pl_retail'`,
      );
      return new Date(row!.at).getTime();
    };
    const served = await readSitemap(h.app, 'pl_retail', { rebuild: true });
    expect(served).toContain('<loc>');
    const before = await rows();
    const refreshedAt = await reconciledAt();

    await withSitemapOrigin(() =>
      withModuleOff('seo', 'deactivated', async () => {
        const headers = { 'x-sales-channel': 'pl_retail' };
        for (const [method, url] of [
          ['GET', '/api/v1/storefront/seo/sitemap'],
          ['GET', '/api/v1/storefront/seo/sitemap/files/sitemap-products-1.xml'],
          ['GET', '/api/v1/storefront/seo/sitemap/pages?path=/'],
          ['GET', '/api/v1/catalog/sitemap.xml'],
          ['GET', '/api/v1/admin/seo/sitemap'],
          ['GET', '/api/v1/admin/seo/sitemap/pl_retail/status'],
          ['GET', '/api/v1/admin/seo/sitemap/pl_retail/xml'],
          ['POST', '/api/v1/admin/seo/sitemap/pl_retail/regenerate'],
        ] as const) {
          const res = await h.app.inject({ method, url, headers, cookies: admin });
          expect(res.statusCode, `${method} ${url}`).toBe(503);
          expect((res.json() as { error: { code: string } }).error.code, url).toBe('MODULE_DISABLED');
        }
        expect(await rows()).toEqual(before);
      }),
    );
    expect(await readSitemap(h.app, 'pl_retail')).toBe(served);
    expect(await reconciledAt()).toBeGreaterThan(refreshedAt);
  });
});
