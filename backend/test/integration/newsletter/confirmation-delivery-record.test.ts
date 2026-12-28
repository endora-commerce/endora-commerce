import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NewsletterSubscriber } from '../../../../packages/modules/newsletter/dist/backend/entities/newsletter-subscriber.entity.js';
import { EmailDelivery } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * The confirmation of a pending sign-up is recorded in the delivery log, through
 * the container's own mailer, and the record holds no link and no token.
 */
describe('newsletter confirmation e-mail — the delivery log', () => {
  const email = `confirm-log-${Date.now()}@example.test`;
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    const em = h.em().fork();
    await em.nativeDelete(EmailDelivery, { recipient: email });
    await em.nativeDelete(NewsletterSubscriber, { email });
    await teardownBackendServer(h);
  });

  const signUp = async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      headers: { 'x-sales-channel': 'default' },
      payload: { email, channelCode: 'default', consents: ['newsletter_marketing'], language: 'en-US' },
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const records = (count: number) =>
    vi.waitFor(async () => {
      const rows = await h.em().fork().find(EmailDelivery, { recipient: email });
      expect(rows).toHaveLength(count);
      return rows;
    });

  it('records the confirmation of a first sign-up, and of one that waits beside a subscription', async () => {
    await signUp();
    await records(1);
    await h.em().fork().nativeUpdate(NewsletterSubscriber, { email }, { status: 'active', confirmedAt: new Date() });

    await signUp();
    const subscriber = await h.em().fork().findOneOrFail(NewsletterSubscriber, { email });
    expect(subscriber.pendingSignup?.id, 'the second sign-up waits for its link').toEqual(expect.any(String));

    for (const record of await records(2)) {
      expect(record.kind).toBe('newsletter_confirmation');
      expect(record.messageId).toMatch(/^newsletter-confirm-[0-9a-f]{64}$/);
      expect(JSON.stringify(record)).not.toContain('token=');
    }
  });
});
