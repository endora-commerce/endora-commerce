import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { z } from 'zod';
import {
  createAutoIssueReactor,
  type AutoIssueReactorDeps,
} from '../../../../packages/modules/invoices/src/backend/services/auto-issue-reactor.js';
import type { InvoiceEmailDispatchResult } from '../../../../packages/modules/invoices/src/backend/services/invoice-email-dispatch.js';
import { ModuleDisabledError } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import { SettingNotRegistered } from '../../../src/kernel/settings/settings.service.js';
import { INVOICES_SETTING_CODES } from '../../../../packages/modules/invoices/src/manifest.js';

/**
 * Issue #115 — the auto-issue reactor discarded the dispatch answer.
 *
 * It is the shape of issues #67 and #78 one layer up: `dispatch` already names
 * why a message did not go out, and the reactor threw that answer away, so an
 * invoice issued automatically and never delivered was indistinguishable from
 * one the customer received. The reactor is a subscriber — it has no caller to
 * answer — so "observed" here means written to the module's log with the
 * auto-issue context the dispatcher cannot know: which order triggered it, and
 * which number was drawn.
 *
 * No database: every collaborator is a fake.
 */

const ORDER_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const INVOICE_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const CHANNEL_ID = 'aaaaaaaa-0000-4000-8000-000000000003';

interface Recorded {
  message: string;
  context: Record<string, unknown>;
}

interface Fakes {
  readonly logged: Recorded[];
  readonly dispatched: string[];
  readonly waits: Array<[string, unknown]>;
  readonly deps: AutoIssueReactorDeps;
}

function fakes(opts: {
  dispatch?: (invoiceId: string) => Promise<InvoiceEmailDispatchResult>;
  sendOnIssue?: boolean;
  issue?: () => Promise<never>;
  trigger?: () => Promise<string>;
  withDispatcher?: boolean;
  waiting?: boolean;
  issuedMeanwhile?: boolean;
}): Fakes {
  let probes = 0;
  const logged: Recorded[] = [];
  const dispatched: string[] = [];
  const waits: Array<[string, unknown]> = [];

  const dispatcher = {
    async sendOnIssueEnabled(): Promise<boolean> {
      return opts.sendOnIssue ?? true;
    },
    async dispatch(invoiceId: string): Promise<InvoiceEmailDispatchResult> {
      dispatched.push(invoiceId);
      return opts.dispatch ? opts.dispatch(invoiceId) : { sent: true };
    },
  } as unknown as NonNullable<AutoIssueReactorDeps['emailDispatcher']>;

  const deps: AutoIssueReactorDeps = {
    emFactory: () =>
      ({
        // No invoice yet for this order — the idempotency probe passes through —
        // unless another attempt issues one while this one is refused.
        findOne: async () => (opts.issuedMeanwhile && (probes += 1) > 1 ? { id: INVOICE_ID } : null),
      }) as unknown as ReturnType<AutoIssueReactorDeps['emFactory']>,
    invoiceService: {
      issue:
        opts.issue ??
        (async () => ({
          id: INVOICE_ID,
          orderId: ORDER_ID,
          number: 'FV 7/2026',
          salesChannelId: CHANNEL_ID,
        })),
    } as unknown as AutoIssueReactorDeps['invoiceService'],
    deferred: {
      find: async () => (opts.waiting ? ({ orderId: ORDER_ID } as never) : null),
      // News the first time, as the real one answers.
      defer: async (input) => {
        const news = !waits.some(([what, said]) => what === 'defer' && JSON.stringify(said) === JSON.stringify(input));
        if (news) waits.push(['defer', input]);
        return news;
      },
      refused: async (_orderId, code) => {
        const news = !waits.some(([what, said]) => what === 'refused' && said === code);
        if (news) waits.push(['refused', code]);
        return news;
      },
      withdraw: async (_orderId, reason) => void waits.push(['withdraw', reason]),
      forEachWaiting: async (visit) => visit(ORDER_ID),
    },
    settingsService: {
      async get<T>(code: string, _channel: string | null, schema: z.ZodType<T>): Promise<T> {
        if (code === INVOICES_SETTING_CODES.AUTO_ISSUE_TRIGGER_STATUS) {
          if (opts.trigger) return schema.parse(await opts.trigger());
          return schema.parse('paid');
        }
        return schema.parse(undefined);
      },
    },
    ...(opts.withDispatcher === false ? {} : { emailDispatcher: dispatcher }),
    log: (message, context) => logged.push({ message, context }),
  };

  return { logged, dispatched, waits, deps };
}

const PAID = { orderId: ORDER_ID, salesChannelId: CHANNEL_ID, to: 'paid' };

describe('invoices — the auto-issue reactor observes the dispatch result (#115)', () => {
  it('records the reason when the auto-issued invoice was not e-mailed', async () => {
    const { logged, deps } = fakes({
      dispatch: async () => ({ sent: false, reason: 'no_transport' }),
    });

    await createAutoIssueReactor(deps).onOrderStatusChanged(PAID);

    expect(logged).toHaveLength(1);
    expect(logged[0]!.context).toMatchObject({
      invoiceId: INVOICE_ID,
      orderId: ORDER_ID,
      number: 'FV 7/2026',
      reason: 'no_transport',
    });
  });

  it('stays quiet when the message went out', async () => {
    const { logged, dispatched, deps } = fakes({ dispatch: async () => ({ sent: true }) });

    await createAutoIssueReactor(deps).onOrderStatusChanged(PAID);

    expect(dispatched).toEqual([INVOICE_ID]);
    expect(logged).toHaveLength(0);
  });

  it('stays quiet when the operator switched send-on-issue off — that is a choice, not a loss', async () => {
    const { logged, dispatched, deps } = fakes({ sendOnIssue: false });

    await createAutoIssueReactor(deps).onOrderStatusChanged(PAID);

    expect(dispatched).toEqual([]);
    expect(logged).toHaveLength(0);
  });

  it('records an invoice this composition wired no sender for', async () => {
    const { logged, deps } = fakes({ withDispatcher: false });

    await createAutoIssueReactor(deps).onOrderStatusChanged(PAID);

    expect(logged).toHaveLength(1);
    expect(logged[0]!.context).toMatchObject({ invoiceId: INVOICE_ID, reason: 'no_sender' });
  });

  it('lets a switched-off module through the dispatch seam instead of swallowing it', async () => {
    const { logged, deps } = fakes({
      dispatch: async () => {
        throw new ModuleDisabledError('transactional_emails');
      },
    });

    await expect(createAutoIssueReactor(deps).onOrderStatusChanged(PAID)).rejects.toBeInstanceOf(
      ModuleDisabledError,
    );
    expect(logged).toHaveLength(0);
  });

  it('lets a switched-off module through the issuance seam instead of swallowing it', async () => {
    const { logged, deps } = fakes({
      issue: async () => {
        throw new ModuleDisabledError('invoices');
      },
    });

    await expect(createAutoIssueReactor(deps).onOrderStatusChanged(PAID)).rejects.toBeInstanceOf(
      ModuleDisabledError,
    );
    expect(logged).toHaveLength(0);
  });

  it('records a failed issuance and leaves manual issuance available', async () => {
    const { logged, dispatched, deps } = fakes({
      issue: async () => {
        throw new Error('numbering counter locked');
      },
    });

    await expect(
      createAutoIssueReactor(deps).onOrderStatusChanged(PAID),
    ).resolves.toBeUndefined();
    expect(dispatched).toEqual([]);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.context).toMatchObject({ orderId: ORDER_ID });
    expect(String(logged[0]!.context['error'])).toContain('numbering counter locked');
  });

  // Owner ruling of 2026-10-24 — an order refunded in full before it is
  // invoiced is skipped, and the log says why; the subscriber does not fail.
  it('skips an order refunded in full and logs the reason', async () => {
    const { logged, dispatched, deps } = fakes({
      issue: async () => {
        throw new HttpError(422, ERROR_CODES.INVOICE_ORDER_REFUNDED, 'Refunded in full.');
      },
    });

    await expect(createAutoIssueReactor(deps).onOrderStatusChanged(PAID)).resolves.toBeUndefined();
    expect(dispatched).toEqual([]);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.message).toContain('refunded or returned in full');
    expect(logged[0]!.context).toMatchObject({ orderId: ORDER_ID, reason: ERROR_CODES.INVOICE_ORDER_REFUNDED });
  });

  // Product-owner ruling on F4 (review of PR #865) — an order returned in full
  // before it is invoiced is refused with the same code, and skipped the same
  // way; the log names which of the two it was.
  it('skips an order returned in full, and the log says it was returned', async () => {
    const { logged, dispatched, deps } = fakes({
      issue: async () => {
        throw new HttpError(422, ERROR_CODES.INVOICE_ORDER_REFUNDED, 'Returned in full.', { reason: 'returned_in_full' });
      },
    });

    await expect(createAutoIssueReactor(deps).onOrderStatusChanged(PAID)).resolves.toBeUndefined();
    expect(dispatched).toEqual([]);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.message).toContain('refunded or returned in full');
    expect(logged[0]!.context).toMatchObject({
      orderId: ORDER_ID,
      reason: ERROR_CODES.INVOICE_ORDER_REFUNDED,
      cause: 'returned_in_full',
    });
  });

  it('treats an unregistered trigger setting as "no trigger" and nothing else', async () => {
    const unregistered = fakes({
      trigger: async () => {
        throw new SettingNotRegistered(INVOICES_SETTING_CODES.AUTO_ISSUE_TRIGGER_STATUS);
      },
    });
    await expect(
      createAutoIssueReactor(unregistered.deps).onOrderStatusChanged(PAID),
    ).resolves.toBeUndefined();
    expect(unregistered.dispatched).toEqual([]);

    // A defect in the read is not a missing setting: it must not read as "no
    // trigger configured", which is how a silent auto-issue gap survives.
    const broken = fakes({
      trigger: async () => {
        throw new Error('settings backend unreachable');
      },
    });
    await expect(
      createAutoIssueReactor(broken.deps).onOrderStatusChanged(PAID),
    ).rejects.toThrow('settings backend unreachable');
  });
});

describe('invoices — an automatic invoice waits for a return being settled (#2903)', () => {
  const refusing = (code: keyof typeof ERROR_CODES, details?: Record<string, unknown>) => async (): Promise<never> => {
    throw new HttpError(409, ERROR_CODES[code], 'Refused.', details);
  };

  it('records the wait, and logs no failure', async () => {
    const { deps, waits, logged, dispatched } = fakes({
      issue: refusing('INVOICE_RETURN_UNFINISHED', { reference: 'RMA-7', returnCaseId: 'case-7' }),
    });
    await createAutoIssueReactor(deps).onOrderStatusChanged(PAID);
    expect(waits).toEqual([['defer', { orderId: ORDER_ID, returnCaseId: 'case-7', returnReference: 'RMA-7' }]]);
    expect(logged).toEqual([]);
    expect(dispatched).toEqual([]);
  });

  it('waits too when a settlement held the order for longer than issuing waits, and for no other conflict', async () => {
    const held = fakes({ issue: refusing('VERSION_CONFLICT', { code: 'settlement_in_progress' }) });
    await createAutoIssueReactor(held.deps).onOrderStatusChanged(PAID);
    expect(held.waits).toEqual([['defer', { orderId: ORDER_ID, returnCaseId: null, returnReference: null }]]);

    const other = fakes({ issue: refusing('VERSION_CONFLICT', undefined) });
    await createAutoIssueReactor(other.deps).onOrderStatusChanged(PAID);
    expect(other.waits).toEqual([]);
    expect(other.logged).toHaveLength(1);
  });

  it('issues and e-mails the waiting invoice, whatever the trigger status is by then', async () => {
    const { deps, dispatched } = fakes({ waiting: true, trigger: async () => '' });
    const reactor = createAutoIssueReactor(deps);
    await reactor.resume(ORDER_ID);
    await reactor.resumeAll();
    expect(dispatched).toEqual([INVOICE_ID, INVOICE_ID]);
  });

  it('issues nothing for a finished return whose order had no invoice due', async () => {
    const { deps, dispatched } = fakes({});
    await createAutoIssueReactor(deps).resume(ORDER_ID);
    expect(dispatched).toEqual([]);
  });

  it('asks once more after recording the wait, so a return finished in between is not missed', async () => {
    let asked = 0;
    const { deps, dispatched } = fakes({
      waiting: true,
      issue: async () => {
        asked += 1;
        if (asked === 1) return refusing('INVOICE_RETURN_UNFINISHED', { reference: 'RMA-7', returnCaseId: 'case-7' })();
        return { id: INVOICE_ID, orderId: ORDER_ID, number: 'FV 7/2026', salesChannelId: CHANNEL_ID } as never;
      },
    });
    await createAutoIssueReactor(deps).onOrderStatusChanged(PAID);
    expect(asked).toBe(2);
    expect(dispatched).toEqual([INVOICE_ID]);
  });

  it('keeps the reason a waiting invoice is refused for, and logs it once', async () => {
    const { deps, waits, logged } = fakes({ waiting: true, issue: refusing('INVOICE_SELLER_DATA_MISSING', {}) });
    const reactor = createAutoIssueReactor(deps);
    await reactor.resumeAll();
    await reactor.resumeAll();
    expect(waits).toEqual([['refused', 'INVOICE_SELLER_DATA_MISSING']]);
    expect(logged).toHaveLength(1);
  });

  it('is ended by this module being off, and by no other', async () => {
    const off = (moduleId: string) => async (): Promise<never> => {
      throw new ModuleDisabledError(moduleId);
    };
    await expect(createAutoIssueReactor(fakes({ waiting: true, issue: off('invoices') }).deps).resumeAll()).rejects.toBeInstanceOf(
      ModuleDisabledError,
    );
    const other = fakes({ waiting: true, issue: off('orders') });
    await createAutoIssueReactor(other.deps).resumeAll();
    expect(other.waits).toEqual([['refused', 'MODULE_DISABLED']]);

    // The invoice is issued: its e-mail is another matter, and no refusal of it.
    const email = fakes({ waiting: true, dispatch: off('transactional_emails') });
    await createAutoIssueReactor(email.deps).resumeAll();
    expect(email.waits).toEqual([]);
    expect(email.logged.map((l) => l.message)).toEqual(['[invoices] the auto-issued invoice was not e-mailed']);
  });

  it('goes on to the next order when one cannot be looked at', async () => {
    const visited: string[] = [];
    const { deps, logged } = fakes({ waiting: true });
    deps.deferred.forEachWaiting = async (visit) => {
      for (const id of ['a', 'b']) {
        await visit(id);
        visited.push(id);
      }
    };
    deps.deferred.find = async () => {
      throw new Error('connection lost');
    };
    await createAutoIssueReactor(deps).resumeAll();
    expect(visited).toEqual(['a', 'b']);
    expect(logged).toHaveLength(2);
  });

  it('says nothing when another attempt issued the invoice first', async () => {
    const { deps, logged } = fakes({ issuedMeanwhile: true, issue: refusing('VERSION_CONFLICT', undefined) });
    await createAutoIssueReactor(deps).onOrderStatusChanged(PAID);
    expect(logged).toEqual([]);
  });

  it('ends the wait of an order the return refunded in full', async () => {
    const { deps, waits } = fakes({ waiting: true, issue: refusing('INVOICE_ORDER_REFUNDED', {}) });
    await createAutoIssueReactor(deps).resume(ORDER_ID);
    expect(waits).toEqual([['withdraw', 'INVOICE_ORDER_REFUNDED']]);
  });
});
