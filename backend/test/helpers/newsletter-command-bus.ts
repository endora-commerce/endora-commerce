import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  createSubscriberErasureArchive,
  type SubscriberErasureArchive,
} from '../../../packages/modules/newsletter/dist/backend/services/subscriber-consent-proofs.js';
import { transactionBoundCommandBus } from './sales-channels-service.js';

/**
 * The Command Bus a `setupTestDb` newsletter suite hands the newsletter
 * services: the subscriber writes are Commands since issue #1381, the tag,
 * custom-field, e-mail block, campaign and automation writes since #1395.
 *
 * It is {@link transactionBoundCommandBus} — the real bus, its transaction a
 * savepoint inside the test's own — with each run opened in a system scope:
 * these suites exercise the services directly, as the storefront's anonymous
 * routes and the workers do, and those run in system scope too. The bus still
 * resolves the actor, records the one entry and buffers the event itself.
 */
export function newsletterTestCommandBus(em: () => EntityManager, audit?: AuditPort): CommandBus {
  const bus = transactionBoundCommandBus(em, audit ?? new AuditLogService(em), new EventBus());
  return {
    run: (command) => withSystemScope('newsletter integration test: a subscriber write', () => bus.run(command)),
  } as CommandBus;
}

/**
 * Issue #3755 — the erasure a `setupTestDb` newsletter suite hands a hand-built
 * `NewsletterSubscriberAdminService`: an archive that keeps nothing, as without an
 * encryption key, so a delete goes ahead and queues no notice. What a delete keeps
 * is `consent-proof-erasure.test.ts`'s, on the composed container.
 */
export function newsletterTestErasure(): {
  readonly proofs: SubscriberErasureArchive;
  readonly notices: { dispatch(ids: readonly string[]): Promise<void> };
  readonly proofKept: () => boolean;
} {
  return {
    proofs: createSubscriberErasureArchive({
      archive: async (_em, records) => ({
        archived: 0,
        alreadyArchived: 0,
        notArchived: records.length,
        reason: records.length > 0 ? 'no_encryption_key' : null,
        proofs: [],
        latestDeleteAfter: null,
      }),
      canArchiveNewsletterProofs: () => false,
    }),
    notices: { dispatch: async () => undefined },
    proofKept: () => false,
  };
}
