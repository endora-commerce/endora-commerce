import { describe, expect, it, vi } from 'vitest';
import { JoinRequestService } from './join-request-service.js';

/**
 * `specs/191-membership-join-requests/` research R-11, the retry the e-mail
 * verification relies on (architect verdict on #2117): `submitOpenFor` submits
 * only a request still `awaiting_email_confirmation`. Once one was submitted,
 * a second verification of the same account (a retry after the token flush
 * failed) finds nothing waiting and runs no Command.
 */

const ACCOUNT = '00000000-0000-4000-8000-0000000191a1';
const REQUEST = '00000000-0000-4000-8000-0000000191b1';

function serviceWith(waiting: { id: string } | null) {
  const run = vi.fn(async () => ({ view: {} }));
  const findOne = vi.fn(async () => waiting);
  const service = new JoinRequestService({
    emFactory: () => ({ findOne }) as never,
    commandBus: () => ({ run }) as never,
  } as never);
  return { service, run, findOne };
}

describe('JoinRequestService.submitOpenFor — idempotent on retry (191 R-11)', () => {
  it('submits the request awaiting confirmation', async () => {
    const { service, run, findOne } = serviceWith({ id: REQUEST });
    await service.submitOpenFor(ACCOUNT);
    expect(findOne).toHaveBeenCalledWith(
      expect.anything(),
      { customerAccountId: ACCOUNT, state: 'awaiting_email_confirmation' },
      { fields: ['id'] },
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs no Command when nothing is awaiting confirmation any more (a retry after a submitted request)', async () => {
    const { service, run } = serviceWith(null);
    await service.submitOpenFor(ACCOUNT);
    await service.submitOpenFor(ACCOUNT);
    expect(run).not.toHaveBeenCalled();
  });

  it('ignores an id that is not a UUID without reading anything', async () => {
    const { service, run, findOne } = serviceWith({ id: REQUEST });
    await service.submitOpenFor('not-a-uuid');
    expect(findOne).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});
