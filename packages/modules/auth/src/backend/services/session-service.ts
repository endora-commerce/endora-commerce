import { createHash, randomBytes } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { Session } from '../entities/session.entity.js';

/**
 * Session lifecycle. Persists to Postgres as the source of truth; caches hot reads in
 * Redis to cut per-request latency (R-11).
 *
 * Cookie format: `${sessionId}.${rawToken}`. We store the SHA-256 of rawToken as
 * `tokenHash`. Lookups validate sessionId → row → timing-safe equal on the hash.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const REDIS_KEY_PREFIX = 'session:';
const SEEN_MARKER_PREFIX = 'seen:';

/**
 * How long a session may live after it was minted, by kind. A customer keeps
 * thirty days; an administrator's sign-in ends after twelve hours and an
 * impersonation after one, however recently either was used.
 */
const ABSOLUTE_LIFETIME_MS = {
  customer: 30 * 24 * HOUR_MS,
  admin: 12 * HOUR_MS,
  impersonation: HOUR_MS,
} as const satisfies Record<SessionKind, number>;

/**
 * `last_seen_at` is written at most once per this interval per session (a
 * Redis `SET NX EX` marker), so it trails the latest request by up to this
 * much. The idle check adds it to the window: a session is never ended
 * sooner than the idle window after its latest request, and always by the
 * window plus this interval.
 */
const LAST_SEEN_REFRESH_SECONDS = 60;

/**
 * The idle window applied to administrator and impersonation sessions when
 * the setting has no usable value or cannot be read. It is the setting's own
 * default and the one the Admin UI applies in the same case.
 */
export const DEFAULT_ADMIN_IDLE_MINUTES = 60;

export type SessionKind = 'customer' | 'admin' | 'impersonation';

export interface CreateSessionInput {
  kind: SessionKind;
  customerAccountId?: string;
  adminUserId?: string;
  impersonatorAdminUserId?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface SessionCookiePayload {
  cookieValue: string;
  expiresAt: Date;
  session: Session;
}

export interface ResolvedSession {
  session: Session;
  kind: SessionKind;
}

export interface SessionServiceOptions {
  /**
   * The administrator idle window, in minutes — the `admin.idle_logout_minutes`
   * setting. `null`, a value that is not a positive number, or a failed read
   * applies {@link DEFAULT_ADMIN_IDLE_MINUTES}. Read on each load of an
   * administrator or impersonation session, so a changed setting applies to
   * the next request.
   */
  idleTimeoutMinutes?: () => Promise<number | null>;
  /** The clock. Tests move it instead of waiting. */
  now?: () => Date;
}

export class SessionService {
  private readonly now: () => Date;

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly redis: Redis,
    private readonly options: SessionServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  async createSession(input: CreateSessionInput): Promise<SessionCookiePayload> {
    // command-coverage-ignore: session lifecycle — mints an auth session; auth
    // infrastructure (owned by SessionService), not an audited domain write.
    const em = this.emFactory();
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = this.now();
    const expiresAt = new Date(now.getTime() + ABSOLUTE_LIFETIME_MS[input.kind]);

    const session = em.create(Session, {
      tokenHash,
      expiresAt,
      createdAt: now,
      // Feature 040 — stamp activity at creation so a freshly-authenticated
      // customer shows up in the admin "online" view immediately.
      lastSeenAt: now,
      ...(input.customerAccountId !== undefined ? { customerAccountId: input.customerAccountId } : {}),
      ...(input.adminUserId !== undefined ? { adminUserId: input.adminUserId } : {}),
      ...(input.impersonatorAdminUserId !== undefined
        ? { impersonatorAdminUserId: input.impersonatorAdminUserId }
        : {}),
      ...(input.ipAddress !== undefined ? { ipAddress: input.ipAddress } : {}),
      ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
    });
    await em.persist(session).flush();
    await this.cache(session);

    return {
      cookieValue: `${session.id}.${rawToken}`,
      expiresAt,
      session,
    };
  }

  /**
   * Resolve a cookie to its session, or `null`.
   *
   * An administrator or impersonation session is also held to its lifetime
   * here: its absolute limit, counted from when it was minted, and the idle
   * window. One that has run out is removed — row and cache entry — and is
   * answered `null`, the same answer as a session that never existed. A
   * session that is still live has its `last_seen_at` refreshed (throttled),
   * which is what the idle window is measured from. Customer sessions are
   * held to their expiry only, as before.
   */
  async loadSession(cookieValue: string): Promise<ResolvedSession | null> {
    const dot = cookieValue.indexOf('.');
    if (dot === -1) return null;
    const sessionId = cookieValue.slice(0, dot);
    const rawToken = cookieValue.slice(dot + 1);
    if (!sessionId || !rawToken) return null;

    const expectedHash = sha256Hex(rawToken);

    const cached = await this.redis.get(REDIS_KEY_PREFIX + sessionId);
    const parsed = cached ? parseCacheEntry(cached) : null;
    if (parsed) {
      if (!timingSafeEqual(parsed.tokenHash, expectedHash)) return null;
      return this.admit(deserialise(parsed.session), deriveKind(parsed.session));
    }

    const em = this.emFactory();
    const session = await em.findOne(Session, { id: sessionId });
    if (!session) return null;
    if (!timingSafeEqual(session.tokenHash, expectedHash)) return null;
    const kind = deriveKind(session);
    if (await this.hasLapsed(session, kind)) return null;

    await this.cache(session);
    // A cache entry must not outlive the row it was filled from. A revocation
    // that landed between the read above and the fill has already cleared the
    // key, so the fill would bring the revoked session back until it expired.
    // Looking again after the write closes it from this side: either the row
    // is still there — and any later revocation clears the key after this
    // write, because it removes rows before keys — or it is gone and the entry
    // is taken back out.
    if ((await em.count(Session, { id: sessionId })) === 0) {
      await this.redis.del(REDIS_KEY_PREFIX + sessionId);
      return null;
    }
    await this.refreshLastSeen(kind, session.id);
    return { session, kind };
  }

  private async admit(session: Session, kind: SessionKind): Promise<ResolvedSession | null> {
    if (await this.hasLapsed(session, kind)) return null;
    await this.refreshLastSeen(kind, session.id);
    return { session, kind };
  }

  /**
   * Whether a session whose token has been verified is past its lifetime. A
   * lapsed administrator or impersonation session is removed here, row and
   * cache entry, so it cannot be brought back — by a longer idle window set
   * later, for one. A customer session past its expiry is left to age out as
   * before.
   */
  private async hasLapsed(session: Session, kind: SessionKind): Promise<boolean> {
    const now = this.now().getTime();
    if (kind === 'customer') return session.expiresAt.getTime() <= now;

    // `createdAt` bounds a session minted before the lifetimes were shortened
    // too, whose `expiresAt` is still thirty days out.
    const absoluteEnd = Math.min(
      session.expiresAt.getTime(),
      session.createdAt.getTime() + ABSOLUTE_LIFETIME_MS[kind],
    );
    const lastSeen = (session.lastSeenAt ?? session.createdAt).getTime();
    const idleMs = (await this.idleWindowMinutes()) * MINUTE_MS;
    if (absoluteEnd > now && now - lastSeen <= idleMs + LAST_SEEN_REFRESH_SECONDS * 1_000) {
      return false;
    }
    await this.destroySession(session.id);
    return true;
  }

  /**
   * Reading an administrator or impersonation session counts as activity. A
   * customer's presence is stamped by the request hook, as before. A failed
   * refresh does not fail the read: the session is live, and the next request
   * refreshes it.
   */
  private async refreshLastSeen(kind: SessionKind, sessionId: string): Promise<void> {
    if (kind === 'customer') return;
    try {
      await this.touchLastSeen(sessionId);
    } catch {
      // See above.
    }
  }

  private async idleWindowMinutes(): Promise<number> {
    const read = this.options.idleTimeoutMinutes;
    if (!read) return DEFAULT_ADMIN_IDLE_MINUTES;
    try {
      const minutes = await read();
      return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0
        ? minutes
        : DEFAULT_ADMIN_IDLE_MINUTES;
    } catch {
      return DEFAULT_ADMIN_IDLE_MINUTES;
    }
  }

  async destroySession(sessionId: string): Promise<void> {
    // command-coverage-ignore: session lifecycle — logout/session revoke; auth
    // infrastructure, not an audited domain write.
    const em = this.emFactory();
    const session = await em.findOne(Session, { id: sessionId });
    if (session) {
      await em.remove(session).flush();
    }
    await this.redis.del(REDIS_KEY_PREFIX + sessionId);
  }

  /**
   * Revoke every active session for a Customer — used when an account is
   * blocked or soft-deleted so it loses access promptly (feature 040,
   * FR-016/SC-002). Clears both the Postgres rows and their Redis caches.
   */
  async destroyAllForCustomer(
    customerAccountId: string,
    options: { exceptSessionId?: string } = {},
  ): Promise<void> {
    // command-coverage-ignore: session lifecycle — revokes all sessions for a
    // customer; auth infrastructure, not an audited domain write.
    const em = this.emFactory();
    const held = await em.find(Session, { customerAccountId });
    const sessions =
      options.exceptSessionId === undefined
        ? held
        : held.filter((session) => session.id !== options.exceptSessionId);
    if (sessions.length === 0) return;
    // Rows first, cache keys second — see `destroyAllForAdmin`.
    const ids = sessions.map((session) => session.id);
    await em.remove(sessions).flush();
    for (const id of ids) {
      await this.redis.del(REDIS_KEY_PREFIX + id);
    }
  }

  /**
   * Revoke every session an admin user holds — both the sessions they signed
   * in with and the impersonations they started, which carry the admin id in
   * `impersonatorAdminUserId` and a customer id in `customerAccountId`. Used
   * when their password changes or their account is withdrawn. It began with
   * the peer reset (issue #252): a session that survives
   * the reset is a credential the reset did not withdraw, which is exactly
   * what the compromised-account case needs withdrawn.
   *
   * `exceptSessionId` keeps one of them: the session an administrator changed
   * their own password from. It is applied as a filter over this
   * administrator's sessions, so an id that is not one of theirs spares
   * nothing.
   */
  async destroyAllForAdmin(
    adminUserId: string,
    options: { exceptSessionId?: string } = {},
  ): Promise<void> {
    // command-coverage-ignore: session lifecycle — revokes all sessions for an
    // admin; auth infrastructure. The domain-state write that triggers it is
    // audited by its own caller (`admin_user.change_password`,
    // `admin_user.update`, `admin_user.delete`).
    const em = this.emFactory();
    const held = await em.find(Session, {
      $or: [{ adminUserId }, { impersonatorAdminUserId: adminUserId }],
    });
    const sessions =
      options.exceptSessionId === undefined
        ? held
        : held.filter((session) => session.id !== options.exceptSessionId);
    if (sessions.length === 0) return;
    // Rows first, cache keys second. The other order left a window in which a
    // request from a session being revoked found its key gone, read the row
    // that was still there and cached it again — after which the row was
    // deleted and the cache answered for it for up to thirty days.
    const ids = sessions.map((session) => session.id);
    await em.remove(sessions).flush();
    for (const id of ids) {
      await this.redis.del(REDIS_KEY_PREFIX + id);
    }
  }

  /**
   * Feature 040 — stamp activity, throttled to at most once per minute per
   * session (Redis marker) to avoid write amplification on every request.
   *
   * The cached copy of the session is brought up to date with the row, so
   * the idle check `loadSession` makes from the cache sees the same stamp.
   * The update is `XX` and follows a row update that found the row, so it can
   * neither create an entry nor bring back one a revocation removed.
   */
  async touchLastSeen(sessionId: string): Promise<void> {
    // command-coverage-ignore: session lifecycle — refreshes last-seen presence;
    // high-volume auth bookkeeping, not an audited domain write.
    const marker = SEEN_MARKER_PREFIX + sessionId;
    const set = await this.redis.set(marker, '1', 'EX', LAST_SEEN_REFRESH_SECONDS, 'NX');
    if (set === null) return; // touched within the last minute
    const em = this.emFactory();
    const seenAt = this.now();
    const updated = await em.nativeUpdate(Session, { id: sessionId }, { lastSeenAt: seenAt });
    if (updated === 0) return;

    const key = REDIS_KEY_PREFIX + sessionId;
    const cached = await this.redis.get(key);
    const parsed = cached ? parseCacheEntry(cached) : null;
    if (!parsed) return;
    parsed.session.lastSeenAt = seenAt.toISOString();
    const ttl = this.cacheTtlSeconds(new Date(parsed.expiresAt));
    await this.redis.set(key, JSON.stringify(parsed), 'EX', ttl, 'XX');
  }

  /**
   * Feature 040 — distinct customer ids whose session was active within the
   * freshness window, for the admin "online customers" view.
   */
  async listRecentlyActiveCustomers(windowMinutes: number): Promise<string[]> {
    const em = this.emFactory();
    const cutoff = new Date(Date.now() - windowMinutes * 60 * 1000);
    const rows = await em.find(
      Session,
      { customerAccountId: { $ne: null }, lastSeenAt: { $gte: cutoff } },
      { fields: ['customerAccountId'] },
    );
    return [...new Set(rows.map((r) => r.customerAccountId).filter((x): x is string => !!x))];
  }

  private cacheTtlSeconds(expiresAt: Date): number {
    return Math.max(1, Math.floor((expiresAt.getTime() - this.now().getTime()) / 1_000));
  }

  private async cache(session: Session): Promise<void> {
    const ttl = this.cacheTtlSeconds(session.expiresAt);
    const payload: CacheEntry = {
      tokenHash: session.tokenHash,
      expiresAt: session.expiresAt.toISOString(),
      session: serialise(session),
    };
    await this.redis.set(REDIS_KEY_PREFIX + session.id, JSON.stringify(payload), 'EX', ttl);
  }
}

type SerialisedSession = {
  id: string;
  tokenHash: string;
  customerAccountId: string | null;
  adminUserId: string | null;
  impersonatorAdminUserId: string | null;
  expiresAt: string;
  createdAt: string;
  lastSeenAt: string | null;
};

type CacheEntry = { tokenHash: string; expiresAt: string; session: SerialisedSession };

/**
 * A cache entry, or `null` for one this version cannot hold a session to its
 * lifetime from — an entry written before `createdAt` and `lastSeenAt` were
 * cached. `null` sends the read to the database, which refills the entry.
 */
function parseCacheEntry(raw: string): CacheEntry | null {
  const parsed = JSON.parse(raw) as Partial<CacheEntry>;
  const session = parsed.session as Partial<SerialisedSession> | undefined;
  if (
    typeof parsed.tokenHash !== 'string' ||
    typeof parsed.expiresAt !== 'string' ||
    !session ||
    typeof session.createdAt !== 'string' ||
    session.lastSeenAt === undefined
  ) {
    return null;
  }
  return parsed as CacheEntry;
}

function serialise(session: Session): SerialisedSession {
  return {
    id: session.id,
    tokenHash: session.tokenHash,
    customerAccountId: session.customerAccountId ?? null,
    adminUserId: session.adminUserId ?? null,
    impersonatorAdminUserId: session.impersonatorAdminUserId ?? null,
    expiresAt: session.expiresAt.toISOString(),
    createdAt: session.createdAt.toISOString(),
    lastSeenAt: session.lastSeenAt ? session.lastSeenAt.toISOString() : null,
  };
}

function deserialise(s: SerialisedSession): Session {
  const session = new Session();
  session.id = s.id;
  session.tokenHash = s.tokenHash;
  session.customerAccountId = s.customerAccountId;
  session.adminUserId = s.adminUserId;
  session.impersonatorAdminUserId = s.impersonatorAdminUserId;
  session.expiresAt = new Date(s.expiresAt);
  session.createdAt = new Date(s.createdAt);
  session.lastSeenAt = s.lastSeenAt === null ? null : new Date(s.lastSeenAt);
  return session;
}

function deriveKind(session: Pick<Session, 'customerAccountId' | 'adminUserId' | 'impersonatorAdminUserId'>): SessionKind {
  if (session.impersonatorAdminUserId) return 'impersonation';
  if (session.adminUserId) return 'admin';
  return 'customer';
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
