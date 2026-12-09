import { randomUUID } from 'node:crypto';
import { Queue, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { CustomerAccount, Organization, PasswordResetToken } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { capturePasswordResetJobs, type CapturedPasswordResetJob } from '../../helpers/password-reset-jobs.js';
import { defineModuleWorker } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import {
  PASSWORD_RESET_REQUEST_QUEUE,
  createPasswordResetRequestProducer,
  startPasswordResetRequests,
} from '../../../../packages/modules/organizations/src/backend/workers/password-reset-request-worker.js';
import type { PasswordResetDelivery } from '../../../../packages/modules/organizations/src/backend/services/password-reset-delivery.js';

/**
 * Issue #1422 — the queued password-reset request, consumed for real.
 *
 * The job the route queued goes through the module's own producer onto a real
 * Redis, under a key prefix of this run's own, and the module's own consumer —
 * attached through the platform's worker seam, as `ctx.worker` attaches it —
 * looks the address up, mints the token and sends the link. What stays in Redis
 * afterwards is the request and nothing else: no token, no link.
 */

interface SentMessage {
  to: string;
  text?: string;
}

const LINK = /\/password-reset\/confirm\?token=([A-Za-z0-9_%-]+)/;

describe('organizations — the password-reset request consumer on a real queue (issue #1422)', () => {
  let h: BackendServerHandle;
  const jobs: CapturedPasswordResetJob[] = [];
  const sent: SentMessage[] = [];

  beforeAll(async () => {
    h = await setupBackendServer({
      organizationsMailer: {
        send: async (message: SentMessage) => {
          sent.push(message);
          return { status: 'sent' as const };
        },
      } as never,
      moduleOverrides: capturePasswordResetJobs(jobs),
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const seedCustomer = async (): Promise<{ id: string; email: string }> => {
    const em = h.em();
    const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const organization = em.create(Organization, {
      name: `Reset 1422 worker ${stamp} Co`,
      taxId: `PL1423${stamp.slice(-6)}`,
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 3', city: 'Warszawa', postalCode: '00-143', country: 'PL' },
    });
    await em.persist(organization).flush();
    const email = `reset-1422-worker-${stamp}@example.test`;
    const account = em.create(CustomerAccount, {
      organizationId: organization.id,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Reset',
      lastName: 'Customer',
      organizationRoleId: await predefinedRoleIdOf(em, organization.id, 'administrator'),
      emailVerifiedAt: new Date(),
    });
    await em.persist(account).flush();
    return { id: account.id, email };
  };

  it('sends the e-mail from the queue, and the stored job holds neither token nor link', async () => {
    const known = await seedCustomer();
    const prefix = `pwd-reset-1422-test-${randomUUID().slice(0, 8)}`;
    const redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    const producer = createPasswordResetRequestProducer(redis, prefix);
    const inspect = new Queue(PASSWORD_RESET_REQUEST_QUEUE, { connection: redis, prefix });
    let worker: Worker | undefined;
    try {
      const started = startPasswordResetRequests({
        delivery: h.container.resolve<PasswordResetDelivery>('organizationsPasswordResetDelivery'),
        processRunsWorkers: true,
        moduleQueueRedis: redis,
        queuePrefix: prefix,
        attach: (built) => {
          worker = defineModuleWorker('organizations', built);
        },
      });
      expect(started).toBe(true);

      const reply = await h.app.inject({
        method: 'POST',
        url: '/api/v1/auth/password-reset/request',
        payload: { email: known.email },
      });
      expect(reply.statusCode).toBe(202);
      expect(await producer.enqueue(jobs[0]!)).toBe(true);

      await vi.waitFor(() => expect(sent.filter((m) => m.to === known.email)).toHaveLength(1), {
        timeout: 15_000,
        interval: 100,
      });
      const [stored] = await inspect.getJobs(['completed']);
      expect(stored, 'the completed job is kept').toBeDefined();
      expect(Object.keys(stored!.data as object).sort()).toEqual([
        'language',
        'normalizedEmail',
        'origin',
        'salesChannelId',
      ]);
      const text = sent.find((m) => m.to === known.email)!.text;
      expect(text, 'the e-mail must have a text part').toEqual(expect.any(String));
      const token = decodeURIComponent(LINK.exec(text!)![1]!);
      expect(JSON.stringify(stored!.data)).not.toContain(token);
      expect(JSON.stringify(stored!.data)).not.toContain('password-reset/confirm');
      expect(stored!.progress).toEqual({ sent: true });
      expect(await h.em().fork().count(PasswordResetToken, { customerAccountId: known.id })).toBe(1);
    } finally {
      await worker?.close();
      await producer.close();
      await inspect.obliterate({ force: true }).catch(() => undefined);
      await inspect.close();
      redis.disconnect();
    }
  });

  it('writes the throttle audit entry from a throttled job on the queue (owner ruling of 2026-12-09)', async () => {
    const known = await seedCustomer();
    const prefix = `pwd-reset-1422-test-${randomUUID().slice(0, 8)}`;
    const redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    const producer = createPasswordResetRequestProducer(redis, prefix);
    const inspect = new Queue(PASSWORD_RESET_REQUEST_QUEUE, { connection: redis, prefix });
    let worker: Worker | undefined;
    try {
      startPasswordResetRequests({
        delivery: h.container.resolve<PasswordResetDelivery>('organizationsPasswordResetDelivery'),
        processRunsWorkers: true,
        moduleQueueRedis: redis,
        queuePrefix: prefix,
        attach: (built) => {
          worker = defineModuleWorker('organizations', built);
        },
      });

      expect(await producer.enqueueThrottled({ normalizedEmail: known.email, retryAfterSeconds: 900 })).toBe(true);

      const entries = () =>
        h.em().fork().find(AuditLogEntry, { action: 'customer_account.authentication_throttled', objectId: known.id });
      await vi.waitFor(async () => expect(await entries()).toHaveLength(1), { timeout: 15_000, interval: 100 });
      expect((await entries())[0]!.stateAfter).toMatchObject({ factor: 'password_reset', retryAfterSeconds: 900 });
      const [stored] = await inspect.getJobs(['completed']);
      expect(stored?.name).toBe('throttled');
      expect(sent.filter((m) => m.to === known.email), 'a throttled job sends nothing').toEqual([]);
    } finally {
      await worker?.close();
      await producer.close();
      await inspect.obliterate({ force: true }).catch(() => undefined);
      await inspect.close();
      redis.disconnect();
    }
  });
});
