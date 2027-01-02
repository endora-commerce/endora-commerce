import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { PWA_SETTING_CODES, type PushSubscriptionRef } from '@endora-commerce/contracts';

// Mock the web-push library so we can script statusCodes. web-push 4 is ESM-only with named
// exports and no default, so the factory has the named exports `web-push.ts` takes from it.
const sendNotification = vi.fn();
vi.mock('web-push', () => ({
  sendNotification: (...args: unknown[]) => sendNotification(...args),
  generateVAPIDKeys: vi.fn(),
}));

const { WebPushProvider } = await import(
  './web-push-provider.js'
);

function settingsWith(keys: Record<string, string>) {
  return {
    async get<T>(code: string, _channelId: string, schema: z.ZodType<T>): Promise<T> {
      return schema.parse(keys[code] ?? '');
    },
  };
}

const SUB: PushSubscriptionRef = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  keys: { p256dh: 'p', auth: 'a' },
  provider: 'web_push',
  salesChannelId: 'c1',
};

const CONFIGURED = settingsWith({
  [PWA_SETTING_CODES.VAPID_PUBLIC_KEY]: 'PUB',
  [PWA_SETTING_CODES.VAPID_PRIVATE_KEY]: 'PRIV',
});

describe('WebPushProvider (feature 046)', () => {
  afterEach(() => sendNotification.mockReset());

  it('reports not configured when VAPID keys are missing', async () => {
    const provider = new WebPushProvider(settingsWith({}), 'mailto:x@y.z');
    expect(await provider.isConfigured('c1')).toBe(false);
    const result = await provider.send(SUB, { title: 't', body: 'b' });
    expect(result).toEqual({ ok: false, gone: false, error: 'vapid_unconfigured', retryable: false });
  });

  it('maps a 2xx to ok', async () => {
    sendNotification.mockResolvedValue({ statusCode: 201 });
    const provider = new WebPushProvider(CONFIGURED, 'mailto:x@y.z');
    expect(await provider.send(SUB, { title: 't', body: 'b' })).toEqual({ ok: true });
  });

  it('maps 404/410 to gone (prune)', async () => {
    sendNotification.mockRejectedValue(Object.assign(new Error('gone'), { statusCode: 410 }));
    const provider = new WebPushProvider(CONFIGURED, 'mailto:x@y.z');
    expect(await provider.send(SUB, { title: 't', body: 'b' })).toEqual({ ok: false, gone: true });
  });

  // web-push 4 rejects a non-2xx push-service answer with its own `WebPushError`, an
  // `Error` subclass carrying `statusCode`. Use the package's real class, not a look-alike.
  it.each([404, 410])('maps the real WebPushError with status %i to gone (prune)', async (status) => {
    const { WebPushError } = await vi.importActual<typeof import('web-push')>('web-push');
    sendNotification.mockRejectedValue(
      new WebPushError('Received unexpected response code', status, {}, '', SUB.endpoint),
    );
    const provider = new WebPushProvider(CONFIGURED, 'mailto:x@y.z');
    expect(await provider.send(SUB, { title: 't', body: 'b' })).toEqual({ ok: false, gone: true });
  });

  it('maps 429/5xx to retryable', async () => {
    sendNotification.mockRejectedValue(Object.assign(new Error('boom'), { statusCode: 503 }));
    const provider = new WebPushProvider(CONFIGURED, 'mailto:x@y.z');
    const result = await provider.send(SUB, { title: 't', body: 'b' });
    expect(result).toMatchObject({ ok: false, gone: false, retryable: true });
  });

  it('maps other 4xx to non-retryable failure', async () => {
    sendNotification.mockRejectedValue(Object.assign(new Error('bad'), { statusCode: 400 }));
    const provider = new WebPushProvider(CONFIGURED, 'mailto:x@y.z');
    const result = await provider.send(SUB, { title: 't', body: 'b' });
    expect(result).toMatchObject({ ok: false, gone: false, retryable: false });
  });
});
