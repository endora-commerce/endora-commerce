import { definePolicyPoint, POLICY_BUDGET_MIN_MS, toPolicyPointDeclaration } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CommandBus } from '../../commands/command-bus.js';
import { EventBus } from '../../events/bus.js';
import { withSystemScope } from '../../tenancy/escape-hatch.js';
import { currentPolicyParticipant, PolicyParticipantWriteError } from './frame.js';
import { PolicyRegistry } from './registry.js';

/**
 * `specs/188-policy-points/` T012 (FR-005, research R-7): a participant
 * decides and never writes. Inside its frame the two sanctioned write paths —
 * `CommandBus.run` and `EventBus.emit` — refuse, and the participant counts as
 * failed `write-attempt` even when it catches the refusal.
 */

const REF = definePolicyPoint({
  id: 'owner.vote',
  combiner: 'commutative',
  input: z.object({}),
  verdict: z.object({ ok: z.boolean() }),
  decision: z.boolean(),
  combine: (outcomes) => outcomes.every((o) => o.verdict.ok),
  defaultReasonCodes: [],
  onParticipantFailure: () => ({ ok: false }),
});
const REASON = 'A fixture participant that tries to write while it decides.';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('the participant frame (188 T012)', () => {
  it('refuses CommandBus.run and EventBus.emit inside a participant, and traces write-attempt', async () => {
    const events = new EventBus();
    const bus = new CommandBus({} as never, {} as never, events);
    const caught: unknown[] = [];
    const seen: unknown[] = [];
    const registry = new PolicyRegistry();
    const evaluator = registry.definePoint('owner', REF, { default: () => ({ ok: true }) });
    registry.registerParticipants('acme_run', [
      {
        id: 'runs',
        point: REF,
        decide: async () => {
          seen.push(currentPolicyParticipant());
          await bus.run({ action: 'acme.write', objectType: 'acme', objectId: null, run: async () => undefined } as never);
          return { ok: true };
        },
      },
    ]);
    registry.registerParticipants('acme_emit', [
      {
        id: 'emits',
        point: REF,
        decide: () => {
          try {
            events.emit('acme.happened', { eventId: 'e', occurredAt: 'now' });
          } catch (error) {
            caught.push(error);
          }
          return { ok: true };
        },
      },
    ]);
    registry.seal(
      {
        policyPoints: [{ moduleId: 'owner', ...toPolicyPointDeclaration(REF) }],
        policyContributions: ['acme_run#runs', 'acme_emit#emits'].map((key) => {
          const [moduleId, id] = key.split('#') as [string, string];
          return { moduleId, point: REF.id, id, reasonCodes: [], reason: REASON };
        }),
        moduleDependencies: {},
      },
      { origins: { owner: 'core', acme_run: 'deployment', acme_emit: 'deployment' }, installedPackageNames: {} },
    );

    const result = await withSystemScope('purity test', () => evaluator.evaluate({}));
    expect(result.decision).toBe(false);
    const failures = Object.fromEntries(result.trace.filter((e) => e.outcome === 'failed').map((e) => [e.moduleId, e.failure]));
    expect(failures).toEqual({ acme_emit: 'write-attempt', acme_run: 'write-attempt' });
    expect(caught[0]).toBeInstanceOf(PolicyParticipantWriteError);
    expect((caught[0] as Error).message).toMatch(/acme_emit.*emits.*owner\.vote/);
    expect(seen).toEqual([{ moduleId: 'acme_run', participantId: 'runs', pointId: 'owner.vote' }]);
  });

  it('closes the frame when the participant settles: work it scheduled for later may write', async () => {
    const events = new EventBus();
    const registry = new PolicyRegistry();
    const evaluator = registry.definePoint('owner', REF, { default: () => ({ ok: true }) });
    let later: Promise<unknown> | undefined;
    registry.registerParticipants('acme_timer', [
      {
        id: 'schedules',
        point: REF,
        decide: () => {
          later = new Promise((resolve) => {
            setTimeout(() => {
              try {
                resolve({ frame: currentPolicyParticipant(), emitted: (events.emit('acme.later', { eventId: 'e', occurredAt: 'now' }), true) });
              } catch (error) {
                resolve({ error });
              }
            }, 5);
          });
          return { ok: true };
        },
      },
    ]);
    registry.seal(
      {
        policyPoints: [{ moduleId: 'owner', ...toPolicyPointDeclaration(REF) }],
        policyContributions: [{ moduleId: 'acme_timer', point: REF.id, id: 'schedules', reasonCodes: [], reason: REASON }],
        moduleDependencies: {},
      },
      { origins: { owner: 'core', acme_timer: 'deployment' }, installedPackageNames: {} },
    );
    const result = await withSystemScope('purity test', () => evaluator.evaluate({}));
    expect(result.decision).toBe(true);
    expect(await later).toEqual({ frame: undefined, emitted: true });
  });

  it('keeps a participant past its budget refused until it settles: a slow participant cannot write after its timeout', async () => {
    const SLOW = definePolicyPoint({
      id: 'owner.slow',
      combiner: 'commutative',
      input: z.object({}),
      verdict: z.object({ ok: z.boolean() }),
      decision: z.boolean(),
      combine: (outcomes) => outcomes.every((o) => o.verdict.ok),
      defaultReasonCodes: [],
      budgetMs: POLICY_BUDGET_MIN_MS,
      onParticipantFailure: () => ({ ok: false }),
    });
    const events = new EventBus();
    const bus = new CommandBus({} as never, {} as never, events);
    const ran: string[] = [];
    // The participant writes when the test lets it, which is after the evaluator answered: only the budget's
    // own timer can end the evaluation, however busy the machine is (issue #3128).
    const answered = deferred<void>();
    const lateWrite = deferred<unknown>();
    const registry = new PolicyRegistry();
    const evaluator = registry.definePoint('owner', SLOW, { default: () => ({ ok: true }) });
    registry.registerParticipants('acme_slow', [
      {
        id: 'late-writer',
        point: SLOW,
        decide: async () => {
          await answered.promise;
          const write = bus
            .run({ action: 'acme.write', objectType: 'acme', objectId: null, run: async () => (ran.push('written'), undefined) } as never)
            .then(() => 'wrote', (error: unknown) => error);
          lateWrite.resolve(write);
          await write;
          return { ok: true };
        },
      },
    ]);
    registry.seal(
      {
        policyPoints: [{ moduleId: 'owner', ...toPolicyPointDeclaration(SLOW) }],
        policyContributions: [{ moduleId: 'acme_slow', point: SLOW.id, id: 'late-writer', reasonCodes: [], reason: REASON }],
        moduleDependencies: {},
      },
      { origins: { owner: 'core', acme_slow: 'deployment' }, installedPackageNames: {} },
    );
    const result = await withSystemScope('purity test', () => evaluator.evaluate({}));
    expect(result.trace.find((e) => e.moduleId === 'acme_slow')).toMatchObject({ outcome: 'failed', failure: 'timeout' });
    answered.resolve();
    expect(await lateWrite.promise).toBeInstanceOf(PolicyParticipantWriteError);
    expect(ran).toEqual([]);
  });

  it('is unset outside every participant', () => {
    expect(currentPolicyParticipant()).toBeUndefined();
  });
});
