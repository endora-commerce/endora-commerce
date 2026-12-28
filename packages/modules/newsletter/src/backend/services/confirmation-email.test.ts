import type { EntityManager } from '@mikro-orm/postgresql';
import type { EmailMailerPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { describe, expect, it, vi } from 'vitest';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterConfirmationEmail, type ConfirmationEmailJob } from './confirmation-email.js';
import { NewsletterOptInService } from './opt-in.service.js';
import { NewsletterTokenHelper } from './token.helper.js';

const subscriberId = '00000000-0000-4000-8000-000000003157';
const signupId = '00000000-0000-4000-8000-000000003158';
const proposal = () => ({
  source: 'storefront' as const,
  grantedAt: '2026-12-25T12:00:00.000Z',
  grants: [], tags: [], customFields: {},
});

function setup(onCount?: (subscriber: NewsletterSubscriber) => void, hasMailer = true) {
  const subscriber: NewsletterSubscriber = Object.assign(new NewsletterSubscriber(), {
    id: subscriberId,
    email: 'waiting@example.test',
    status: 'pending' as const,
    pendingSignup: { id: signupId, proposal: proposal() },
    version: 7,
  });
  const em = {
    findOne: vi.fn(async () => subscriber),
    count: vi.fn(async () => { onCount?.(subscriber); return 0; }),
  } as unknown as EntityManager;
  const tokens = new NewsletterTokenHelper('test-secret-key');
  const optIn = new NewsletterOptInService({} as never, tokens);
  const send = vi.fn(async (_input: { text: string }) => ({ status: 'sent' as const }));
  const email = new NewsletterConfirmationEmail({
    emFactory: () => em,
    optIn,
    links: { confirm: (token) => `https://shop.test/confirm?token=${token}` },
    ...(hasMailer ? { mailer: { send } as unknown as EmailMailerPort } : {}),
  });
  const job = (expiresAt: number): ConfirmationEmailJob => ({
    subscriberId, signupId, salesChannelId: 'channel-1', language: null, expiresAt,
  });
  return { subscriber, email, job, send, tokens, em };
}

const deliver = (email: NewsletterConfirmationEmail, job: ConfirmationEmailJob) =>
  withSystemScope('newsletter confirmation expiry test', () => email.deliver(job));

describe('newsletter confirmation e-mail expiry', () => {
  it('signs the already-recorded job expiry without writing the subscriber during delivery', async () => {
    const { subscriber, email, job, send, tokens, em } = setup();
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    subscriber.pendingSignup = { id: signupId, proposal: { ...proposal(), expiresAt } };

    expect(await deliver(email, job(expiresAt))).toEqual({ status: 'sent' });
    const sent = send.mock.calls[0]?.[0] as { text: string };
    const token = /token=([^\s]+)/.exec(sent.text)?.[1];
    expect(tokens.verify(decodeURIComponent(token!), 'confirm', expiresAt)).toEqual({ id: subscriberId, signupId });
    expect(tokens.verify(decodeURIComponent(token!), 'confirm', expiresAt + 1)).toBeNull();
    expect(subscriber.pendingSignup?.proposal?.expiresAt).toBe(expiresAt);
    expect(subscriber.version).toBe(7);
    expect(em.findOne).toHaveBeenCalledTimes(2);
  });

  it('leaves an unsent proposal to expire through maintenance when no mailer is configured', async () => {
    const { subscriber, email, job } = setup(undefined, false);
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    subscriber.pendingSignup = { id: signupId, proposal: { ...proposal(), expiresAt } };

    expect(await deliver(email, job(expiresAt))).toEqual({ status: 'not_due' });
    expect(subscriber.pendingSignup?.proposal?.expiresAt).toBe(expiresAt);
  });

  it('still delivers an operator-created pending entry without a proposal', async () => {
    const { subscriber, email, job, send } = setup();
    subscriber.pendingSignup = { id: signupId };

    expect(await deliver(email, job(Math.floor(Date.now() / 1000) + 3600))).toEqual({ status: 'sent' });
    expect(subscriber.pendingSignup).toEqual({ id: signupId });
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([
    ['replaced', (subscriber: NewsletterSubscriber) => { subscriber.pendingSignup = { id: 'another-signup', proposal: proposal() }; }],
    ['confirmed', (subscriber: NewsletterSubscriber) => { subscriber.status = 'active'; subscriber.pendingSignup = null; }],
    ['expired by cleanup', (subscriber: NewsletterSubscriber) => { subscriber.pendingSignup = { id: signupId, expired: true }; }],
  ])('does not deliver a stale confirmation when the signup was %s after its first read', async (_case, change) => {
    const { subscriber, email, job, send } = setup(change);

    expect(await deliver(email, job(Math.floor(Date.now() / 1000) + 3600))).toEqual({ status: 'not_due' });
    expect(send).not.toHaveBeenCalled();
    expect(subscriber.version).toBe(7);
  });
});
