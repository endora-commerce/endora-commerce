import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { EmailMailerPort } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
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
  grants: [],
  tags: [],
  customFields: {},
});

function setup(onCount?: (subscriber: NewsletterSubscriber) => void) {
  const subscriber: NewsletterSubscriber = Object.assign(new NewsletterSubscriber(), {
    id: subscriberId,
    email: 'waiting@example.test',
    status: 'pending' as const,
    pendingSignup: { id: signupId, proposal: proposal() },
    version: 7,
  });
  const em = {
    findOne: vi.fn(async () => subscriber),
    count: vi.fn(async () => {
      onCount?.(subscriber);
      return 0;
    }),
    flush: vi.fn(async () => undefined),
    transactional: async <T>(cb: (inner: EntityManager) => Promise<T>) => cb(em as unknown as EntityManager),
  } as unknown as EntityManager;
  const audits: Array<Record<string, unknown>> = [];
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('confirmation expiry recorded outside the Command Bus');
    },
  } as unknown as AuditPort;
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const commandBus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>());
  const tokens = new NewsletterTokenHelper('test-secret-key');
  const mintWithExpiry = vi.spyOn(tokens, 'mintWithExpiry');
  const optIn = new NewsletterOptInService({} as never, tokens);
  const send = vi.fn(async () => ({ status: 'sent' as const }));
  const email = new NewsletterConfirmationEmail({
    emFactory: () => em,
    commandBus,
    optIn,
    links: { confirm: (token) => `https://shop.test/confirm?token=${token}` },
    mailer: { send } as unknown as EmailMailerPort,
  });
  const job = (expiresAt: number): ConfirmationEmailJob => ({
    subscriberId,
    signupId,
    salesChannelId: 'channel-1',
    language: null,
    expiresAt,
  });
  return { subscriber, email, job, mintWithExpiry, send, audits };
}

const deliver = (email: NewsletterConfirmationEmail, job: ConfirmationEmailJob) =>
  withSystemScope('newsletter confirmation expiry test', () => email.deliver(job));

describe('newsletter confirmation e-mail expiry', () => {
  it('stores the exact expiry signed into the token on the matching proposal', async () => {
    const { subscriber, email, job, mintWithExpiry, send, audits } = setup();
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;

    expect(await deliver(email, job(expiresAt))).toEqual({ status: 'sent' });
    const minted = mintWithExpiry.mock.results[0]?.value;
    expect(minted?.exp).toBe(expiresAt);
    expect(subscriber.pendingSignup?.proposal).toMatchObject({ expiresAt: minted.exp });
    expect(subscriber.pendingSignup?.id).toBe(signupId);
    expect(subscriber.version).toBe(7);
    expect(send).toHaveBeenCalledOnce();
    expect(audits).toMatchObject([{
      action: 'newsletter_subscriber.record_confirmation_expiry',
      stateAfter: {
        changedFields: [
          'pendingSignup.proposal.expiresAt',
          'pendingSignup.proposal.confirmationExpiryPending',
        ],
      },
    }]);
    expectNoAuditValues(audits, ['waiting@example.test']);
  });

  it('refreshes the proposal expiry when another link for the same signup ID is sent', async () => {
    const { subscriber, email, job, mintWithExpiry, send } = setup();
    const first = Math.floor(Date.now() / 1000) + 3600;
    const second = first + 60;

    expect(await deliver(email, job(first))).toEqual({ status: 'sent' });
    expect(mintWithExpiry.mock.results[0]?.value.exp).toBe(first);

    expect(await deliver(email, job(second))).toEqual({ status: 'sent' });
    expect(subscriber.pendingSignup?.id).toBe(signupId);
    expect(mintWithExpiry.mock.results[1]?.value.exp).toBe(second);
    expect(subscriber.pendingSignup?.proposal).toMatchObject({ expiresAt: mintWithExpiry.mock.results[1]?.value.exp });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('still delivers an operator-created pending entry without a proposal', async () => {
    const { subscriber, email, job, send, audits } = setup();
    subscriber.pendingSignup = { id: signupId };

    expect(await deliver(email, job(Math.floor(Date.now() / 1000) + 3600))).toEqual({ status: 'sent' });
    expect(subscriber.pendingSignup).toEqual({ id: signupId });
    expect(send).toHaveBeenCalledOnce();
    expect(audits).toHaveLength(0);
  });

  it.each([
    ['replaced', (subscriber: NewsletterSubscriber) => {
      subscriber.pendingSignup = { id: 'another-signup', proposal: proposal() };
    }],
    ['confirmed', (subscriber: NewsletterSubscriber) => {
      subscriber.status = 'active';
      subscriber.pendingSignup = null;
    }],
  ])('does not deliver a stale confirmation when the signup was %s before recording expiry', async (_case, change) => {
    // The first read sees a waiting signup; the suppression read yields while it changes.
    const { subscriber, email, job, send, audits } = setup(change);

    expect(await deliver(email, job(Math.floor(Date.now() / 1000) + 3600))).toEqual({ status: 'not_due' });
    expect(send).not.toHaveBeenCalled();
    expect(audits).toHaveLength(0);
    expect('expiresAt' in (subscriber.pendingSignup?.proposal ?? {})).toBe(false);
  });
});
