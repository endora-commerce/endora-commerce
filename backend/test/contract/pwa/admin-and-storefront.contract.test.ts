import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID, randomBytes } from 'node:crypto';
import {
  PwaAdminConfigSchema,
  PwaPublicConfigSchema,
  PWA_SETTING_CODES,
  type PwaAdminConfig,
  type PushProvider,
  type PushSendResult,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  OTHER_TEST_ORGANIZATION_ID,
  TEST_CUSTOMER_ID,
  TEST_CUSTOMER_RFQ_ID,
  TEST_ORGANIZATION_ID,
} from '../../helpers/test-actors.js';
import { PushSubscription } from '../../helpers/package-entities.js';
import { seedShippedOrder, RFQ_SHIPPED_ORDER_ID } from '../../helpers/seed-commerce.js';
import { seedOtherTestOrganization } from '../../helpers/seed-organizations.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { makePushDeliveryProcessor } from '../../../../packages/modules/pwa/src/backend/workers/push-delivery-worker.js';
import { PWA_AUDIT_KEYS } from '../../../../packages/modules/pwa/src/backend/services/push-audit-state.js';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';

/**
 * Settings writes invalidate the cache via a fire-and-forget EventBus handler
 * (`emit` does not await). Yield long enough for the async invalidation +
 * (in the order-trigger test) the push event subscriber to run.
 */
const settleEvents = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

/**
 * Contract + integration coverage for the PWA module (feature 046):
 *   - admin config GET/PUT + VAPID generate (T013)
 *   - storefront public config + push gating (T022)
 *   - subscription register/revoke (T032)
 *   - admin send → queued deliveries (T034)
 *   - delivery processor idempotency + dead-sub pruning (T035)
 *   - order-status auto-trigger creates a message (T036)
 */
describe('PWA module — admin + storefront', () => {
  let h: BackendServerHandle;
  const adminCookie = { b2b_session: 'stub-admin-session' };
  const channelHeader = { 'x-sales-channel': 'default' };

  let originalSecretKey: string | undefined;

  beforeAll(async () => {
    // Writing the VAPID private key (a `secret` setting) needs the encryption
    // key set BEFORE the settings module is constructed (composition time).
    originalSecretKey = process.env['SETTINGS_SECRET_ENCRYPTION_KEY'];
    process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] =
      originalSecretKey ?? randomBytes(32).toString('base64');
    h = await setupBackendServer();
    // Feature 154 — the other-organisation buyer shops only if its Organization
    // exists and is assigned the store; seeded before any request so no empty
    // permitted-channel set is cached for it.
    await seedOtherTestOrganization(h.em());
  });
  afterAll(async () => {
    await teardownBackendServer(h);
    if (originalSecretKey === undefined) delete process.env['SETTINGS_SECRET_ENCRYPTION_KEY'];
    else process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] = originalSecretKey;
  });

  // Reset PWA settings to defaults between tests (global scope).
  beforeEach(async () => {
    const actor = { actorAdminUserId: null };
    for (const code of [
      PWA_SETTING_CODES.PUSH_ENABLED,
      PWA_SETTING_CODES.CACHING_ENABLED,
    ]) {
      await h.settings.adminService.setValueForAllChannels(code, false, null, actor);
    }
    await h.settings.adminService.setValueForAllChannels(PWA_SETTING_CODES.VAPID_PUBLIC_KEY, '', null, actor);
    await h.settings.adminService.setValueForAllChannels(PWA_SETTING_CODES.VAPID_PRIVATE_KEY, '', null, actor);
    // The two status push category switches, at their shipped default (on).
    for (const code of [
      PWA_SETTING_CODES.PUSH_ORDER_STATUS_ENABLED,
      PWA_SETTING_CODES.PUSH_QUOTE_STATUS_ENABLED,
    ]) {
      await h.settings.adminService.setValueForAllChannels(code, true, null, actor);
    }
    await settleEvents();
  });

  /** Enable push (+ a public VAPID key) globally and wait for cache invalidation. */
  async function enablePush(): Promise<void> {
    const actor = { actorAdminUserId: null };
    await h.settings.adminService.setValueForAllChannels(PWA_SETTING_CODES.PUSH_ENABLED, true, null, actor);
    await h.settings.adminService.setValueForAllChannels(PWA_SETTING_CODES.VAPID_PUBLIC_KEY, 'BPUB', null, actor);
    await settleEvents();
  }

  // ---- T013 admin config ----
  it('admin reads config, generates VAPID, and writes values', async () => {
    const get1 = await h.app.inject({ method: 'GET', url: '/api/v1/admin/pwa/config', cookies: adminCookie });
    expect(get1.statusCode).toBe(200);
    expect(get1.json()).toMatchObject({ appName: expect.any(String), vapidPrivateKeyIsSet: false });

    const gen = await h.app.inject({ method: 'POST', url: '/api/v1/admin/pwa/vapid/generate', cookies: adminCookie });
    expect(gen.statusCode).toBe(200);
    expect(gen.json().publicKey).toBeTruthy();

    const put = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/pwa/config',
      cookies: adminCookie,
      payload: { appName: 'Acme Store', pushEnabled: true },
    });
    expect(put.statusCode).toBe(200);

    const get2 = await h.app.inject({ method: 'GET', url: '/api/v1/admin/pwa/config', cookies: adminCookie });
    expect(get2.json()).toMatchObject({
      appName: 'Acme Store',
      pushEnabled: true,
      vapidPrivateKeyIsSet: true,
    });
  });

  it('writes a per-channel override and resets it back to global', async () => {
    const channelId = (await h.salesChannels.resolver.getSystemDefault()).id;

    // Establish a distinct global value first.
    const putGlobal = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/pwa/config',
      cookies: adminCookie,
      payload: { appName: 'Global Store' },
    });
    expect(putGlobal.statusCode).toBe(200);

    // A per-channel override wins for that channel's scope.
    const putChannel = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/pwa/config',
      cookies: adminCookie,
      payload: { salesChannelId: channelId, appName: 'Channel Store' },
    });
    expect(putChannel.statusCode).toBe(200);
    await settleEvents();

    const getOverride = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/pwa/config?salesChannelId=${channelId}`,
      cookies: adminCookie,
    });
    expect(getOverride.json().appName).toBe('Channel Store');

    // Reset clears the override; the channel inherits the global value again.
    const reset = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/pwa/config/reset',
      cookies: adminCookie,
      payload: { salesChannelId: channelId },
    });
    expect(reset.statusCode).toBe(200);
    await settleEvents();

    const getAfter = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/pwa/config?salesChannelId=${channelId}`,
      cookies: adminCookie,
    });
    expect(getAfter.json().appName).toBe('Global Store');
  });

  // ---- specs/149-pwa-order-status-push/ T017 — status push category switches ----
  // Issue #3849 — *Global* used to be read through the system default channel.
  describe('the global scope and the default channel', () => {
    const configOf = async (query = ''): Promise<PwaAdminConfig> => {
      const r = await h.app.inject({ method: 'GET', url: `/api/v1/admin/pwa/config${query}`, cookies: adminCookie });
      expect(r.statusCode).toBe(200);
      return PwaAdminConfigSchema.parse(r.json());
    };
    const save = async (payload: Record<string, unknown>): Promise<void> => {
      const r = await h.app.inject({ method: 'PUT', url: '/api/v1/admin/pwa/config', cookies: adminCookie, payload });
      expect(r.statusCode).toBe(200);
      await settleEvents();
    };
    const defaultChannelId = async (): Promise<string> =>
      (await h.salesChannels.resolver.getSystemDefault()).id;

    it('answers and stores the global values, and leaves the channel its own', async () => {
      const channelId = await defaultChannelId();
      await save({ appName: 'Global name', shortName: 'Global' });
      expect((await configOf()).channelsWithOwnValues).toEqual([]);

      await save({ salesChannelId: channelId, appName: 'Channel name' });
      const global = await configOf();
      expect(global.appName).toBe('Global name');
      expect(global.channelsWithOwnValues).toEqual([channelId]);

      await save({ appName: global.appName, shortName: 'New short' });
      expect(await configOf()).toMatchObject({ appName: 'Global name', shortName: 'New short' });
      expect(await configOf(`?salesChannelId=${channelId}`)).toMatchObject({
        appName: 'Channel name',
        shortName: 'New short',
        channelsWithOwnValues: [channelId],
      });

      const reset = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/pwa/config/reset',
        cookies: adminCookie,
        payload: { salesChannelId: channelId },
      });
      expect(reset.statusCode).toBe(200);
      await settleEvents();
      expect(await configOf(`?salesChannelId=${channelId}`)).toMatchObject({
        appName: 'Global name',
        channelsWithOwnValues: [],
      });
    });

    it('counts the subscribed devices of every channel under the global scope', async () => {
      const stats = async (query = ''): Promise<{ active: number }> =>
        (await h.app.inject({ method: 'GET', url: `/api/v1/admin/pwa/subscriptions${query}`, cookies: adminCookie })).json();
      const defaultId = await defaultChannelId();
      const before = { all: await stats(), standard: await stats(`?salesChannelId=${defaultId}`) };

      const em = h.em();
      const now = new Date();
      em.persist(
        em.create(PushSubscription, {
          endpoint: `https://push.example/${randomUUID()}`,
          p256dh: 'key',
          auth: 'auth',
          salesChannelId: randomUUID(),
          provider: 'web_push',
          status: 'active',
          createdAt: now,
          lastSeenAt: now,
        }),
      );
      await em.flush();

      expect((await stats()).active).toBe(before.all.active + 1);
      expect((await stats(`?salesChannelId=${defaultId}`)).active).toBe(before.standard.active);
    });
  });

  it('reads both category switches, default on, for the global and a channel scope', async () => {
    const channelId = (await h.salesChannels.resolver.getSystemDefault()).id;
    for (const url of ['/api/v1/admin/pwa/config', `/api/v1/admin/pwa/config?salesChannelId=${channelId}`]) {
      const r = await h.app.inject({ method: 'GET', url, cookies: adminCookie });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ orderStatusPushEnabled: true, quoteStatusPushEnabled: true });
    }
  });

  it('writes each switch globally and per channel through the audited settings path, and resets it', async () => {
    // A channel other than the system default: an unscoped GET reads the
    // system default's effective values, so an override on it would shadow
    // the global value this case also asserts.
    const channelId = (
      (await h.em().getConnection().execute(
        `select id from sales_channels where system_default = false order by code limit 1`,
      )) as Array<{ id: string }>
    )[0]!.id;
    const auditCount = async (): Promise<number> => {
      const rows = (await h.em().getConnection().execute(
        `select count(*)::int as n from audit_log_entries
          where action in ('setting.global_value_set', 'setting.value_set')
            and state_after->>'settingCode' in (?, ?)`,
        [PWA_SETTING_CODES.PUSH_ORDER_STATUS_ENABLED, PWA_SETTING_CODES.PUSH_QUOTE_STATUS_ENABLED],
      )) as Array<{ n: number }>;
      return rows[0]!.n;
    };
    const auditedBefore = await auditCount();

    const putGlobal = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/pwa/config',
      cookies: adminCookie,
      payload: { orderStatusPushEnabled: false },
    });
    expect(putGlobal.statusCode).toBe(200);
    expect(putGlobal.json()).toEqual({ updated: 1 });

    const putChannel = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/pwa/config',
      cookies: adminCookie,
      payload: { salesChannelId: channelId, orderStatusPushEnabled: true, quoteStatusPushEnabled: false },
    });
    expect(putChannel.statusCode).toBe(200);
    expect(putChannel.json()).toEqual({ updated: 2 });
    await settleEvents();

    const global = await h.app.inject({ method: 'GET', url: '/api/v1/admin/pwa/config', cookies: adminCookie });
    expect(global.json()).toMatchObject({ orderStatusPushEnabled: false, quoteStatusPushEnabled: true });
    const scoped = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/pwa/config?salesChannelId=${channelId}`,
      cookies: adminCookie,
    });
    expect(scoped.json()).toMatchObject({ orderStatusPushEnabled: true, quoteStatusPushEnabled: false });
    expect(await auditCount()).toBeGreaterThan(auditedBefore);

    // The per-channel reset iterates every pwa setting code, these two included.
    const reset = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/pwa/config/reset',
      cookies: adminCookie,
      payload: { salesChannelId: channelId },
    });
    expect(reset.statusCode).toBe(200);
    await settleEvents();
    const afterReset = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/pwa/config?salesChannelId=${channelId}`,
      cookies: adminCookie,
    });
    expect(afterReset.json()).toMatchObject({ orderStatusPushEnabled: false, quoteStatusPushEnabled: true });
  });

  it('refuses a non-boolean switch value', async () => {
    const r = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/pwa/config',
      cookies: adminCookie,
      payload: { orderStatusPushEnabled: 'off' },
    });
    expect(r.statusCode).toBe(400);
  });

  it('rejects an unauthenticated admin config read', async () => {
    const r = await h.app.inject({ method: 'GET', url: '/api/v1/admin/pwa/config' });
    expect(r.statusCode).toBe(401);
  });

  // ---- T022 storefront config ----
  it('serves storefront config; pushEnabled gated on a public VAPID key', async () => {
    // push enabled but no key → pushEnabled false to the client.
    await h.settings.adminService.setValueForAllChannels(PWA_SETTING_CODES.PUSH_ENABLED, true, null, { actorAdminUserId: null });
    await settleEvents();
    const r1 = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/pwa/config', headers: channelHeader });
    expect(r1.statusCode).toBe(200);
    const cfg1 = PwaPublicConfigSchema.parse(r1.json());
    expect(cfg1.pushEnabled).toBe(false);
    expect(cfg1.vapidPublicKey).toBe('');

    await h.settings.adminService.setValueForAllChannels(PWA_SETTING_CODES.VAPID_PUBLIC_KEY, 'BPUB', null, { actorAdminUserId: null });
    await settleEvents();
    const r2 = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/pwa/config', headers: channelHeader });
    const cfg2 = PwaPublicConfigSchema.parse(r2.json());
    expect(cfg2.pushEnabled).toBe(true);
    expect(cfg2.vapidPublicKey).toBe('BPUB');
  });

  // ---- specs/149-pwa-order-status-push/ T026 — customer push preferences ----
  describe('customer push preferences', () => {
    const customer = { b2b_session: 'stub-customer-session' };
    const otherCustomer = { b2b_session: 'stub-customer-session-rfq' };

    // A stored opt-out would silently skip the order-trigger case further down.
    const clear = async (): Promise<void> => {
      await h
        .em()
        .getConnection()
        .execute(
          `delete from push_notification_preferences where customer_account_id in (?, ?)`,
          [TEST_CUSTOMER_ID, TEST_CUSTOMER_RFQ_ID],
        );
    };
    beforeEach(clear);
    afterAll(clear);

    it('answers both on for a customer who never chose, and writes nothing', async () => {
      const r = await h.app.inject({
        method: 'GET',
        url: '/api/v1/storefront/pwa/preferences',
        cookies: customer,
        headers: channelHeader,
      });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual({ data: { orderStatus: true, quoteStatus: true } });
      const rows = (await h.em().getConnection().execute(
        `select count(*)::int as n from push_notification_preferences where customer_account_id = ?`,
        [TEST_CUSTOMER_ID],
      )) as Array<{ n: number }>;
      expect(rows[0]!.n).toBe(0);
    });

    it('saves a partial change, answers the full shape, and audits it with the customer as actor', async () => {
      const put = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/storefront/pwa/preferences',
        cookies: customer,
        headers: channelHeader,
        payload: { quoteStatus: false },
      });
      expect(put.statusCode, put.body).toBe(200);
      expect(put.json()).toEqual({ data: { orderStatus: true, quoteStatus: false } });

      const get = await h.app.inject({
        method: 'GET',
        url: '/api/v1/storefront/pwa/preferences',
        cookies: customer,
        headers: channelHeader,
      });
      expect(get.json()).toEqual({ data: { orderStatus: true, quoteStatus: false } });

      const stored = (await h.em().getConnection().execute(
        `select id, organization_id, order_status_enabled, quote_status_enabled
           from push_notification_preferences where customer_account_id = ?`,
        [TEST_CUSTOMER_ID],
      )) as Array<{
        id: string;
        organization_id: string;
        order_status_enabled: boolean;
        quote_status_enabled: boolean;
      }>;
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        organization_id: TEST_ORGANIZATION_ID,
        order_status_enabled: true,
        quote_status_enabled: false,
      });

      const audit = (await h.em().getConnection().execute(
        `select actor_admin_user_id, object_type, state_before, state_after
           from audit_log_entries where action = 'pwa.push_preference.update' and object_id = ?`,
        [stored[0]!.id],
      )) as Array<{
        actor_admin_user_id: string | null;
        object_type: string;
        state_before: unknown;
        state_after: unknown;
      }>;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actor_admin_user_id: null,
        object_type: 'push_notification_preference',
        state_before: null,
        state_after: { orderStatus: true, quoteStatus: false },
      });
      // #470 — names and switches, never the account or the Organization the preference is theirs.
      const entries = audit.map((row) => ({
        stateBefore: row.state_before as Record<string, unknown> | null,
        stateAfter: row.state_after as Record<string, unknown> | null,
      }));
      expectNoAuditValues(entries, [TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID]);
      for (const key of entries.flatMap((entry) => [...Object.keys(entry.stateBefore ?? {}), ...Object.keys(entry.stateAfter ?? {})])) {
        expect(PWA_AUDIT_KEYS.has(key), key).toBe(true);
      }
    });

    it.each([
      ['an empty body', {}],
      ['an unknown key', { orderStatus: true, email: false }],
      ['a non-boolean', { orderStatus: 'false' }],
    ])('refuses %s with 400', async (_label, payload) => {
      const r = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/storefront/pwa/preferences',
        cookies: customer,
        headers: channelHeader,
        payload,
      });
      expect(r.statusCode).toBe(400);
    });

    it('refuses an anonymous caller with 401', async () => {
      const get = await h.app.inject({
        method: 'GET',
        url: '/api/v1/storefront/pwa/preferences',
        headers: channelHeader,
      });
      expect(get.statusCode).toBe(401);
      const put = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/storefront/pwa/preferences',
        headers: channelHeader,
        payload: { orderStatus: false },
      });
      expect(put.statusCode).toBe(401);
    });

    it('keeps one customer’s choice from another', async () => {
      await h.app.inject({
        method: 'PUT',
        url: '/api/v1/storefront/pwa/preferences',
        cookies: customer,
        headers: channelHeader,
        payload: { orderStatus: false, quoteStatus: false },
      });
      const other = await h.app.inject({
        method: 'GET',
        url: '/api/v1/storefront/pwa/preferences',
        cookies: otherCustomer,
        headers: channelHeader,
      });
      expect(other.json()).toEqual({ data: { orderStatus: true, quoteStatus: true } });

      // The other customer's write changes their own row, never this one.
      await h.app.inject({
        method: 'PUT',
        url: '/api/v1/storefront/pwa/preferences',
        cookies: otherCustomer,
        headers: channelHeader,
        payload: { orderStatus: true },
      });
      const mine = await h.app.inject({
        method: 'GET',
        url: '/api/v1/storefront/pwa/preferences',
        cookies: customer,
        headers: channelHeader,
      });
      expect(mine.json()).toEqual({ data: { orderStatus: false, quoteStatus: false } });
    });
  });

  // ---- specs/149-pwa-order-status-push/ T026 — effective flags on the public config ----
  it('tells the storefront which categories are offered on the channel', async () => {
    const read = async () =>
      PwaPublicConfigSchema.parse(
        (
          await h.app.inject({
            method: 'GET',
            url: '/api/v1/storefront/pwa/config',
            headers: channelHeader,
          })
        ).json(),
      );

    // Push off ⇒ neither offered.
    let cfg = await read();
    expect(cfg).toMatchObject({ orderStatusPushEnabled: false, quoteStatusPushEnabled: false });

    await enablePush();
    cfg = await read();
    expect(cfg).toMatchObject({ orderStatusPushEnabled: true, quoteStatusPushEnabled: true });

    await h.settings.adminService.setValueForAllChannels(
      PWA_SETTING_CODES.PUSH_QUOTE_STATUS_ENABLED,
      false,
      null,
      { actorAdminUserId: null },
    );
    await settleEvents();
    cfg = await read();
    expect(cfg).toMatchObject({ orderStatusPushEnabled: true, quoteStatusPushEnabled: false });

    await h.settings.adminService.setValueForAllChannels(
      PWA_SETTING_CODES.PUSH_QUOTE_STATUS_ENABLED,
      true,
      null,
      { actorAdminUserId: null },
    );
    await settleEvents();
    await withModuleOff('quote_requests', 'deactivated', async () => {
      const off = await read();
      expect(off).toMatchObject({ orderStatusPushEnabled: true, quoteStatusPushEnabled: false });
    });
  });

  // ---- T032 subscriptions ----
  it('subscribe is 403 when push disabled, 201 when enabled, and revoke is 204', async () => {
    const sub = {
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
      keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
    };

    const denied = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      payload: sub,
    });
    expect(denied.statusCode).toBe(403);

    await enablePush();

    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      payload: sub,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().status).toBe('active');

    // Re-subscribe is idempotent → 200.
    const again = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      payload: sub,
    });
    expect(again.statusCode).toBe(200);

    const revoked = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      payload: sub,
    });
    expect(revoked.statusCode).toBe(204);
    expect(await subscriptionCount(sub.endpoint)).toBe(0);
  });

  // ---- Only the subscriber may revoke ----

  const subscriptionCount = async (endpoint: string): Promise<number> => {
    const rows = (await h.em().getConnection().execute(
      `select id from push_subscriptions where endpoint = ?`,
      [endpoint],
    )) as unknown[];
    return rows.length;
  };

  const revoke = async (
    payload: Record<string, unknown>,
    session?: string,
  ): Promise<number> => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      ...(session ? { cookies: { b2b_session: session } } : {}),
      payload,
    });
    return res.statusCode;
  };

  it('keeps an anonymous subscription unless the request carries its keys', async () => {
    await enablePush();
    const endpoint = `https://fcm.googleapis.com/fcm/send/anon-${randomUUID()}`;
    const keys = { p256dh: 'device-p256dh', auth: 'device-auth' };
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      payload: { endpoint, keys },
    });
    expect(created.statusCode).toBe(201);

    // Every refusal answers exactly as "nothing to delete" does.
    expect(await revoke({ endpoint })).toBe(204);
    expect(await revoke({ endpoint }, 'stub-customer-session')).toBe(204);
    expect(await revoke({ endpoint, keys: { ...keys, auth: 'wrong' } })).toBe(204);
    expect(await revoke({ endpoint, keys: { ...keys, p256dh: 'wrong' } })).toBe(204);
    expect(await subscriptionCount(endpoint)).toBe(1);

    expect(await revoke({ endpoint, keys })).toBe(204);
    expect(await subscriptionCount(endpoint)).toBe(0);
  });

  it('keeps a customer subscription unless that customer is signed in', async () => {
    await enablePush();
    const endpoint = `https://fcm.googleapis.com/fcm/send/mine-${randomUUID()}`;
    const keys = { p256dh: 'device-p256dh', auth: 'device-auth' };
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { endpoint, keys },
    });
    expect(created.statusCode).toBe(201);

    const wrong = { p256dh: 'other-p256dh', auth: 'other-auth' };
    expect(await revoke({ endpoint })).toBe(204);
    expect(await revoke({ endpoint, keys: wrong })).toBe(204);
    expect(await revoke({ endpoint }, 'stub-customer-session-other-org')).toBe(204);
    expect(await revoke({ endpoint, keys: wrong }, 'stub-customer-session-other-org')).toBe(204);
    expect(await subscriptionCount(endpoint)).toBe(1);

    // The owner needs no keys.
    expect(await revoke({ endpoint }, 'stub-customer-session')).toBe(204);
    expect(await subscriptionCount(endpoint)).toBe(0);
  });

  it('removes a customer subscription for the signed-out browser that holds its keys', async () => {
    await enablePush();
    const endpoint = `https://fcm.googleapis.com/fcm/send/signed-out-${randomUUID()}`;
    const keys = { p256dh: 'device-p256dh', auth: 'device-auth' };
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { endpoint, keys },
    });
    expect(created.statusCode).toBe(201);

    expect(await revoke({ endpoint, keys })).toBe(204);
    expect(await subscriptionCount(endpoint)).toBe(0);
  });

  // ---- Feature 087 Group B / D-187: the attribution the row carries ----

  /**
   * The organisation is derived from the **row's own account**, never from the
   * ambient request context, and it is written in the same statement as the
   * account.
   *
   * `push_subscriptions_organization_attribution_chk` is what would catch a
   * forgotten stamp on the create — the insert simply fails — so this case is
   * not only about the constraint. It asserts the value is the **owning
   * account's** organisation and not some other one the request happened to
   * know about, which no constraint can express.
   */
  it('stamps the owning account organisation on an owned subscription', async () => {
    await enablePush();
    const endpoint = `https://fcm.googleapis.com/fcm/send/owned-${randomUUID()}`;

    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { endpoint, keys: { p256dh: 'p', auth: 'a' } },
    });
    expect(created.statusCode).toBe(201);

    const rows = (await h.em().getConnection().execute(
      `select customer_account_id, organization_id from push_subscriptions where endpoint = ?`,
      [endpoint],
    )) as Array<{ customer_account_id: string | null; organization_id: string | null }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.customer_account_id).toBe(TEST_CUSTOMER_ID);
    expect(rows[0]!.organization_id).toBe(TEST_ORGANIZATION_ID);
  });

  /**
   * The shape the `CHECK` deliberately does **not** catch, asserted here
   * instead (D-187, and the Q2 the ruling answers).
   *
   * The constraint is an **implication** —
   * `customer_account_id is null or organization_id is not null` — so it says
   * nothing at all about a row with no account. That was a decision rather
   * than an oversight: the equivalence would close this shape and would, in
   * closing it, write R-6's answer ("who does an ownerless row belong to?")
   * into the schema while R-6 is open.
   *
   * `push_subscriptions` is the one table in Group B that can reach the shape,
   * because its write is an upsert on `endpoint` and the same device can be
   * re-subscribed by a browser nobody is signed in to. Left uncorrected, the
   * row would keep the organisation of whoever last signed in on that device
   * and would go on being listed to that organisation's representative — a
   * disclosure, small and real. `PushSubscriptionService` writes both columns
   * from one resolved owner, so the account and the organisation move
   * together; this is the end-to-end proof of that, and it is the only thing
   * in the platform that holds the invariant on this side.
   */
  it('clears the account and the organisation together, and only for the browser holding the keys', async () => {
    await enablePush();
    const endpoint = `https://fcm.googleapis.com/fcm/send/deassociate-${randomUUID()}`;
    const attribution = async (): Promise<{
      customer_account_id: string | null;
      organization_id: string | null;
    }> => {
      const rows = (await h.em().getConnection().execute(
        `select customer_account_id, organization_id from push_subscriptions where endpoint = ?`,
        [endpoint],
      )) as Array<{ customer_account_id: string | null; organization_id: string | null }>;
      expect(rows).toHaveLength(1);
      return rows[0]!;
    };

    const owned = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { endpoint, keys: { p256dh: 'p', auth: 'a' } },
    });
    expect(owned.statusCode).toBe(201);
    expect(await attribution()).toEqual({
      customer_account_id: TEST_CUSTOMER_ID,
      organization_id: TEST_ORGANIZATION_ID,
    });

    // The same endpoint, nobody signed in, keys that are not the row's: answered
    // like a fresh subscribe, and nothing changes.
    const anonymous = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      payload: { endpoint, keys: { p256dh: 'p2', auth: 'a2' } },
    });
    expect(anonymous.statusCode).toBe(201);
    expect(await attribution()).toEqual({
      customer_account_id: TEST_CUSTOMER_ID,
      organization_id: TEST_ORGANIZATION_ID,
    });

    // The same device, nobody signed in: the browser holds the row's keys, so
    // this is the *same row*, and it stops belonging to the account — the
    // organisation going with it.
    const signedOut = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      payload: { endpoint, keys: { p256dh: 'p', auth: 'a' } },
    });
    expect(signedOut.statusCode).toBe(200);
    expect(await attribution()).toEqual({
      customer_account_id: null,
      organization_id: null,
    });
  });

  // ---- Only the subscriber may re-subscribe an existing endpoint ----

  const subscribe = async (
    payload: Record<string, unknown>,
    session?: string,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/storefront/pwa/subscriptions',
      headers: channelHeader,
      ...(session ? { cookies: { b2b_session: session } } : {}),
      payload,
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };

  const storedRow = async (
    endpoint: string,
  ): Promise<{ customer_account_id: string | null; p256dh: string; auth: string }> => {
    const rows = (await h.em().getConnection().execute(
      `select customer_account_id, p256dh, auth from push_subscriptions where endpoint = ?`,
      [endpoint],
    )) as Array<{ customer_account_id: string | null; p256dh: string; auth: string }>;
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  it('does not let another party take over a customer subscription', async () => {
    await enablePush();
    const endpoint = `https://fcm.googleapis.com/fcm/send/takeover-${randomUUID()}`;
    const keys = { p256dh: 'device-p256dh', auth: 'device-auth' };
    const other = { p256dh: 'other-p256dh', auth: 'other-auth' };
    const fresh = await subscribe({ endpoint, keys }, 'stub-customer-session');
    expect(fresh.status).toBe(201);
    const owned = { customer_account_id: TEST_CUSTOMER_ID, ...keys };

    for (const session of [undefined, 'stub-customer-session-other-org']) {
      // Answered exactly as a first subscribe is, and nothing changes.
      const attempt = await subscribe({ endpoint, keys: other }, session);
      expect(attempt.status).toBe(201);
      expect(Object.keys(attempt.body).sort()).toEqual(Object.keys(fresh.body).sort());
      expect(attempt.body['status']).toBe('active');
      expect(attempt.body['id']).not.toBe(fresh.body['id']);
      expect(await storedRow(endpoint)).toEqual(owned);

      expect(await revoke({ endpoint, keys: other }, session)).toBe(204);
      expect(await storedRow(endpoint)).toEqual(owned);
    }

  });

  it('does not let another party take over an anonymous subscription', async () => {
    await enablePush();
    const endpoint = `https://fcm.googleapis.com/fcm/send/anon-takeover-${randomUUID()}`;
    const keys = { p256dh: 'device-p256dh', auth: 'device-auth' };
    const other = { p256dh: 'other-p256dh', auth: 'other-auth' };
    expect((await subscribe({ endpoint, keys })).status).toBe(201);
    const anonymous = { customer_account_id: null, ...keys };

    // Unknown keys — a different party, or a browser whose keys were rotated —
    // are answered as accepted and change nothing, signed in or not.
    expect((await subscribe({ endpoint, keys: other })).status).toBe(201);
    expect((await subscribe({ endpoint, keys: other }, 'stub-customer-session')).status).toBe(201);
    expect(await storedRow(endpoint)).toEqual(anonymous);
    expect(await revoke({ endpoint, keys: other })).toBe(204);
    expect(await storedRow(endpoint)).toEqual(anonymous);
  });

  it('re-points a customer subscription to the next customer on the same browser', async () => {
    await enablePush();
    // The other-organisation stub session has no account row of its own.
    const OTHER_CUSTOMER_ID = '00000000-0000-4000-8000-0000000000a7';
    const patch = (fields: Record<string, string | null>): string => JSON.stringify(fields);
    await seedOtherTestOrganization(h.em());
    await h.em().getConnection().execute(
      `insert into customer_accounts
         select (jsonb_populate_record(null::customer_accounts, to_jsonb(c) || ?::jsonb)).*
           from customer_accounts c where c.id = ?
       on conflict do nothing`,
      [
        patch({
          id: OTHER_CUSTOMER_ID,
          organization_id: OTHER_TEST_ORGANIZATION_ID,
          email: `other-${randomUUID()}@example.com`,
          // The copied role belongs to the first Organization, and an account
          // holds a role of its own (`specs/170-organization-roles/`, a composite
          // foreign key). Left null, the insert trigger assigns the other
          // Organization's Member role.
          organization_role_id: null,
        }),
        TEST_CUSTOMER_ID,
      ],
    );

    const endpoint = `https://fcm.googleapis.com/fcm/send/handover-${randomUUID()}`;
    const keys = { p256dh: 'device-p256dh', auth: 'device-auth' };
    const fresh = await subscribe({ endpoint, keys }, 'stub-customer-session');
    expect(fresh.status).toBe(201);

    const next = await subscribe({ endpoint, keys }, 'stub-customer-session-other-org');
    expect(next.status).toBe(200);
    expect(next.body['id']).toBe(fresh.body['id']);
    const rows = (await h.em().getConnection().execute(
      `select customer_account_id, organization_id from push_subscriptions where endpoint = ?`,
      [endpoint],
    )) as Array<{ customer_account_id: string | null; organization_id: string | null }>;
    expect(rows).toEqual([
      { customer_account_id: OTHER_CUSTOMER_ID, organization_id: OTHER_TEST_ORGANIZATION_ID },
    ]);
  });

  it('still re-subscribes, claims and re-keys for the party that proves ownership', async () => {
    await enablePush();
    const endpoint = `https://fcm.googleapis.com/fcm/send/legit-${randomUUID()}`;
    const keys = { p256dh: 'device-p256dh', auth: 'device-auth' };
    const fresh = await subscribe({ endpoint, keys });
    expect(fresh.status).toBe(201);

    // The same browser, unchanged keys.
    const again = await subscribe({ endpoint, keys });
    expect(again.status).toBe(200);
    expect(again.body['id']).toBe(fresh.body['id']);

    // A customer signs in on that browser: the keys it holds claim the row.
    const claimed = await subscribe({ endpoint, keys }, 'stub-customer-session');
    expect(claimed.status).toBe(200);
    expect(await storedRow(endpoint)).toEqual({ customer_account_id: TEST_CUSTOMER_ID, ...keys });

    // The push service rotated the keys: the owner's session carries the new ones.
    const rotated = { p256dh: 'rotated-p256dh', auth: 'rotated-auth' };
    const rekeyed = await subscribe({ endpoint, keys: rotated }, 'stub-customer-session');
    expect(rekeyed.status).toBe(200);
    expect(rekeyed.body['id']).toBe(fresh.body['id']);
    expect(await storedRow(endpoint)).toEqual({
      customer_account_id: TEST_CUSTOMER_ID,
      ...rotated,
    });
  });

  // ---- T034 admin send ----
  it('admin send queues one delivery per active subscriber (202)', async () => {
    const channelId = (await h.salesChannels.resolver.getSystemDefault()).id;
    await enablePush();

    await h.pwa.subscriptionService.register({
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
      keys: { p256dh: 'p', auth: 'a' },
      salesChannelId: channelId,
      customerAccountId: null,
    });

    const sent = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/pwa/messages',
      cookies: adminCookie,
      payload: {
        salesChannelId: channelId,
        title: 'Sale',
        body: 'Big discounts today',
        audience: { kind: 'all' },
      },
    });
    expect(sent.statusCode).toBe(202);
    expect(sent.json().queuedDeliveries).toBeGreaterThanOrEqual(1);
  });

  // ---- T035 delivery processor (idempotent + prune) ----
  it('delivery processor sends once and prunes a gone subscription', async () => {
    const channelId = (await h.salesChannels.resolver.getSystemDefault()).id;
    await enablePush();

    // A live sub (provider returns ok) and a dead sub (provider returns gone).
    const live = await h.pwa.subscriptionService.register({
      endpoint: `https://fcm.googleapis.com/fcm/send/live-${randomUUID()}`,
      keys: { p256dh: 'p', auth: 'a' },
      salesChannelId: channelId,
      customerAccountId: null,
    });
    const dead = await h.pwa.subscriptionService.register({
      endpoint: `https://fcm.googleapis.com/fcm/send/dead-${randomUUID()}`,
      keys: { p256dh: 'p', auth: 'a' },
      salesChannelId: channelId,
      customerAccountId: null,
    });

    // Register a fake provider so no real network call happens.
    const fake: PushProvider = {
      key: 'web_push',
      async isConfigured() {
        return true;
      },
      async send(sub): Promise<PushSendResult> {
        return sub.endpoint.includes('dead-') ? { ok: false, gone: true } : { ok: true };
      },
    };
    h.pwa.providerRegistry.register(fake);

    const { messageId } = await h.pwa.messageService.createAndEnqueue({
      salesChannelId: channelId,
      title: 'T',
      body: 'B',
      audience: { kind: 'all' },
      trigger: 'admin',
    });

    const process = makePushDeliveryProcessor({ emFactory: h.em, registry: h.pwa.providerRegistry });
    const em = h.em();
    const deliveries = await em.getConnection().execute(
      `select id, subscription_id from push_message_deliveries where message_id = ?`,
      [messageId],
    );
    for (const d of deliveries as Array<{ id: string }>) {
      await process({ data: { deliveryId: d.id } } as never);
      // Second run must be a no-op (idempotent) — should not throw.
      await process({ data: { deliveryId: d.id } } as never);
    }

    // Dead subscription pruned; live one survives.
    const liveStill = await h.em().getConnection().execute(
      `select count(*)::int as n from push_subscriptions where id = ?`,
      [live.id],
    );
    const deadGone = await h.em().getConnection().execute(
      `select count(*)::int as n from push_subscriptions where id = ?`,
      [dead.id],
    );
    expect((liveStill as Array<{ n: number }>)[0]!.n).toBe(1);
    expect((deadGone as Array<{ n: number }>)[0]!.n).toBe(0);
  });

  // ---- T036 order-status auto-trigger ----
  it('an order-status event creates exactly one push message (idempotent)', async () => {
    await enablePush();

    // Use the shared shipped-order fixture (placed by TEST_CUSTOMER_ID on channel c1).
    await seedShippedOrder(h.em());
    const orderChannelId = '00000000-0000-4000-8000-0000000000c1';
    const eventId = `evt-${randomUUID()}`;

    await h.pwa.subscriptionService.register({
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
      keys: { p256dh: 'p', auth: 'a' },
      salesChannelId: orderChannelId,
      customerAccountId: TEST_CUSTOMER_ID,
    });

    const payload = {
      eventId,
      occurredAt: new Date().toISOString(),
      orderId: RFQ_SHIPPED_ORDER_ID,
      organizationId: '00000000-0000-4000-8000-0000000000aa',
      salesChannelId: orderChannelId,
      from: 'pending',
      to: 'shipped',
      actor: { kind: 'admin' as const },
    };
    h.eventBus.emit('order.status_changed.v1' as never, payload as never);
    h.eventBus.emit('order.status_changed.v1' as never, payload as never); // duplicate → idempotent

    // The handler is async fire-and-forget; poll briefly.
    let count = 0;
    for (let i = 0; i < 20; i += 1) {
      const rows = await h.em().getConnection().execute(
        `select count(*)::int as n from push_messages where trigger = 'order_status' and source_event_id = ?`,
        [eventId],
      );
      count = (rows as Array<{ n: number }>)[0]!.n;
      if (count >= 1) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(count).toBe(1);
  });
});
