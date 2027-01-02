import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PRODUCT_REVIEWS_SETTING_CODES as CODES,
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE as PURPOSE,
  type CommunicationConsentPort,
  type TransactionalEmailSender,
  type TransactionalSendOutcome,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import {
  runProductReviewRequestsJob,
  type ProductReviewRequestsJobDeps,
} from '../../../../packages/modules/product_reviews/src/backend/workers/product-reviews-requests.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { clearConsentSender, setConsentSender } from '../../helpers/consent-sender.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import {
  PR_CHANNEL_A,
  PR_CHANNEL_B,
  channelIdOf,
  clearProductReviews,
  deletePurchases,
  insertPurchase,
  insertRequest,
  insertReview,
  insertUnlistedProduct,
  offerEnglishOnChannelA,
  readRows,
  resetReviewSettings,
  setReviewSetting,
  type ReviewAuthor,
} from '../../helpers/seed-product-reviews.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/215-product-reviews/` T096, T104 against Postgres, the real ports and the real template — from
 * an order's status to one e-mail, or to a request closed with its reason (FR-060 – FR-062, SC-012).
 */

const DAY = 24 * 60 * 60 * 1000;
const RUN = randomUUID().slice(0, 8);
const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
const SHOP = 'https://shop.requests.test';

describe('product_reviews — review requests', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let organizationId: string;
  let unlisted: string;
  const mailer = new InMemoryMailer();
  const accounts: string[] = [];
  const orders: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    await offerEnglishOnChannelA(h);
    channelId = await channelIdOf(h, PR_CHANNEL_A);
    organizationId = await seedCrmOrganization(h.em(), `product-reviews-requests-${RUN}`);
    unlisted = await insertUnlistedProduct(h);
    await setReviewSetting(h, 'sales_channels.storefront_url', `${SHOP}/`, [PR_CHANNEL_A]);
  }, 120_000);

  beforeEach(async () => {
    await setConsentSender(h, [PR_CHANNEL_A]);
  });

  afterEach(async () => {
    await clearConsentSender(h, [PR_CHANNEL_A, PR_CHANNEL_B]);
    await clearProductReviews(h);
    await deletePurchases(h, orders.splice(0));
    await resetReviewSettings(h);
    mailer.sent.length = 0;
  });

  afterAll(async () => {
    if (h) {
      await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/settings/sales_channels.storefront_url/values?salesChannelCodes=${PR_CHANNEL_A}`,
        cookies: { b2b_session: 'stub-admin-session' },
      });
      if (accounts.length > 0) {
        await readRows(h, `delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
      }
    }
    await teardownBackendServer(h);
  });

  const consents = () => h.container.resolve<CommunicationConsentPort>('communicationConsentPort');
  const inSystem = <T>(work: () => Promise<T>): Promise<T> => withSystemScope('product_reviews test: consents', work);

  async function customer(preferredLanguage: string | null = 'pl-PL'): Promise<ReviewAuthor> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${randomUUID()}@product-reviews-requests.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Requests',
      lastName: RUN,
      preferredLanguage,
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    return { customerAccountId: row.id, organizationId };
  }

  const consentOf = (who: ReviewAuthor, salesChannelId = channelId) => ({ customerAccountId: who.customerAccountId, purposeCode: PURPOSE, salesChannelId });
  const agree = (who: ReviewAuthor, salesChannelId = channelId) =>
    inSystem(async () => {
      const { wording } = await consents().state(who.customerAccountId, PURPOSE, { language: 'pl-PL', salesChannelId });
      await consents().grant({
        ...consentOf(who, salesChannelId),
        source: 'account',
        language: 'pl-PL',
        textHash: wording!.textHash,
      });
    });
  const withdraw = (who: ReviewAuthor) => inSystem(() => consents().withdraw(consentOf(who), 'account'));

  async function purchase(by: ReviewAuthor, productId = SEED_PRODUCT_101_ID): Promise<string> {
    const id = await insertPurchase(h, { ...by, salesChannelId: channelId, productId });
    orders.push(id);
    return id;
  }

  const switchOn = () => setReviewSetting(h, CODES.REQUESTS_ENABLED, true, [PR_CHANNEL_A]);
  const due = (who: ReviewAuthor, orderId: string, overrides: Record<string, unknown> = {}) =>
    insertRequest(h, { ...who, orderId, salesChannelId: channelId, overrides });
  const deps = () => h.container.resolve<ProductReviewRequestsJobDeps>('productReviewsRequestsDeps');
  const sweep = (now = new Date()) => runWithoutTenantContext(() => runProductReviewRequestsJob(deps(), now));
  const outcome = async (id: string) => {
    const [row] = await readRows(h, `select "status", "skip_reason", "sent_at" from "product_review_requests" where "id" = ?`, [id]);
    return [row!['status'], row!['skip_reason']];
  };
  const announce = (orderId: string, to = 'completed') =>
    h.eventBus.run(async () => {
      h.eventBus.emit(
        'order.status_changed.v1' as never,
        { eventId: randomUUID(), orderId, organizationId, salesChannelId: channelId, from: 'shipped', to } as never,
      );
    });
  const requestsOf = (orderId: string) => readRows(h, `select * from "product_review_requests" where "order_id" = ?`, [orderId]);
  const audited = async (from: Date) => {
    const entries = await Promise.all(
      ['product_review_request.schedule', 'product_review_request.close'].map((action) => h.auditLogService.query({ action })),
    );
    return entries.flat().filter((entry) => entry.actedAt >= from);
  };

  it('an order that reaches the status schedules one request, sent after the delay in the customer’s language', async () => {
    const from = new Date();
    await switchOn();
    const who = await customer();
    await agree(who);
    const orderId = await purchase(who);
    await announce(orderId);
    await announce(orderId);

    const [request, ...others] = await requestsOf(orderId);
    expect(others).toEqual([]);
    expect(request).toMatchObject({
      status: 'scheduled',
      customer_account_id: who.customerAccountId,
      organization_id: organizationId,
      sales_channel_id: channelId,
    });
    const dueAt = new Date(request!['due_at'] as string).getTime();
    expect(Math.abs(dueAt - from.getTime() - 7 * DAY)).toBeLessThan(60_000);

    await sweep();
    expect(mailer.sent).toEqual([]);

    await sweep(new Date(dueAt + 1000));
    expect(await outcome(request!['id'] as string)).toEqual(['sent', null]);
    expect(mailer.sent).toHaveLength(1);
    const [email] = mailer.sent;
    const [account] = await readRows(h, `select "email" from "customer_accounts" where "id" = ?`, [who.customerAccountId]);
    const [order] = await readRows(h, `select "business_id" from "orders" where "id" = ?`, [orderId]);
    const { token } = (await inSystem(() => consents().withdrawalToken(consentOf(who))))!;
    expect(email).toMatchObject({ to: account!['email'], messageId: request!['id'], kind: 'product_review_request', salesChannelId: channelId });
    expect(email!.subject).toContain('zamówienia');
    expect(email!.subject).toContain(order!['business_id']);
    // Both links carry the channel's storefront and the language's prefix, in the HTML and in the text.
    for (const part of [email!.html!, email!.text!]) {
      expect(part).toMatch(new RegExp(`${SHOP}/pl/p/[^"\\s]+#reviews`));
      expect(part).toContain(`${SHOP}/pl/consent/withdraw/link?token=${token}`);
    }
    // Issue #3029 — the mail program's own button: the same token, at the address that withdraws on a POST.
    expect(email!.listUnsubscribe).toEqual({ url: `${SHOP}/pl/consent/withdraw/one-click?token=${token}` });

    await sweep(new Date(dueAt + 2000));
    expect(mailer.sent).toHaveLength(1);

    const entries = await audited(from);
    expect(entries.map((entry) => entry.action)).toEqual(['product_review_request.schedule', 'product_review_request.close']);
    expectNoAuditValues(entries as never, [who.customerAccountId, organizationId, orderId, account!['email'] as string, token]);
  });

  it.each(['on', ...AXES] as const)(
    'the address of the mail program’s unsubscribe button withdraws that consent on that channel and nothing else (module %s)',
    async (state) => {
      const other = await channelIdOf(h, PR_CHANNEL_B);
      await setConsentSender(h, [PR_CHANNEL_B]);
      await switchOn();
      const [who, neighbour] = [await customer(), await customer()];
      for (const one of [who, neighbour]) {
        await agree(one);
        await agree(one, other);
      }
      await due(who, await purchase(who));
      await sweep();
      const url = new URL(mailer.sent[0]!.listUnsubscribe!.url);
      const token = url.searchParams.get('token')!;
      // What the storefront's one-click address hands on: the token, and no session.
      const withdrawWith = (sent: string) =>
        h.app.inject({ method: 'POST', url: '/api/v1/communication-consents/withdraw', payload: { token: sent } });
      const active = async () =>
        Promise.all(
          [channelId, other].map(async (salesChannelId) =>
            [...(await inSystem(() => consents().activeAmong([who.customerAccountId, neighbour.customerAccountId], PURPOSE, salesChannelId)))].sort(),
          ),
        );
      const all = [who.customerAccountId, neighbour.customerAccountId].sort();

      const work = async () => {
        const altered = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
        expect((await withdrawWith(altered)).statusCode).toBe(422);
        expect(await active()).toEqual([all, all]);

        const res = await withdrawWith(token);
        expect(res.statusCode).toBe(204);
        expect(await active()).toEqual([[neighbour.customerAccountId], all]);
      };
      if (state === 'on') await work();
      else await withModuleOff('product_reviews', state, work);
      const [row] = await readRows(
        h,
        `select "withdrawal_source" from "customer_communication_consents" where "customer_account_id" = ? and "sales_channel_id" = ?`,
        [who.customerAccountId, channelId],
      );
      expect(row!['withdrawal_source']).toBe('email_link');
    },
  );

  it('a repeated one-click POST answers as the first; once the consent is given again, its old token answers as any dead link', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    await due(who, await purchase(who));
    await sweep();
    const token = new URL(mailer.sent[0]!.listUnsubscribe!.url).searchParams.get('token')!;
    const post = (url: string, sent: string) => h.app.inject({ method: 'POST', url, payload: { token: sent } });
    const isActive = async () => (await inSystem(() => consents().activeAmong([who.customerAccountId], PURPOSE, channelId))).size === 1;

    expect((await post('/api/v1/communication-consents/withdraw', token)).statusCode).toBe(204);
    expect((await post('/api/v1/communication-consents/withdraw', token)).statusCode).toBe(204);
    expect(await isActive()).toBe(false);

    await agree(who);
    const altered = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
    const answers = await Promise.all([
      post('/api/v1/communication-consents/withdraw', token),
      post('/api/v1/communication-consents/withdraw/check', token),
      post('/api/v1/communication-consents/withdraw', altered),
    ]);
    // The withdrawal, the body link's check and a token that was never valid say the same, and no more;
    // only the request's own id differs.
    const said = answers.map((res) => {
      const { requestId: _own, ...error } = (res.json() as { error: Record<string, unknown> }).error;
      return [res.statusCode, error];
    });
    expect(said).toEqual(Array(3).fill(said[0]));
    expect(answers[0]!.statusCode).toBe(422);
    expect(await isActive()).toBe(true);
  });

  it('another language gets that language’s e-mail', async () => {
    await switchOn();
    const who = await customer('en-GB');
    await agree(who);
    await due(who, await purchase(who));
    await sweep();
    expect(mailer.sent[0]!.subject).toContain('order');
    expect(mailer.sent[0]!.html).toContain(`${SHOP}/en/consent/withdraw/link?token=`);
  });

  it('a consent given in one shop sends nothing from another', async () => {
    const other = await channelIdOf(h, PR_CHANNEL_B);
    await setConsentSender(h, [PR_CHANNEL_B]);
    await setReviewSetting(h, CODES.REQUESTS_ENABLED, true, [PR_CHANNEL_A, PR_CHANNEL_B]);
    const who = await customer();
    await agree(who, other);
    const id = await due(who, await purchase(who));
    const orderId = await purchase(who);
    await announce(orderId);
    expect(await requestsOf(orderId)).toEqual([]);
    await sweep();
    expect(await outcome(id)).toEqual(['skipped', 'no_consent']);
    expect(mailer.sent).toEqual([]);
  });

  it('keeps on the consent when the last e-mail was sent under it', async () => {
    await switchOn();
    const [who, waiting] = [await customer(), await customer()];
    await agree(who);
    await agree(waiting);
    await due(who, await purchase(who));
    await sweep();
    const last = async (of: ReviewAuthor) =>
      (await readRows(h, `select "last_email_at" from "customer_communication_consents" where "customer_account_id" = ?`, [of.customerAccountId]))[0]!['last_email_at'];
    expect(await last(who)).not.toBeNull();
    expect(await last(waiting)).toBeNull();
  });

  it.each([{ name: '' }, { privacyPolicyUrl: '' }, { name: 'Renamed Ltd.' }])('with the sender changed to %j after the consent, nothing is sent', async (sender) => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const id = await due(who, await purchase(who));
    await setConsentSender(h, [PR_CHANNEL_A], sender);
    const orderId = await purchase(who);
    await announce(orderId);
    expect(await requestsOf(orderId)).toEqual([]);
    await sweep();
    expect((await outcome(id))[0]).toBe('skipped');
    expect(mailer.sent).toEqual([]);
  });

  it('an order whose consent was never recorded schedules and sends nothing', async () => {
    await switchOn();
    const who = await customer();
    const orderId = await purchase(who);
    await announce(orderId);
    expect(await requestsOf(orderId)).toEqual([]);
    await sweep(new Date(Date.now() + 8 * DAY));
    expect(mailer.sent).toEqual([]);
  });

  it('a channel that sends no requests schedules nothing, which is the default', async () => {
    const who = await customer();
    await agree(who);
    const orderId = await purchase(who);
    await announce(orderId);
    expect(await requestsOf(orderId)).toEqual([]);
  });

  it('a consent withdrawn after scheduling stops the e-mail (SC-012), and one given late still counts', async () => {
    await switchOn();
    const [left, joined] = [await customer(), await customer()];
    await agree(left);
    const withdrawn = await due(left, await purchase(left));
    await withdraw(left);
    const late = await due(joined, await purchase(joined));
    await agree(joined);
    await sweep();
    expect(await outcome(withdrawn)).toEqual(['skipped', 'no_consent']);
    expect(await outcome(late)).toEqual(['sent', null]);
    expect(mailer.sent.map((email) => email.messageId)).toEqual([late]);
  });

  it('closes each request that has nothing to ask for, with its reason', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const cancelledOrder = await purchase(who);
    await readRows(h, `update "orders" set "status" = 'cancelled' where "id" = ?`, [cancelledOrder]);
    const cancelled = await due(who, cancelledOrder);
    const gone = await due(who, randomUUID());
    const old = await due(who, await purchase(who), { due_at: new Date(Date.now() - 14 * DAY - 60_000) });
    const unavailable = await due(who, await purchase(who, unlisted));
    await insertReview(h, { productId: SEED_PRODUCT_102_ID, author: who, overrides: { status: 'pending' } });
    const reviewed = await due(who, await purchase(who, SEED_PRODUCT_102_ID));
    const recent = await due(who, await purchase(who), { due_at: new Date(Date.now() - 14 * DAY + 60_000) });
    await sweep();
    expect(await outcome(cancelled)).toEqual(['cancelled', 'order_cancelled']);
    expect(await outcome(gone)).toEqual(['cancelled', 'order_cancelled']);
    expect(await outcome(old)).toEqual(['skipped', 'late']);
    expect(await outcome(unavailable)).toEqual(['skipped', 'nothing_to_review']);
    expect(await outcome(reviewed)).toEqual(['skipped', 'nothing_to_review']);
    expect(await outcome(recent)).toEqual(['sent', null]);
    expect(mailer.sent).toHaveLength(1);
  });

  it.each([
    [CODES.REQUESTS_ENABLED, false],
    [CODES.CHANNEL_ENABLED, false],
  ])('with %s switched off after scheduling nothing is sent', async (code, value) => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const id = await due(who, await purchase(who));
    await setReviewSetting(h, code, value, [PR_CHANNEL_A]);
    await sweep();
    expect(await outcome(id)).toEqual(['skipped', 'disabled']);
    expect(mailer.sent).toEqual([]);
  });

  it('a delay outside 0 – 90 days is refused when it is set', async () => {
    await expect(setReviewSetting(h, CODES.REQUEST_DELAY_DAYS, 500)).rejects.toThrow(/refused: 400/);
    await setReviewSetting(h, CODES.REQUEST_DELAY_DAYS, 90);
  });

  it.each([
    ['refunded', ['skipped', 'nothing_to_review']],
    ['paid', ['sent', null]],
  ] as const)('without the module returns, the request of an order that is %s ends as %j', async (paymentStatus, expected) => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const orderId = await purchase(who);
    await readRows(h, `update "orders" set "payment_status" = ? where "id" = ?`, [paymentStatus, orderId]);
    const id = await due(who, orderId);
    await withModuleOff('returns', 'deactivated', () => sweep());
    expect(await outcome(id)).toEqual(expected);
  });

  it('a blocked account gets no e-mail', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const id = await due(who, await purchase(who));
    await readRows(h, `update "customer_accounts" set "blocked_at" = now() where "id" = ?`, [who.customerAccountId]);
    await sweep();
    expect(await outcome(id)).toEqual(['skipped', 'no_recipient']);
  });

  it('two sweeps at once send each e-mail once', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const ids = await Promise.all([1, 2, 3].map(async () => due(who, await purchase(who))));
    await Promise.all([sweep(), sweep()]);
    expect(mailer.sent.map((email) => email.messageId).sort()).toEqual([...ids].sort());
  });

  const sendingSince = async (id: string) =>
    (await readRows(h, `select "sending_since" from "product_review_requests" where "id" = ?`, [id]))[0]!['sending_since'];

  it('an e-mail that is out is recorded also when the first write of it fails, and is not sent again', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const id = await due(who, await purchase(who));
    const bus = h.container.resolve<CommandBus>('commandBus');
    const run = bus.run.bind(bus);
    let failed = 0;
    const spy = vi.spyOn(bus, 'run').mockImplementation(async (command) => {
      if (mailer.sent.length > 0 && failed === 0) {
        failed += 1;
        throw new Error('the write failed');
      }
      return run(command);
    });
    try {
      await sweep();
    } finally {
      spy.mockRestore();
    }
    expect(failed).toBe(1);
    expect(await outcome(id)).toEqual(['sent', null]);
    await sweep();
    expect(mailer.sent).toHaveLength(1);
  });

  it('a request being sent is left alone: not sent by another sweep, nor closed for a consent withdrawn meanwhile', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const id = await due(who, await purchase(who));
    const send = mailer.send.bind(mailer);
    mailer.send = async (input) => {
      // The claim is committed before the mail server is asked.
      expect(await sendingSince(id)).not.toBeNull();
      await withdraw(who);
      await sweep();
      expect(await outcome(id)).toEqual(['scheduled', null]);
      return send(input);
    };
    try {
      await sweep();
    } finally {
      mailer.send = send;
    }
    expect(await outcome(id)).toEqual(['sent', null]);
    expect(await sendingSince(id)).toBeNull();
    expect(mailer.sent).toHaveLength(1);
  });

  it('a request whose sweep stopped while sending is taken again after a quarter of an hour', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const id = await due(who, await purchase(who));
    const claimedAgo = (minutes: number) =>
      readRows(h, `update "product_review_requests" set "sending_since" = now() - make_interval(mins => ?) where "id" = ? returning "id"`, [minutes, id]);
    await claimedAgo(14);
    await sweep();
    expect(mailer.sent).toEqual([]);
    await claimedAgo(16);
    await sweep();
    expect(await outcome(id)).toEqual(['sent', null]);
  });

  it('while the e-mail is switched off a request waits, and is never recorded as sent', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const id = await due(who, await purchase(who));
    const setActive = (active: boolean) =>
      readRows(h, `update "transactional_emails" set "active" = ? where "code" = 'product_review_request' returning "id"`, [active]);
    expect(await setActive(false)).toHaveLength(1);
    try {
      await sweep();
      expect(await outcome(id)).toEqual(['scheduled', null]);
      expect(mailer.sent).toEqual([]);
    } finally {
      await setActive(true);
    }
    await sweep();
    expect(await outcome(id)).toEqual(['sent', null]);
    expect(mailer.sent).toHaveLength(1);
  });

  const answering = async (status: TransactionalSendOutcome['status'], work: (send: ReturnType<typeof vi.spyOn>) => Promise<void>) => {
    const sender = h.container.resolve<() => TransactionalEmailSender>('transactionalEmailSenderAccessor')();
    const send = vi.spyOn(sender, 'send').mockResolvedValue({ status });
    try {
      await work(send);
    } finally {
      send.mockRestore();
    }
  };

  it.each(['no_transport', 'deactivated'] as const)('an e-mail answered `%s` was not sent: the requests wait, and one attempt is enough', async (status) => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const ids = [await due(who, await purchase(who)), await due(who, await purchase(who))];
    const consentRead = vi.spyOn(consents(), 'activeAmong');
    try {
      await answering(status, async (send) => {
        await sweep();
        expect(send).toHaveBeenCalledOnce();
      });
      // The run ends there: the other request is not even looked at.
      expect(consentRead).toHaveBeenCalledOnce();
    } finally {
      consentRead.mockRestore();
    }
    for (const id of ids) expect(await outcome(id)).toEqual(['scheduled', null]);
    await sweep();
    for (const id of ids) expect(await outcome(id)).toEqual(['sent', null]);
  });

  it('an e-mail that only reached the process log is closed as that, not as sent', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const id = await due(who, await purchase(who));
    await answering('logged', () => sweep().then(() => undefined));
    expect(await outcome(id)).toEqual(['skipped', 'logged']);
  });

  it('requests that wait on one channel do not hold back those of another', async () => {
    const other = await channelIdOf(h, PR_CHANNEL_B);
    await setConsentSender(h, [PR_CHANNEL_B]);
    await setReviewSetting(h, CODES.REQUESTS_ENABLED, true, [PR_CHANNEL_A, PR_CHANNEL_B]);
    const who = await customer();
    await agree(who);
    await agree(who, other);
    // More than one sweep's worth, all older, on a channel without a storefront address.
    for (let n = 0; n < 201; n += 1) {
      await due(who, await purchase(who), { sales_channel_id: other, due_at: new Date(Date.now() - 2 * DAY) });
    }
    const id = await due(who, await purchase(who));
    await sweep();
    expect(await outcome(id)).toEqual(['sent', null]);
    expect(await readRows(h, `select count(*)::int as "n" from "product_review_requests" where "status" = 'scheduled'`)).toEqual([{ n: 201 }]);
  }, 60_000);

  it('a failed send leaves the request for the next sweep and does not stop the others', async () => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const first = await due(who, await purchase(who), { due_at: new Date(Date.now() - 2 * 3_600_000) });
    const second = await due(who, await purchase(who));
    const send = mailer.send.bind(mailer);
    let failed = false;
    mailer.send = async (input) => {
      if (!failed) {
        failed = true;
        throw new Error('the mail server is away');
      }
      return send(input);
    };
    try {
      await sweep();
      expect(await outcome(first)).toEqual(['scheduled', null]);
      expect(await sendingSince(first)).toBeNull();
      expect(await outcome(second)).toEqual(['sent', null]);
      await sweep();
      expect(await outcome(first)).toEqual(['sent', null]);
    } finally {
      mailer.send = send;
    }
  });

  it.each(AXES)('while off (%s) nothing is scheduled or sent; a consent given before applies on return', async (axis) => {
    await switchOn();
    const who = await customer();
    await agree(who);
    const orderId = await purchase(who);
    const waiting = await due(who, await purchase(who));
    const old = await due(who, await purchase(who), { due_at: new Date(Date.now() - 15 * DAY) });
    await withModuleOff('product_reviews', axis, async () => {
      await announce(orderId);
      await sweep();
      expect(await requestsOf(orderId)).toEqual([]);
      expect(await outcome(waiting)).toEqual(['scheduled', null]);
      expect(mailer.sent).toEqual([]);
    });
    await sweep();
    expect(await outcome(waiting)).toEqual(['sent', null]);
    expect(await outcome(old)).toEqual(['skipped', 'late']);
  });
});
