import { LockMode } from '@mikro-orm/core';
import { describe, expect, it, vi } from 'vitest';
import { JoinRequestService } from './join-request-service.js';

/**
 * `specs/191-membership-join-requests/` research R-11, the submit the e-mail
 * verification runs: `submitOpenWithin` submits only a request still
 * `awaiting_email_confirmation`, as a **child** of the verification's Command
 * (issue #2128) — on its `em`, through its `run`, never a second
 * `CommandBus.run`. The waiting request is read under a row lock, so a
 * withdrawal or an expiry racing it is either seen or waited for. Once one was
 * submitted, a second verification of the same account finds nothing waiting
 * and runs no Command.
 */

const ACCOUNT = '00000000-0000-4000-8000-0000000191a1';
const REQUEST = '00000000-0000-4000-8000-0000000191b1';

function serviceWith(waiting: { id: string } | null) {
  const busRun = vi.fn(async () => ({ view: {} }));
  const childRun = vi.fn(async (_command: { action: string; objectId: string }) => ({ view: {} }));
  const findOne = vi.fn(async () => waiting);
  const service = new JoinRequestService({
    emFactory: () => {
      throw new Error('the submit reads on the caller\'s em, not a fork of its own');
    },
    commandBus: () => ({ run: busRun }) as never,
  } as never);
  const ctx = { em: { findOne } as never, run: childRun as never };
  return { service, busRun, childRun, findOne, ctx };
}

describe('JoinRequestService.submitOpenWithin — a child of the verification (191 R-11, #2128)', () => {
  it('submits the request awaiting confirmation as a child Command, read under a row lock', async () => {
    const { service, busRun, childRun, findOne, ctx } = serviceWith({ id: REQUEST });

    await service.submitOpenWithin(ctx, ACCOUNT);

    expect(findOne).toHaveBeenCalledWith(
      expect.anything(),
      { customerAccountId: ACCOUNT, state: 'awaiting_email_confirmation' },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );
    expect(childRun).toHaveBeenCalledTimes(1);
    expect(childRun.mock.calls[0]![0]).toMatchObject({ action: 'organization.join_request.submit', objectId: REQUEST });
    expect(busRun).not.toHaveBeenCalled();
  });

  it('runs no Command when nothing is awaiting confirmation any more (a request already submitted)', async () => {
    const { service, busRun, childRun, ctx } = serviceWith(null);

    await service.submitOpenWithin(ctx, ACCOUNT);
    await service.submitOpenWithin(ctx, ACCOUNT);

    expect(childRun).not.toHaveBeenCalled();
    expect(busRun).not.toHaveBeenCalled();
  });

  it('ignores an id that is not a UUID without reading anything', async () => {
    const { service, childRun, findOne, ctx } = serviceWith({ id: REQUEST });

    await service.submitOpenWithin(ctx, 'not-a-uuid');

    expect(findOne).not.toHaveBeenCalled();
    expect(childRun).not.toHaveBeenCalled();
  });
});
