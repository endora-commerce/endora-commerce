import { describe, expect, it, vi } from 'vitest';
import { CommandBus, type Command, type CommandContext } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { enterSystemScope, type AuditPort } from '@endora-commerce/platform/kernel';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { manifest } from '../manifest.js';
import { registerModule } from './index.js';
import { ErasureService, FORMS_ERASE_FOR_ACCOUNT_ACTION, eraseForAccountCommand } from './services/erasure-service.js';

/**
 * `specs/189-command-middleware/` D-296.13, FR-066 (T102): the erasure of an
 * anonymised account's entries (`specs/170-forms-module/` FR-047) runs from an
 * event and a reconciliation, with no field set behind it. The manifest lists
 * it in `erasureActions`; the module asks the kernel for its grant while it
 * registers and closes over it, so the composed bus binds the Command and a
 * deployment's catch-all `admit` does not refuse it.
 */
const ERASURE = { action: FORMS_ERASE_FOR_ACCOUNT_ACTION, moduleId: 'forms' } as const;
const ACCOUNT_ID = '00000000-0000-4000-8000-00000000f099';

function erasureBus(grants: ReturnType<typeof sealedErasureGrants>): CommandBus {
  const orm = { em: { fork: () => ({}) } } as unknown as ConstructorParameters<typeof CommandBus>[0];
  return new CommandBus(orm, {} as AuditPort, new EventBus(), { erasureGrants: grants.registry });
}

describe('forms — the erasure grant (189 D-296.13, T102)', () => {
  it('lists the erasure in its manifest erasureActions, and nothing else', () => {
    expect(manifest.erasureActions).toEqual([FORMS_ERASE_FOR_ACCOUNT_ACTION]);
    expect(FORMS_ERASE_FOR_ACCOUNT_ACTION).toBe('forms.entries.erase_for_account');
  });

  it('asks for the grant of its own declared erasure while it registers, and for no other', () => {
    const grants = sealedErasureGrants((manifest.erasureActions ?? []).map((action) => ({ action, moduleId: 'forms' })));
    const asked = vi.spyOn(grants.registry, 'grant');
    const composed = composeModuleForTest({ module: { id: 'forms', registerModule }, erasureGrantRegistry: grants.registry });
    try {
      expect(asked.mock.calls).toEqual([['forms', FORMS_ERASE_FOR_ACCOUNT_ACTION]]);
      expect(asked.mock.results[0]?.value).toBe(grants.grantOf(FORMS_ERASE_FOR_ACCOUNT_ACTION));
    } finally {
      composed.dispose();
    }
  });

  it('carries the grant on the Command it builds; without it the bus refuses COMMAND_ERASURE_UNBOUND', async () => {
    const grants = sealedErasureGrants([ERASURE]);
    const grant = grants.grantOf(ERASURE.action);
    const { erasure, ...unbound } = eraseForAccountCommand(ACCOUNT_ID, { erasure: grant });
    expect(erasure).toBe(grant);
    const bus = erasureBus(grants);
    await expect(enterSystemScope('test', () => bus.run(unbound))).rejects.toMatchObject({
      code: 'COMMAND_ERASURE_UNBOUND',
    });
  });

  it('runs the erasure from the event with the grant it was given', async () => {
    const grant = sealedErasureGrants([ERASURE]).grantOf(ERASURE.action);
    const ran: Command<unknown>[] = [];
    const service = new ErasureService({
      emFactory: () => ({}) as CommandContext['em'],
      commandBus: {
        run: async (command: Command<unknown>) => {
          ran.push(command);
          return 1;
        },
      } as unknown as CommandBus,
      customerAccounts: { findByIds: async () => [] },
      erasure: grant,
    });
    await expect(service.eraseForAccount(ACCOUNT_ID)).resolves.toBe(1);
    expect(ran.map((command) => [command.action, command.objectId, command.erasure])).toEqual([[ERASURE.action, ACCOUNT_ID, grant]]);
  });
});
