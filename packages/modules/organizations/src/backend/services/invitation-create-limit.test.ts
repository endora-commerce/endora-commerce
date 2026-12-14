import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  INVITATION_CREATE_LIMIT,
  InvitationCreateLimit,
  invitationCreateLimitKey,
  type InvitationCreateLimitStore,
} from './invitation-create-limit.js';

/**
 * The storefront invitation limit — 30 invitations an hour per Organization —
 * counted in Redis, so every API process of a deployment spends one budget.
 *
 * Driven against a structural fake whose `eval` does what the script does: one
 * counter per key, its expiry set when the counter is created, and the counter
 * and its remaining lifetime answered together.
 */

interface FakeStore extends InvitationCreateLimitStore {
  readonly counters: Map<string, number>;
  readonly ttls: Map<string, number>;
  readonly calls: Array<{ script: string; numberOfKeys: number; args: string[] }>;
  mode: 'answer' | 'reject' | 'hang';
}

function fakeStore(): FakeStore {
  const counters = new Map<string, number>();
  const ttls = new Map<string, number>();
  const calls: FakeStore['calls'] = [];
  const store: FakeStore = {
    counters,
    ttls,
    calls,
    mode: 'answer',
    async eval(script, numberOfKeys, ...args) {
      calls.push({ script, numberOfKeys, args });
      if (store.mode === 'reject') throw new Error('ECONNREFUSED');
      if (store.mode === 'hang') return new Promise<never>(() => undefined);
      const [key, windowSeconds] = args as [string, string];
      const used = (counters.get(key) ?? 0) + 1;
      counters.set(key, used);
      if (used === 1) ttls.set(key, Number(windowSeconds));
      return [used, ttls.get(key) ?? -1];
    },
  };
  return store;
}

function silentLog() {
  const errors: Array<{ obj: object; msg: string }> = [];
  return {
    errors,
    log: {
      info: () => undefined,
      warn: () => undefined,
      error: (obj: object, msg: string) => {
        errors.push({ obj, msg });
      },
    },
  };
}

const ORG_A = '00000000-0000-4000-8000-00000000a001';
const ORG_B = '00000000-0000-4000-8000-00000000b001';

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

describe('InvitationCreateLimit', () => {
  it('keeps the limit it had: 30 invitations an hour', () => {
    expect(INVITATION_CREATE_LIMIT).toEqual({ max: 30, windowSeconds: 3600 });
  });

  it(`admits ${INVITATION_CREATE_LIMIT.max} invitations of one organization and refuses the next with 429 RATE_LIMITED and Retry-After`, async () => {
    const store = fakeStore();
    const limit = new InvitationCreateLimit({ redis: store, log: silentLog().log });

    for (let i = 0; i < INVITATION_CREATE_LIMIT.max; i += 1) await limit.take(ORG_A);
    store.ttls.set(invitationCreateLimitKey(ORG_A), 1234);

    const refused = await refusal(limit.take(ORG_A));
    expect(refused.statusCode).toBe(429);
    expect(refused.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(refused.headers).toEqual({ 'Retry-After': '1234' });
  });

  it("counts per organization: one organization's invitations never spend another's budget", async () => {
    const store = fakeStore();
    const limit = new InvitationCreateLimit({ redis: store, log: silentLog().log });

    for (let i = 0; i < INVITATION_CREATE_LIMIT.max; i += 1) await limit.take(ORG_A);
    await expect(limit.take(ORG_B)).resolves.toBeUndefined();
    expect(invitationCreateLimitKey(ORG_A)).not.toBe(invitationCreateLimitKey(ORG_B));
    expect(invitationCreateLimitKey(ORG_A)).toContain(ORG_A);
  });

  it('shares one budget between two instances over the same store — two API processes', async () => {
    const store = fakeStore();
    const processA = new InvitationCreateLimit({ redis: store, log: silentLog().log });
    const processB = new InvitationCreateLimit({ redis: store, log: silentLog().log });

    for (let i = 0; i < 20; i += 1) await processA.take(ORG_A);
    for (let i = 0; i < 10; i += 1) await processB.take(ORG_A);

    expect((await refusal(processB.take(ORG_A))).statusCode).toBe(429);
    expect((await refusal(processA.take(ORG_A))).statusCode).toBe(429);
  });

  it('counts and arms the expiry in one script, so a counter never lives without one', async () => {
    const store = fakeStore();
    const limit = new InvitationCreateLimit({ redis: store, log: silentLog().log });

    await limit.take(ORG_A);

    expect(store.calls).toHaveLength(1);
    const [call] = store.calls;
    expect(call!.numberOfKeys).toBe(1);
    expect(call!.args).toEqual([invitationCreateLimitKey(ORG_A), String(INVITATION_CREATE_LIMIT.windowSeconds)]);
    expect(call!.script).toMatch(/INCR[\s\S]*EXPIRE/);
    expect(store.ttls.get(invitationCreateLimitKey(ORG_A))).toBe(INVITATION_CREATE_LIMIT.windowSeconds);
  });

  it('refuses the invitation when Redis fails, and logs it', async () => {
    const store = fakeStore();
    store.mode = 'reject';
    const { log, errors } = silentLog();
    const limit = new InvitationCreateLimit({ redis: store, log });

    const refused = await refusal(limit.take(ORG_A));
    expect(refused.statusCode).toBe(429);
    expect(refused.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(refused.headers).toEqual({ 'Retry-After': '5' });
    expect(errors).toHaveLength(1);
  });

  it('refuses the invitation when Redis does not answer within the deadline', async () => {
    const store = fakeStore();
    store.mode = 'hang';
    const { log, errors } = silentLog();
    const limit = new InvitationCreateLimit({ redis: store, log, storeDeadlineMs: 20 });

    const refused = await refusal(limit.take(ORG_A));
    expect(refused.statusCode).toBe(429);
    expect(refused.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(refused.headers).toEqual({ 'Retry-After': '5' });
    expect(errors).toHaveLength(1);
  });

  it('refuses rather than admits when the store answers something it cannot read', async () => {
    const store = fakeStore();
    store.eval = async () => 'OK';
    const limit = new InvitationCreateLimit({ redis: store, log: silentLog().log });

    expect((await refusal(limit.take(ORG_A))).statusCode).toBe(429);
  });
});
