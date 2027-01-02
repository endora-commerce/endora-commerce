import { describe, expect, it, vi } from 'vitest';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { NewsletterConfirmationSendCleanupService } from './services/confirmation-send-cleanup.service.js';
import { startNewsletterMaintenance } from './workers/newsletter-maintenance.js';
import { registerModule, type NewsletterCradle } from './index.js';

vi.mock('./workers/newsletter-maintenance.js', () => ({
  NEWSLETTER_ERASURE_SCOPE_REASON: 'test',
  startNewsletterMaintenance: vi.fn(async () => false),
}));

describe('newsletter maintenance composition', () => {
  it('registers its cleanup service and passes that instance to the daily worker', async () => {
    const routes: Array<(app: unknown) => unknown> = [];
    const registrations: Record<string, (cradle: NewsletterCradle) => unknown> = {};
    const emFactory = vi.fn(() => ({} as EntityManager));
    const commandBus = {} as CommandBus;
    const cradle = {
      emFactory,
      commandBus,
      newsletterStorefrontRevalidator: { setLogger: vi.fn() },
      newsletter: vi.fn(),
      processRunsWorkers: false,
      moduleQueueRedis: undefined,
    } as unknown as NewsletterCradle;
    const pass = { runOnce: vi.fn() };
    const noop = (): void => undefined;
    const ctx = {
      asFunction: (factory: (cradle: NewsletterCradle) => unknown) => ({ singleton: () => factory }),
      di: {
        register: (values: Record<string, (cradle: NewsletterCradle) => unknown>) => Object.assign(registrations, values),
        providePort: noop,
      },
      merge: { participate: noop },
      erasureGrant: noop,
      erasurePass: () => pass,
      subscribe: noop,
      onBoot: noop,
      routes: (route: (app: unknown) => unknown) => routes.push(route),
      cradle: () => cradle,
      log: { warn: vi.fn() },
    } as unknown as ModuleContext;

    registerModule(ctx);
    const factory = registrations['newsletterConfirmationSendCleanupService'];
    expect(factory).toBeDefined();
    const cleanup = factory!(cradle);
    expect(cleanup).toBeInstanceOf(NewsletterConfirmationSendCleanupService);
    (cradle as { newsletterConfirmationSendCleanupService: unknown }).newsletterConfirmationSendCleanupService = cleanup;
    for (const route of routes) await route({ log: {}, addHook: noop });

    expect(startNewsletterMaintenance).toHaveBeenCalledWith(
      expect.objectContaining({ deps: expect.objectContaining({ cleanup, erasure: pass }) }),
    );
  });
});
