import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { enterSystemScope, type AuditPort } from '@endora-commerce/platform/kernel';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { manifest } from '../manifest.js';
import {
  NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION,
  makeEraseSubscribersForAccountCommand,
} from './commands/erase-subscribers-for-account.command.js';
import { registerModule } from './index.js';
import { NewsletterErasureService } from './services/erasure.service.js';

/**
 * `specs/189-command-middleware/` D-296.13, FR-066 (issue #2189): the erasure
 * of an anonymised account's subscribers (`specs/196-newsletter-consents/`
 * FR-029) runs from an event and a daily reconciliation, with no field set
 * behind it. The manifest lists it in `erasureActions`; the module asks the
 * kernel for its grant while it registers and closes over it, so the composed
 * bus binds the Command and a deployment's catch-all `admit` does not refuse it.
 */
const ERASURE = { action: NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION, moduleId: 'newsletter' } as const;
const ACCOUNT_ID = '00000000-0000-4000-8000-00000000e189';
/** Issue #3755 — the proof archive the erasure hands its subscribers to; never reached here. */
const PROOFS = {
  archiveBeforeDelete: async () => ({ archived: 0, alreadyArchived: 0, notArchived: 0, reason: null, noticeIds: [] }),
};

/** A bus that binds `grants`; refusals come before any transaction, so the ORM is never reached. */
function erasureBus(grants: ReturnType<typeof sealedErasureGrants>): CommandBus {
  const orm = { em: { fork: () => ({}) } } as unknown as MikroORM;
  return new CommandBus(orm, {} as AuditPort, new EventBus(), { erasureGrants: grants.registry });
}

describe('newsletter — the erasure grant (189 D-296.13, #2189)', () => {
  it('lists the erasure in its manifest erasureActions, and nothing else', () => {
    expect(manifest.erasureActions).toEqual([NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION]);
    expect(NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION).toBe('newsletter_subscriber.erase_for_account');
  });

  it('asks for the grant of its own declared erasure while it registers, and for no other', () => {
    const grants = sealedErasureGrants((manifest.erasureActions ?? []).map((action) => ({ action, moduleId: 'newsletter' })));
    const asked = vi.spyOn(grants.registry, 'grant');
    const composed = composeModuleForTest({ module: { id: 'newsletter', registerModule }, erasureGrantRegistry: grants.registry });
    try {
      expect(asked.mock.calls).toEqual([['newsletter', NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION]]);
      expect(asked.mock.results[0]?.value).toBe(grants.grantOf(NEWSLETTER_ERASE_FOR_ACCOUNT_ACTION));
    } finally {
      composed.dispose();
    }
  });

  it('carries the grant on the Command it builds; without it the bus refuses COMMAND_ERASURE_UNBOUND', async () => {
    const grants = sealedErasureGrants([ERASURE]);
    const grant = grants.grantOf(ERASURE.action);
    const { erasure, ...unbound } = makeEraseSubscribersForAccountCommand({ customerAccountId: ACCOUNT_ID, erasure: grant, archive: PROOFS });
    expect(erasure).toBe(grant);
    const bus = erasureBus(grants);
    await expect(enterSystemScope('test', () => bus.run(unbound))).rejects.toMatchObject({ code: 'COMMAND_ERASURE_UNBOUND' });
  });

  it('runs the erasure from the event with the grant it was given', async () => {
    const grant = sealedErasureGrants([ERASURE]).grantOf(ERASURE.action);
    const ran: Command<unknown>[] = [];
    const dispatched: string[] = [];
    const service = new NewsletterErasureService({
      emFactory: () => ({}) as EntityManager,
      commandBus: {
        run: async (command: Command<unknown>) => {
          ran.push(command);
          return { deletedSubscribers: 1, deletedConsentRecords: 0, noticeIds: ['n-1'] };
        },
      } as unknown as CommandBus,
      customerAccounts: { findByIds: async () => [] },
      links: { releaseHeldByAnother: async () => new Set() },
      erasure: grant,
      proofs: PROOFS,
      notices: { dispatch: async (ids) => void dispatched.push(...ids) },
    });
    await expect(service.eraseForAccount(ACCOUNT_ID)).resolves.toBe(1);
    expect(ran.map((command) => [command.action, command.objectId, command.erasure])).toEqual([[ERASURE.action, ACCOUNT_ID, grant]]);
    // Issue #3755 — the notices the erasure queued go out once it has committed.
    expect(dispatched).toEqual(['n-1']);
  });
});
