import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { QuoteRequestCommandService } from './quote-request-command-port.js';

/**
 * `specs/192-quote-request-draft-share/` (FR-005, owner decision 2026-11-26
 * "port option 1") — `quoteRequestCommandPort.create` makes an unshared quote,
 * as the admin route does: nothing is recorded for its customer, so the runner
 * wakes no delivery after the commit. The port offers no `share`; an operator
 * shares in the Admin UI. The Command's own writes are measured in
 * `commands/quote-request-admin-commands.test.ts` and, against the database,
 * in `backend/test/contract/quote_requests/quote-request-command-port.test.ts`.
 */

const ORG = '00000000-0000-4000-8000-000000000192';
const CUSTOMER = '00000000-0000-4000-8000-000000000193';
const PRODUCT = '00000000-0000-4000-8000-000000000194';

function port() {
  const quote = Object.assign(new QuoteRequest(), {
    organizationId: ORG,
    customerAccountId: CUSTOMER,
    status: 'Created from admin',
    sharedWithCustomer: false,
  });
  const runWrite = vi.fn(async () => quote);
  const service = new QuoteRequestCommandService({
    admin: () => ({ commandDeps: {} as never, runWrite: runWrite as never }),
    documents: () => ({ send: vi.fn() }) as never,
    operator: async () => ({ kind: 'system', adminUserId: null, roleLabel: 'System' }),
  });
  return { service, runWrite };
}

describe('quoteRequestCommandPort — sharing (192)', () => {
  it('create runs the Command without waking notification delivery', async () => {
    const { service, runWrite } = port();
    const record = await service.create({
      organizationId: ORG,
      customerAccountId: CUSTOMER,
      items: [{ productId: PRODUCT, quantity: 1 }],
    } as never);

    expect(runWrite).toHaveBeenCalledTimes(1);
    expect(runWrite).toHaveBeenCalledWith(expect.objectContaining({ action: 'quote_request.create_on_behalf' }), {
      notifies: false,
    });
    expect(record).toMatchObject({ sharedWithCustomer: false, expiresAt: null });
  });

  it('offers no share: an operator shares the quote in the Admin UI', () => {
    expect('share' in port().service).toBe(false);
  });
});

/**
 * Spec 202 FR-095 (D3, P3; T118, research R-25 decision 1) — the caller is decided before anything
 * else. A customer context is refused even when its input is invalid: no `VALIDATION_FAILED`, no
 * `source` 422 first, and neither the admin service nor the document service is reached.
 */
describe('quoteRequestCommandPort — the caller is decided first (spec 202, FR-095)', () => {
  const ID = '00000000-0000-4000-8000-000000000195';
  const refused = () => new HttpError(403, ERROR_CODES.FORBIDDEN, 'refused');
  const BAD_SOURCE = { source: 'NOT A SOURCE' } as const;

  const calls: Array<[string, (s: QuoteRequestCommandService) => Promise<unknown>]> = [
    ['create', (s) => s.create({} as never, BAD_SOURCE)],
    ['update', (s) => s.update(ID, { items: 'not an array' } as never, BAD_SOURCE)],
    ['setCustomFieldValues', (s) => s.setCustomFieldValues(ID, {} as never, BAD_SOURCE)],
    ['assign', (s) => s.assign(ID, { adminUserId: 'not-a-uuid' }, BAD_SOURCE)],
    ['approve', (s) => s.approve(ID, { note: 42 } as never, BAD_SOURCE)],
    ['cancel', (s) => s.cancel(ID, { reason: 42 } as never, BAD_SOURCE)],
    ['sendDocument', (s) => s.sendDocument(ID, {} as never, BAD_SOURCE)],
  ];

  it.each(calls)('%s rejects with the operator refusal before parsing its input', async (_name, call) => {
    const admin = vi.fn(() => ({ commandDeps: {} as never, runWrite: vi.fn() as never }));
    const documents = vi.fn(() => ({ send: vi.fn() }) as never);
    const operator = vi.fn(async () => {
      throw refused();
    });
    const service = new QuoteRequestCommandService({ admin, documents, operator });

    await expect(call(service)).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(operator).toHaveBeenCalledTimes(1);
    expect(admin).not.toHaveBeenCalled();
    expect(documents).not.toHaveBeenCalled();
  });
});
