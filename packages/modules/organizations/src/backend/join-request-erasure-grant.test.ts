import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { enterSystemScope, type AuditPort } from '@endora-commerce/platform/kernel';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { manifest } from '../manifest.js';
import { ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION, makeEraseJoinRequestTextsCommand } from './commands/join-request-transitions.command.js';
import { JoinRequestService, type JoinRequestServiceDeps } from './services/join-request-service.js';

/**
 * `specs/189-command-middleware/` D-296.13 (issue #2189, #2224 review): the
 * erasure of a join request's free texts (`specs/191-membership-join-requests/`
 * R-19) runs as the root Command of the `customer_account.anonymized.v1`
 * subscriber, with no field set behind it. The manifest lists it in
 * `erasureActions`; the module asks the kernel for its grant while it registers
 * and closes over it, so the composed bus binds the Command and a deployment's
 * catch-all `admit` does not refuse it. That `registerModule` asks for the
 * grant and hands it to the composed service is the integration test's
 * (`backend/test/integration/customers/manifest-erasure-admission.test.ts`):
 * `composeModuleForTest` mounts no policy registry, which this module binds.
 */
const ERASURE = { action: ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION, moduleId: 'organizations' } as const;
const ACCOUNT_ID = '00000000-0000-4000-8000-0000000191e1';
const REQUESTS = ['00000000-0000-4000-8000-0000000191e2', '00000000-0000-4000-8000-0000000191e3'];

function erasureBus(grants: ReturnType<typeof sealedErasureGrants>): CommandBus {
  const orm = { em: { fork: () => ({}) } } as unknown as MikroORM;
  return new CommandBus(orm, {} as AuditPort, new EventBus(), { erasureGrants: grants.registry });
}

describe('organizations — the join request text erasure grant (189 D-296.13, #2189)', () => {
  it('lists the erasure in its manifest erasureActions, and nothing else', () => {
    expect(manifest.erasureActions).toEqual([ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION]);
    expect(ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION).toBe('organization.join_request.erase_texts');
  });

  it('carries the grant on the Command it builds; without it the bus refuses COMMAND_ERASURE_UNBOUND', async () => {
    const grants = sealedErasureGrants([ERASURE]);
    const grant = grants.grantOf(ERASURE.action);
    const { erasure, ...unbound } = makeEraseJoinRequestTextsCommand({ requestId: REQUESTS[0]!, erasure: grant });
    expect(erasure).toBe(grant);
    const bus = erasureBus(grants);
    await expect(enterSystemScope('test', () => bus.run(unbound))).rejects.toMatchObject({ code: 'COMMAND_ERASURE_UNBOUND' });
  });

  it("runs one erasure per request from the anonymisation subscriber, each with the grant it was given", async () => {
    const grant = sealedErasureGrants([ERASURE]).grantOf(ERASURE.action);
    const ran: Command<unknown>[] = [];
    const service = new JoinRequestService({
      erasure: grant,
      emFactory: () => ({ find: async () => REQUESTS.map((id) => ({ id })) }) as unknown as EntityManager,
      commandBus: () => ({
        run: async <T>(command: Command<T>): Promise<T> => {
          ran.push(command as Command<unknown>);
          return { erased: true } as T;
        },
      }),
    } as unknown as JoinRequestServiceDeps);

    await service.onAccountAnonymized(ACCOUNT_ID);

    expect(ran.map((command) => [command.action, command.objectId, command.erasure])).toEqual(
      REQUESTS.map((id) => [ERASURE.action, id, grant]),
    );
  });
});
