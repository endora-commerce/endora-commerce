import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Which policy participant is deciding on this async path
 * (`specs/188-policy-points/` FR-005, research R-7).
 *
 * The evaluator sets it around each participant, and everything the
 * participant awaits inherits it. While it is set, the two sanctioned write
 * paths — `CommandBus.run` and `EventBus.emit` — refuse with
 * {@link PolicyParticipantWriteError}: a participant decides and never writes
 * (Principle XIII). The refusal also marks the frame, so a participant that
 * catches it still counts as failed `write-attempt`.
 *
 * This file imports nothing but `node:async_hooks`, because the event bus and
 * the command bus both import it and neither may pull the kernel in with it.
 */

export interface PolicyParticipantFrameKey {
  readonly moduleId: string;
  readonly participantId: string;
  readonly pointId: string;
}

interface Frame extends PolicyParticipantFrameKey {
  writeAttempted: boolean;
  /**
   * Set when the participant's promise settles, or when the evaluator stops
   * waiting for it (a timeout). A timer or callback the participant started
   * keeps this frame in its async context; once it is closed, that later work
   * is no longer "deciding" and is not refused.
   */
  closed: boolean;
}

const storage = new AsyncLocalStorage<Frame>();

/** A participant tried to run a Command or emit an event while it decided. */
export class PolicyParticipantWriteError extends Error {
  readonly moduleId: string;
  readonly participantId: string;
  readonly pointId: string;

  constructor(frame: PolicyParticipantFrameKey, attempted: 'CommandBus.run' | 'EventBus.emit') {
    super(
      `[policies] participant '${frame.moduleId}#${frame.participantId}' of policy point '${frame.pointId}' called ` +
        `${attempted} while it decided. A participant decides and never writes: the owner applies the decision ` +
        'with its own Command.',
    );
    this.name = 'PolicyParticipantWriteError';
    this.moduleId = frame.moduleId;
    this.participantId = frame.participantId;
    this.pointId = frame.pointId;
  }
}

/** The participant currently deciding on this async path, or `undefined` outside every participant. */
export function currentPolicyParticipant(): PolicyParticipantFrameKey | undefined {
  const frame = storage.getStore();
  return frame === undefined || frame.closed
    ? undefined
    : { moduleId: frame.moduleId, participantId: frame.participantId, pointId: frame.pointId };
}

/**
 * Refuse a write from inside a participant. Called first by `CommandBus.run`
 * — before middleware `admit`, so a participant never reaches middleware —
 * and by `EventBus.emit`. Outside every participant it does nothing.
 */
export function refuseWriteInPolicyParticipant(attempted: 'CommandBus.run' | 'EventBus.emit'): void {
  const frame = storage.getStore();
  if (frame === undefined || frame.closed) return;
  frame.writeAttempted = true;
  throw new PolicyParticipantWriteError(frame, attempted);
}

/**
 * Run `fn` as participant `key`. Platform-internal: the evaluator calls it.
 * Returns the result, whether the participant tried to write, and `close`,
 * which the evaluator calls when it stops waiting (a timeout). The frame also
 * closes by itself when the participant's promise settles.
 */
export function runInPolicyParticipantFrame<T>(
  key: PolicyParticipantFrameKey,
  fn: () => T | Promise<T>,
): { readonly result: Promise<T>; writeAttempted(): boolean; close(): void } {
  const frame: Frame = {
    moduleId: key.moduleId,
    participantId: key.participantId,
    pointId: key.pointId,
    writeAttempted: false,
    closed: false,
  };
  const result = storage.run(frame, async () => {
    try {
      return await fn();
    } finally {
      frame.closed = true;
    }
  });
  return {
    result,
    writeAttempted: () => frame.writeAttempted,
    close: () => {
      frame.closed = true;
    },
  };
}
