import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { enterSystemScope, type AuditPort } from '@endora-commerce/platform/kernel';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { manifest } from '../manifest.js';
import { registerModule } from './index.js';
import {
  RETURNS_ERASE_PERSONAL_DATA_ACTION,
  ReturnErasureService,
  eraseReturnPersonalDataCommand,
} from './services/return-erasure-service.js';
import { GuestDataErasure, RETURNS_GUEST_DATA_ERASE_ACTION } from './services/guest/guest-erasure.js';

/**
 * `specs/189-command-middleware/` D-296.13, FR-066 (T102): the erasure of an
 * anonymised account's return-case data (`specs/180-off-platform-complaints/`
 * FR-B43) runs from an event and the daily sweep, with no field set behind it.
 * The manifest lists it in `erasureActions`; the module asks the kernel for its
 * grant while it registers and closes over it, so the composed bus binds the
 * Command and a deployment's catch-all `admit` does not refuse it.
 */
const ERASURE = { action: RETURNS_ERASE_PERSONAL_DATA_ACTION, moduleId: 'returns' } as const;
const ACCOUNT_ID = '00000000-0000-4000-8000-00000000f099';
const noFiles = async (): Promise<void> => undefined;

function erasureBus(grants: ReturnType<typeof sealedErasureGrants>): CommandBus {
  const orm = { em: { fork: () => ({}) } } as unknown as ConstructorParameters<typeof CommandBus>[0];
  return new CommandBus(orm, {} as AuditPort, new EventBus(), { erasureGrants: grants.registry });
}

describe('returns — the erasure grant (189 D-296.13, T102)', () => {
  it('lists its two erasures in its manifest erasureActions, and nothing else', () => {
    expect(manifest.erasureActions).toEqual([RETURNS_ERASE_PERSONAL_DATA_ACTION, RETURNS_GUEST_DATA_ERASE_ACTION]);
    expect(RETURNS_ERASE_PERSONAL_DATA_ACTION).toBe('return_case.erase_personal_data');
    expect(RETURNS_GUEST_DATA_ERASE_ACTION).toBe('return_case.guest_data.erase');
  });

  it('asks for the grants of its own declared erasures while it registers, and for no other', () => {
    const grants = sealedErasureGrants((manifest.erasureActions ?? []).map((action) => ({ action, moduleId: 'returns' })));
    const asked = vi.spyOn(grants.registry, 'grant');
    const composed = composeModuleForTest({ module: { id: 'returns', registerModule }, erasureGrantRegistry: grants.registry });
    try {
      expect(asked.mock.calls).toEqual([
        ['returns', RETURNS_ERASE_PERSONAL_DATA_ACTION],
        ['returns', RETURNS_GUEST_DATA_ERASE_ACTION],
      ]);
      expect(asked.mock.results[0]?.value).toBe(grants.grantOf(RETURNS_ERASE_PERSONAL_DATA_ACTION));
      expect(asked.mock.results[1]?.value).toBe(grants.grantOf(RETURNS_GUEST_DATA_ERASE_ACTION));
    } finally {
      composed.dispose();
    }
  });

  it('carries the grant on the Command it builds; without it the bus refuses COMMAND_ERASURE_UNBOUND', async () => {
    const grants = sealedErasureGrants([ERASURE]);
    const grant = grants.grantOf(ERASURE.action);
    const { erasure, ...unbound } = eraseReturnPersonalDataCommand(ACCOUNT_ID, new Date(), noFiles, grant);
    expect(erasure).toBe(grant);
    const bus = erasureBus(grants);
    await expect(enterSystemScope('test', () => bus.run(unbound))).rejects.toMatchObject({ code: 'COMMAND_ERASURE_UNBOUND' });
  });

  it('runs the erasure from the event with the grant it was given', async () => {
    const grant = sealedErasureGrants([ERASURE]).grantOf(ERASURE.action);
    const ran: Command<unknown>[] = [];
    const service = new ReturnErasureService({
      // One case still holds the account's data, so the cheap look runs the Command.
      emFactory: () => ({ count: async () => 1, find: async () => [] }) as unknown as EntityManager,
      commandBus: {
        run: async <T>(command: Command<T>): Promise<T> => {
          ran.push(command as Command<unknown>);
          return 1 as T;
        },
      },
      customerAccounts: { findByIds: async () => [], findByEmail: async () => null },
      emailDeliveries: { anonymizeForRecipient: async () => 0 },
      storage: { getForBackend: async () => ({}) as never },
      erasure: grant,
      refundStatements: { clear: async () => undefined },
    });
    await expect(service.eraseForAccount(ACCOUNT_ID)).resolves.toBe(1);
    expect(ran.map((command) => [command.action, command.objectId, command.erasure])).toEqual([[ERASURE.action, ACCOUNT_ID, grant]]);
  });

  it('runs the guest erasure (sweep and request) with the grant it was given', async () => {
    const grant = sealedErasureGrants([{ action: RETURNS_GUEST_DATA_ERASE_ACTION, moduleId: 'returns' }]).grantOf(
      RETURNS_GUEST_DATA_ERASE_ACTION,
    );
    const ran: Command<unknown>[] = [];
    const guest = new GuestDataErasure({
      // One due guest case on the first read, none on the second.
      emFactory: () => ({ find: vi.fn().mockResolvedValueOnce([{ id: 'case-1' }]).mockResolvedValue([]) }) as unknown as EntityManager,
      commandBus: {
        run: async <T>(command: Command<T>): Promise<T> => {
          ran.push(command as Command<unknown>);
          return new Date() as T;
        },
      },
      storage: { getForBackend: async () => ({}) as never },
      retentionDays: async () => 90,
      erasure: grant,
    });
    await expect(guest.sweep(new Date())).resolves.toBe(1);
    expect(ran.map((command) => [command.action, command.objectId, command.erasure])).toEqual([
      [RETURNS_GUEST_DATA_ERASE_ACTION, 'case-1', grant],
    ]);
  });
});
