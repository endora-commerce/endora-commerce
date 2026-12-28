import { describe, it, expect } from 'vitest';
import type { z } from 'zod';
import { NEWSLETTER_SETTING_CODES } from '@endora-commerce/contracts';
import { NewsletterProviderAdminService, type SettingsWriter } from './provider-admin.service.js';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import type { NewsletterProviderRegistry } from './provider/provider-registry.js';

class FakeSettings {
  store: Record<string, unknown> = {};
  async get<T>(code: string, _ch: string, schema: z.ZodType<T>): Promise<T> {
    return schema.parse(this.store[code]);
  }
}

class FakeWriter implements SettingsWriter {
  writes: Array<{ code: string; value: unknown }> = [];
  async setValueForAllChannels(code: string, value: unknown): Promise<unknown> {
    this.writes.push({ code, value });
    return undefined;
  }
}

describe('NewsletterProviderAdminService (US7; feature 058)', () => {
  const C = NEWSLETTER_SETTING_CODES;

  function build(store: Record<string, unknown>, configured = true, credential = true) {
    const settings = new FakeSettings();
    settings.store = store;
    const writer = new FakeWriter();
    const providers = {
      resolveProvider: async () => ({ verify: async () => ({ ok: true as const }) }),
      isConfigured: async () => configured,
      hasCredential: async () => credential,
    } as unknown as NewsletterProviderRegistry;
    const svc = new NewsletterProviderAdminService(
      settings as unknown as SettingsReadPort,
      writer,
      providers,
    );
    return { svc, writer };
  }

  it('reads the non-credential sender + throttle config', async () => {
    const { svc } = build({
      [C.SENDER_FROM_EMAIL]: 'n@s.test',
      [C.SENDER_FROM_NAME]: 'Shop',
      [C.RATE_LIMIT_PER_SECOND]: 20,
    });
    const cfg = await svc.getConfig();
    expect(cfg.sender).toEqual({ fromEmail: 'n@s.test', fromName: 'Shop' });
    expect(cfg.rateLimitPerSecond).toBe(20);
    // The credential/SMTP block is no longer part of this surface.
    expect(cfg).not.toHaveProperty('smtp');
    expect(cfg).not.toHaveProperty('provider');
  });

  // Issue #1394 — the campaign screen warns before *Send* from this, the same
  // answer the send itself is refused on.
  it('reports whether a campaign can be sent: a usable provider is configured', async () => {
    expect((await build({}, true).svc.getConfig()).configured).toBe(true);
    expect((await build({}, false).svc.getConfig()).configured).toBe(false);
  });

  it('writes the sender + throttle codes (no SMTP settings)', async () => {
    const { svc, writer } = build({});
    await svc.putConfig(
      {
        sender: { fromEmail: 'a@b.test', fromName: 'N' },
        rateLimitPerSecond: 10,
      },
      { actorAdminUserId: 'admin-1' },
    );
    const codes = writer.writes.map((w) => w.code);
    expect(codes).toContain(C.SENDER_FROM_EMAIL);
    expect(codes).toContain(C.SENDER_FROM_NAME);
    expect(codes).toContain(C.RATE_LIMIT_PER_SECOND);
    // No SMTP connection / password writes (those live in the credential).
    expect(codes.some((c) => c.startsWith('newsletter.smtp'))).toBe(false);
    expect(codes).not.toContain('newsletter.provider');
  });

  // Issue #3179 — the console sink stands in for a missing credential and reaches no mailbox.
  it('tests the chosen credential, and says so when none is chosen', async () => {
    expect(await build({}).svc.test()).toEqual({ ok: true });
    expect(await build({}, true, false).svc.test()).toMatchObject({ ok: false, reason: 'not_configured' });
  });
});
