// The request limit's two variables are read by `buildServer` itself, so every
// published entry point gets them without wiring of its own.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildServer } from '../composition/index.js';
import type * as LoggingModule from '../kernel/logging.js';
import type { BuildServerOptions } from './server.js';

const { warned } = vi.hoisted(() => ({ warned: [] as string[] }));

// `buildServer` points the platform's logger at the server's own before it
// registers the limiter: the one moment a test can reach that logger.
vi.mock('../kernel/logging.js', async (importOriginal) => {
  const original = await importOriginal<typeof LoggingModule>();
  return {
    ...original,
    attachPlatformLogger: (logger: LoggingModule.PlatformLogger): (() => void) => {
      vi.spyOn(logger, 'warn').mockImplementation((...args: unknown[]) => {
        warned.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
      });
      return original.attachPlatformLogger(logger);
    },
  };
});

let app: FastifyInstance | undefined;

beforeEach(() => {
  warned.length = 0;
  vi.stubEnv('BACKEND_RATE_LIMIT_MAX', undefined);
  vi.stubEnv('BACKEND_RATE_LIMIT_DISABLED', undefined);
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.unstubAllEnvs();
});

/** The limit a response states, or `null` when no limiter answered. */
async function statedLimit(
  options: Pick<BuildServerOptions, 'rateLimitMax' | 'disableRateLimit'> = {},
): Promise<number | null> {
  app = await buildServer({
    sessionCookieSecret: 'test-secret-do-not-use-in-production',
    openApi: { title: 'request limit test', version: 'test', serverUrl: 'http://localhost' },
    ...options,
    modules: [
      (instance): void => {
        instance.get('/test-limit', async () => ({ ok: true }));
      },
    ],
  });
  const stated = (await app.inject({ method: 'GET', url: '/test-limit' })).headers['x-ratelimit-limit'];
  return stated === undefined ? null : Number(stated);
}

describe('buildServer request limit', () => {
  it('is 1000 a minute with neither an option nor a variable', async () => {
    expect(await statedLimit()).toBe(1000);
    expect(warned).toEqual([]);
  });

  it('reads BACKEND_RATE_LIMIT_MAX by itself', async () => {
    vi.stubEnv('BACKEND_RATE_LIMIT_MAX', '12000');
    expect(await statedLimit()).toBe(12000);
    expect(warned).toEqual([]);
  });

  it.each(['true', '1'])('is off with BACKEND_RATE_LIMIT_DISABLED=%s', async (value) => {
    vi.stubEnv('BACKEND_RATE_LIMIT_DISABLED', value);
    expect(await statedLimit()).toBeNull();
  });

  it.each(['', 'false', '0'])('stays on, silently, with BACKEND_RATE_LIMIT_DISABLED=%j', async (value) => {
    vi.stubEnv('BACKEND_RATE_LIMIT_DISABLED', value);
    expect(await statedLimit()).toBe(1000);
    expect(warned).toEqual([]);
  });

  it('stays on and says so with an unreadable BACKEND_RATE_LIMIT_DISABLED', async () => {
    vi.stubEnv('BACKEND_RATE_LIMIT_DISABLED', 'yes');
    expect(await statedLimit()).toBe(1000);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('BACKEND_RATE_LIMIT_DISABLED');
  });

  it.each(['0', '-5', '1.5', '10k', 'Infinity', '1e4', '99999999999999999999'])(
    'warns about BACKEND_RATE_LIMIT_MAX=%s and applies the default',
    async (value) => {
      vi.stubEnv('BACKEND_RATE_LIMIT_MAX', value);
      expect(await statedLimit()).toBe(1000);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain('BACKEND_RATE_LIMIT_MAX');
      expect(warned[0]).toContain('1000');
    },
  );

  it('takes an empty BACKEND_RATE_LIMIT_MAX as not set', async () => {
    vi.stubEnv('BACKEND_RATE_LIMIT_MAX', '');
    expect(await statedLimit()).toBe(1000);
    expect(warned).toEqual([]);
  });

  // Issue #3742 — the admin is another origin (`VITE_API_BASE_URL`), and `Retry-After` is not a
  // CORS-safelisted response header: unexposed, a browser hides from the admin the very pause a
  // refusal asks for, and a screen that retries can only guess it.
  it('lets a cross-origin client read the Retry-After of a refusal', async () => {
    app = await buildServer({
      sessionCookieSecret: 'test-secret-do-not-use-in-production',
      openApi: { title: 'request limit test', version: 'test', serverUrl: 'http://localhost' },
      rateLimitMax: 1,
      modules: [
        (instance): void => {
          instance.get('/test-limit', async () => ({ ok: true }));
        },
      ],
    });
    const origin = 'http://localhost:3002';
    await app.inject({ method: 'GET', url: '/test-limit', headers: { origin } });
    const refused = await app.inject({ method: 'GET', url: '/test-limit', headers: { origin } });
    expect(refused.statusCode).toBe(429);
    expect(refused.headers['retry-after']).toBeDefined();
    const exposed = String(refused.headers['access-control-expose-headers'] ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase());
    expect(exposed).toContain('retry-after');
  });

  describe('a given option wins over both variables', () => {
    beforeEach(() => {
      vi.stubEnv('BACKEND_RATE_LIMIT_MAX', '7');
      vi.stubEnv('BACKEND_RATE_LIMIT_DISABLED', 'true');
    });

    it('rateLimitMax', async () => {
      expect(await statedLimit({ rateLimitMax: 50 })).toBe(50);
    });

    it('disableRateLimit: true', async () => {
      expect(await statedLimit({ disableRateLimit: true })).toBeNull();
    });

    it('disableRateLimit: false keeps the default limit', async () => {
      expect(await statedLimit({ disableRateLimit: false })).toBe(1000);
    });
  });
});
