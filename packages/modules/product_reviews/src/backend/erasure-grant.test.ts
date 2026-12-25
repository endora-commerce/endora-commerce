import { describe, expect, it, vi } from 'vitest';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { enterSystemScope, type AuditPort } from '@endora-commerce/platform/kernel';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { manifest } from '../manifest.js';
import { eraseReviewPersonalDataCommand, PRODUCT_REVIEW_ERASE_PERSONAL_DATA_ACTION } from './commands/review-erasure.command.js';
import { registerModule } from './index.js';

/**
 * `specs/189-command-middleware/` D-296.13 — the erasure of an anonymised account's reviews is a
 * declared erasure: the module asks for the grant of its own action, and the bus refuses the Command
 * without it (`specs/215-product-reviews/` T021). What it erases is held against Postgres in
 * `backend/test/integration/product_reviews/erasure.test.ts`.
 */
const ERASURE = { action: PRODUCT_REVIEW_ERASE_PERSONAL_DATA_ACTION, moduleId: 'product_reviews' } as const;
const ACCOUNT_ID = '00000000-0000-4000-8000-00000000f215';

describe('product_reviews — the erasure grant', () => {
  it('asks for the grant of its own declared erasure while it registers, and for no other', () => {
    expect(manifest.erasureActions).toEqual([ERASURE.action]);
    const grants = sealedErasureGrants([ERASURE]);
    const asked = vi.spyOn(grants.registry, 'grant');
    const composed = composeModuleForTest({
      module: { id: 'product_reviews', registerModule },
      erasureGrantRegistry: grants.registry,
    });
    try {
      expect(asked.mock.calls).toEqual([['product_reviews', ERASURE.action]]);
    } finally {
      composed.dispose();
    }
  });

  it('is refused COMMAND_ERASURE_UNBOUND without the grant', async () => {
    const grants = sealedErasureGrants([ERASURE]);
    const { erasure, ...unbound } = eraseReviewPersonalDataCommand(ACCOUNT_ID, grants.grantOf(ERASURE.action));
    expect(erasure).toBe(grants.grantOf(ERASURE.action));
    const orm = { em: { fork: () => ({}) } } as unknown as ConstructorParameters<typeof CommandBus>[0];
    const bus = new CommandBus(orm, {} as AuditPort, new EventBus(), { erasureGrants: grants.registry });
    await expect(enterSystemScope('test', () => bus.run(unbound))).rejects.toMatchObject({ code: 'COMMAND_ERASURE_UNBOUND' });
  });

  it('names a run in the audit, never the account', () => {
    const grant = sealedErasureGrants([ERASURE]).grantOf(ERASURE.action);
    const [first, second] = [eraseReviewPersonalDataCommand(ACCOUNT_ID, grant), eraseReviewPersonalDataCommand(ACCOUNT_ID, grant)];
    expect(first.objectId).not.toBe(ACCOUNT_ID);
    expect(first.objectId).not.toBe(second.objectId);
  });
});
