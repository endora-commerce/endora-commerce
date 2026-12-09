import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { SessionService } from '@endora-commerce/mod-auth/backend';
import { Session } from '../../helpers/package-entities.js';

/**
 * How long a session lives on the server, against the real session table and
 * the real Redis cache.
 *
 * An administrator's session ends after the idle window the
 * `admin.idle_logout_minutes` setting names, and twelve hours after sign-in
 * whatever the activity. An impersonation ends one hour after it started. A
 * customer's session keeps its thirty days and is never ended for being idle.
 *
 * The service reads the time through an injected clock, so a case moves the
 * clock instead of waiting. The last-seen throttle is a Redis marker with a
 * real expiry; where a case needs the minute to be over it removes the marker,
 * the way the minute passing would.
 */
describe('SessionService — server-side session lifetime', () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;

  let db: TestDb;
  let em: EntityManager;
  let redis: Redis;
  let clock: number;
  let idleMinutes: number | null;
  let service: SessionService;

  const advance = (ms: number): void => {
    clock += ms;
  };
  const minuteOver = (sessionId: string) => redis.del(`seen:${sessionId}`);
  const rowExists = async (sessionId: string): Promise<boolean> =>
    (await em.count(Session, { id: sessionId })) > 0;
  const lastSeenOf = async (sessionId: string): Promise<Date | null> => {
    const rows = (await em.execute(`select "last_seen_at" from "sessions" where "id" = ?`, [sessionId])) as Array<{
      last_seen_at: Date | null;
    }>;
    return rows[0]?.last_seen_at ? new Date(rows[0].last_seen_at) : null;
  };

  beforeAll(async () => {
    db = await setupTestDb();
    const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
    redis = new Redis(redisUrl, { maxRetriesPerRequest: null, lazyConnect: false });
  });

  beforeEach(async () => {
    em = await db.beginTx();
    clock = Date.now();
    idleMinutes = 15;
    service = new SessionService(() => em, redis, {
      idleTimeoutMinutes: async () => idleMinutes,
      now: () => new Date(clock),
    });
  });

  afterEach(async () => {
    await db.rollbackTx();
  });

  afterAll(async () => {
    await redis.quit();
    await db.close();
  });

  describe('when a session is minted', () => {
    it('gives an administrator twelve hours, an impersonation one hour and a customer thirty days', async () => {
      const admin = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
      const impersonation = await service.createSession({
        kind: 'impersonation',
        customerAccountId: randomUUID(),
        impersonatorAdminUserId: randomUUID(),
      });
      const customer = await service.createSession({ kind: 'customer', customerAccountId: randomUUID() });

      expect(admin.expiresAt.getTime()).toBe(clock + 12 * HOUR);
      expect(impersonation.expiresAt.getTime()).toBe(clock + HOUR);
      expect(customer.expiresAt.getTime()).toBe(clock + 30 * 24 * HOUR);
    });
  });

  describe('an administrator session', () => {
    it('stays signed in while it is used inside the idle window the setting names', async () => {
      const { cookieValue, session } = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
      advance(14 * MINUTE);
      expect(await service.loadSession(cookieValue)).not.toBeNull();
      expect((await lastSeenOf(session.id))?.getTime()).toBe(clock);

      await minuteOver(session.id);
      advance(14 * MINUTE);
      expect(await service.loadSession(cookieValue)).not.toBeNull();
      expect((await lastSeenOf(session.id))?.getTime()).toBe(clock);
    });

    it('is signed out once it has been idle longer than the window, and its row and cache entry are removed', async () => {
      const { cookieValue, session } = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
      advance(17 * MINUTE);

      expect(await service.loadSession(cookieValue)).toBeNull();
      expect(await rowExists(session.id)).toBe(false);
      expect(await redis.get(`session:${session.id}`)).toBeNull();
    });

    it('is signed out after the idle window when its row is read from the database', async () => {
      const { cookieValue, session } = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
      await redis.del(`session:${session.id}`);
      advance(17 * MINUTE);

      expect(await service.loadSession(cookieValue)).toBeNull();
      expect(await rowExists(session.id)).toBe(false);
    });

    it('follows a changed setting on the next request', async () => {
      const { cookieValue } = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
      advance(10 * MINUTE);
      idleMinutes = 5;

      expect(await service.loadSession(cookieValue)).toBeNull();
    });

    it.each([
      ['the setting has no usable value', async () => null],
      ['the setting cannot be read', async () => Promise.reject(new Error('settings store unavailable'))],
    ])('uses a 60-minute idle window when %s', async (_label, reader) => {
      service = new SessionService(() => em, redis, {
        idleTimeoutMinutes: reader as () => Promise<number | null>,
        now: () => new Date(clock),
      });
      const used = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
      const idle = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });

      advance(59 * MINUTE);
      expect(await service.loadSession(used.cookieValue)).not.toBeNull();

      advance(3 * MINUTE);
      expect(await service.loadSession(idle.cookieValue)).toBeNull();
      expect(await service.loadSession(used.cookieValue)).not.toBeNull();
    });

    it('does not sign out a session in use because the last-seen write is throttled', async () => {
      idleMinutes = 1;
      const { cookieValue, session } = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });

      advance(50_000);
      expect(await service.loadSession(cookieValue)).not.toBeNull();
      const stamped = await lastSeenOf(session.id);

      // Inside the throttle minute: nothing is written, and 65 seconds after
      // the last stamp the session is still in use.
      advance(65_000);
      expect(await service.loadSession(cookieValue)).not.toBeNull();
      expect((await lastSeenOf(session.id))?.getTime()).toBe(stamped?.getTime());

      // Idle for longer than the window plus the throttle: signed out.
      await minuteOver(session.id);
      advance(2 * MINUTE + 1_000);
      expect(await service.loadSession(cookieValue)).toBeNull();
    });

    it('is signed out twelve hours after sign-in however recently it was used', async () => {
      idleMinutes = 60;
      const { cookieValue, session } = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
      for (let elapsed = 0; elapsed < 12 * HOUR - 30 * MINUTE; elapsed += 30 * MINUTE) {
        advance(30 * MINUTE);
        await minuteOver(session.id);
        expect(await service.loadSession(cookieValue), `after ${elapsed / HOUR + 0.5} h`).not.toBeNull();
      }
      advance(30 * MINUTE);
      expect(await service.loadSession(cookieValue)).toBeNull();
      expect(await rowExists(session.id)).toBe(false);
    });

    it('is signed out twelve hours after sign-in when it was minted with a longer expiry', async () => {
      const { cookieValue, session } = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
      // A row written before sessions were bounded: thirty days, and recently seen.
      await em.execute(`update "sessions" set "expires_at" = ?, "created_at" = ?, "last_seen_at" = ? where "id" = ?`, [
          new Date(clock + 30 * 24 * HOUR),
          new Date(clock - 13 * HOUR),
          new Date(clock - MINUTE),
          session.id,
        ]);
      await redis.del(`session:${session.id}`);

      expect(await service.loadSession(cookieValue)).toBeNull();
      expect(await rowExists(session.id)).toBe(false);
    });
  });

  describe('an impersonation', () => {
    it('ends one hour after it started however recently it was used', async () => {
      idleMinutes = 60;
      const { cookieValue, session } = await service.createSession({
        kind: 'impersonation',
        customerAccountId: randomUUID(),
        impersonatorAdminUserId: randomUUID(),
      });
      advance(30 * MINUTE);
      expect(await service.loadSession(cookieValue)).not.toBeNull();
      await minuteOver(session.id);
      advance(29 * MINUTE);
      expect(await service.loadSession(cookieValue)).not.toBeNull();
      await minuteOver(session.id);
      advance(2 * MINUTE);
      expect(await service.loadSession(cookieValue)).toBeNull();
      expect(await rowExists(session.id)).toBe(false);
    });

    it('ends one hour after it started when it was minted with a longer expiry', async () => {
      const { cookieValue, session } = await service.createSession({
        kind: 'impersonation',
        customerAccountId: randomUUID(),
        impersonatorAdminUserId: randomUUID(),
      });
      await em.execute(`update "sessions" set "expires_at" = ?, "created_at" = ?, "last_seen_at" = ? where "id" = ?`, [
          new Date(clock + 30 * 24 * HOUR),
          new Date(clock - 61 * MINUTE),
          new Date(clock - MINUTE),
          session.id,
        ]);
      await redis.del(`session:${session.id}`);

      expect(await service.loadSession(cookieValue)).toBeNull();
    });
  });

  describe('a customer session', () => {
    it('is not ended for being idle, nor after twelve hours', async () => {
      idleMinutes = 1;
      const { cookieValue, session } = await service.createSession({
        kind: 'customer',
        customerAccountId: randomUUID(),
      });
      advance(2 * 24 * HOUR);
      expect(await service.loadSession(cookieValue)).not.toBeNull();
      await redis.del(`session:${session.id}`);
      expect(await service.loadSession(cookieValue)).not.toBeNull();
      expect(await rowExists(session.id)).toBe(true);
    });

    it('still ends at its thirty-day expiry', async () => {
      const { cookieValue } = await service.createSession({ kind: 'customer', customerAccountId: randomUUID() });
      advance(30 * 24 * HOUR + 1_000);
      expect(await service.loadSession(cookieValue)).toBeNull();
    });
  });

  it('answers an ended session exactly as it answers one that never existed', async () => {
    const { cookieValue, session } = await service.createSession({ kind: 'admin', adminUserId: randomUUID() });
    advance(17 * MINUTE);
    const ended = await service.loadSession(cookieValue);
    const never = await service.loadSession(`${randomUUID()}.${cookieValue.split('.')[1]}`);
    expect(ended).toBeNull();
    expect(never).toBeNull();
    expect(await service.loadSession(cookieValue)).toBeNull();
    expect(await rowExists(session.id)).toBe(false);
  });
});
