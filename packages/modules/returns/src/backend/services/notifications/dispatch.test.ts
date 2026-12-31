import { describe, expect, it, vi } from 'vitest';
import type { TransactionalEmailSendInput, TransactionalSendOutcome } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { ReturnsNotificationDispatch, type DispatchDeps, type NotificationCase, type NotificationStatement } from './dispatch.js';
import type { AdminBell } from './admin-bell.js';
import { formatReceivedAt } from './messages.js';
import { RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT } from '../../email-templates/transactional-defaults.js';
import en from '../../../../i18n/en.json' with { type: 'json' };
import pl from '../../../../i18n/pl.json' with { type: 'json' };

/**
 * `specs/180-off-platform-complaints/` T016 (FR-A02, FR-A10, FR-A20, FR-A31, FR-A44,
 * FR-A50, FR-A51; research R-2, R-5): what one `returns-notifications` job sends.
 */
const CASE_ID = '3f9a21c0-7b1e-4d2a-9c3b-0123456789ab';
const COMMENT_ID = '5b2c0d11-1111-4111-8111-111111111111';
const EVENT_ID = '7c3d0e22-2222-4222-8222-222222222222';
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000a1';
const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000aa';

const baseCase = (over: Partial<NotificationCase> = {}): NotificationCase => ({
  id: CASE_ID,
  rmaNumber: null,
  kind: 'complaint',
  orderId: '00000000-0000-4000-8000-0000000000d1',
  salesChannelId: 'ch-1',
  customerAccountId: CUSTOMER_ID,
  organizationId: ORGANIZATION_ID,
  submittedAt: new Date('2026-11-13T09:30:00Z'),
  lines: [
    { productName: 'Widget', quantity: 2 },
    { productName: 'Gadget', quantity: 1 },
  ],
  ...over,
});

function harness(
  opts: {
    rc?: NotificationCase | null;
    statement?: NotificationStatement | null;
    periodEnd?: Awaited<ReturnType<DispatchDeps['withdrawalPeriodEnd']>>;
    send?: (input: TransactionalEmailSendInput) => Promise<TransactionalSendOutcome>;
    present?: boolean;
    adminBaseUrl?: string | null;
    filerLanguage?: DispatchDeps['filerLanguage'];
    customerEmail?: string | null;
    debitNoteEmail?: DispatchDeps['debitNoteEmail'];
    guestVerification?: Awaited<ReturnType<DispatchDeps['store']['loadGuestVerification']>>;
    comment?: { id: string; returnCaseId: string; body: string; isCustomerVisible: boolean; notifyCustomer: boolean } | null;
    now?: () => Date;
    claimed?: boolean;
    returnAddress?: DispatchDeps['returnAddress'];
  } = {},
) {
  const sent: TransactionalEmailSendInput[] = [];
  const log = vi.fn();
  const bell: AdminBell = {
    announceNewCase: vi.fn(async (_c, attempt) => {
      attempt.done.add('bell:a1');
      return { status: 'recorded' as const, adminUserIds: ['a1'] };
    }),
    announceUnsentAcknowledgement: vi.fn(async () => ({ status: 'recorded' as const, adminUserIds: ['a1'] })),
    announceRefundAccountNotCleared: vi.fn(async () => ({ status: 'recorded' as const, adminUserIds: ['a1'] })),
  };
  const send = vi.fn(async (input: TransactionalEmailSendInput): Promise<TransactionalSendOutcome> => {
    const outcome = opts.send ? await opts.send(input) : ({ status: 'sent' } as const);
    if (outcome.status === 'sent') sent.push(input);
    return outcome;
  });
  const deps: DispatchDeps = {
    isPresent: () => opts.present ?? true,
    store: {
      loadCase: vi.fn(async () => (opts.rc === undefined ? baseCase() : opts.rc)),
      loadComment: vi.fn(async () =>
        opts.comment === undefined
          ? { id: COMMENT_ID, returnCaseId: CASE_ID, body: 'Your parcel arrived.', isCustomerVisible: true, notifyCustomer: true }
          : opts.comment,
      ),
      loadStatement: vi.fn(async () => opts.statement ?? null),
      markAcknowledged: vi.fn(async () => undefined),
      claimAcknowledgement: vi.fn(async () => opts.claimed ?? true),
      releaseAcknowledgement: vi.fn(async () => undefined),
      loadGuestVerification: vi.fn(async () => opts.guestVerification ?? null),
      loadStatus: vi.fn(async (code: string) =>
        code === 'received' ? { code, name: { en: 'Received', pl: 'Odebrane' }, defaultName: 'Received' } : null,
      ),
    },
    sender: () => ({ send }),
    customers: {
      findById: vi.fn(async () =>
        opts.customerEmail === null
          ? null
          : ({
              id: CUSTOMER_ID,
              email: opts.customerEmail ?? 'filer@example.test',
              firstName: 'Ewa',
              lastName: 'Nowak',
              deletedAt: null,
              anonymizedAt: null,
            } as never),
      ),
      findByEmail: vi.fn(async () => null),
    },
    organizations: { findById: vi.fn(async () => ({ id: ORGANIZATION_ID, name: 'Acme' }) as never) },
    language: async () => 'pl-PL',
    filerLanguage: opts.filerLanguage ?? (async () => 'pl-PL'),
    // Issue #2457 — the kind label from this module's own bundles.
    bundle: async (key: string, language: string) =>
      ((language === 'pl' ? pl : en) as Record<string, string>)[key] ?? `returns.${key}`,
    timeZone: async () => 'Europe/Warsaw',
    withdrawalPeriodEnd: async () => opts.periodEnd ?? null,
    newCaseRecipients: async () => ({ recipients: ['a@shop.example', 'b@shop.example'], invalid: ['not-an-address'] }),
    bell,
    debitNoteEmail: vi.fn(opts.debitNoteEmail ?? (async () => true)),
    guestLinks: { verificationToken: (id: string) => `sealed-${id}`, trackingToken: (id: string, v: number) => `track-${id}-${v}` },
    storefrontOrigin: async (salesChannelId) => (salesChannelId === 'ch-2' ? 'https://second.example' : 'https://shop.example'),
    shopContact: async () => 'help@shop.example',
    adminBaseUrl: opts.adminBaseUrl === undefined ? 'https://admin.example' : opts.adminBaseUrl,
    log,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.returnAddress ? { returnAddress: opts.returnAddress } : {}),
  };
  return { dispatch: new ReturnsNotificationDispatch(deps), sent, send, log, bell, deps };
}

const statement = (over: Partial<NotificationStatement> = {}): NotificationStatement => ({
  id: '8d4e0f33-3333-4333-8333-333333333333',
  submittedAt: new Date('2026-11-13T09:30:00Z'),
  consumerName: 'Ewa Nowak',
  confirmationEmail: 'filer@example.test',
  orderNumber: 'ORD-1042',
  wholeOrder: true,
  lines: [{ productName: 'Widget', quantity: 2 }],
  notIncluded: [],
  refundAccountRejected: false,
  goodsExpected: true,
  acknowledgementSentAt: null,
  copySentAt: null,
  ...over,
});

/** Issue #905 — a consumer's withdrawal is acknowledged on a durable medium, with its content and time. */
describe('a withdrawal', () => {
  const rc = baseCase({ kind: 'return' });

  it('is acknowledged in place of return_submitted, with the server’s time and zone, and marked as sent', async () => {
    const { dispatch, sent, deps } = harness({ rc, statement: statement() });
    await dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });
    expect(sent.some((m) => m.code === 'return_submitted')).toBe(false);
    const own = sent.filter((m) => m.code === 'return_withdrawal_acknowledgement');
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({
      to: 'filer@example.test',
      messageId: `return_withdrawal_acknowledgement:${CASE_ID}`,
      variables: { consumerName: 'Ewa Nowak', orderNumber: 'ORD-1042', wholeOrder: 'yes', partOfOrder: '', withdrawnItems: '2 × Widget', shopContact: 'help@shop.example' },
    });
    expect(own[0]!.variables['submittedAt']).toMatch(/2026.*10:30.*(CET|UTC|GMT)/);
    expect(deps.store.markAcknowledged).toHaveBeenCalledTimes(1);
  });

  it('says whether goods are expected back, which the refund may wait for (#905)', async () => {
    for (const [goodsExpected, variable] of [[true, 'yes'], [false, '']] as const) {
      const { dispatch, sent } = harness({ rc, statement: statement({ goodsExpected }) });
      await dispatch.acknowledge(CASE_ID);
      expect(sent[0]!.variables['goodsExpected']).toBe(variable);
    }
  });

  /** Issues #3777 and #3896 — where the goods go back to, and who pays for sending them. */
  describe('says how the goods travel back', () => {
    const ADDRESS = { name: 'Returns desk', street: 'Magazynowa 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' };
    const shipping = async (over: { rc?: Partial<NotificationCase>; statement?: Partial<NotificationStatement>; address?: typeof ADDRESS | null }) => {
      const address = over.address === undefined ? ADDRESS : over.address;
      const h = harness({
        rc: baseCase({ kind: 'return', ...over.rc }),
        statement: statement(over.statement),
        returnAddress: vi.fn(async () => address),
      });
      await h.dispatch.acknowledge(CASE_ID);
      const variables = h.sent[0]!.variables;
      return { returnAddress: variables['returnAddress'], costByShop: variables['costByShop'], costByCustomer: variables['costByCustomer'] };
    };

    it('names the address on one line, and what the case stated at filing', async () => {
      expect(await shipping({ rc: { statedCostBearer: 'shop' } })).toEqual({
        returnAddress: 'Returns desk, Magazynowa 1, 00-001 Warszawa, Polska',
        costByShop: 'yes',
        costByCustomer: '',
      });
      expect(await shipping({ rc: { statedCostBearer: 'customer' } })).toMatchObject({ costByShop: '', costByCustomer: 'yes' });
    });

    it('says nothing of the cost when nothing was stated, as on a case filed before', async () => {
      expect(await shipping({ rc: { statedCostBearer: null } })).toMatchObject({ costByShop: '', costByCustomer: '' });
      expect(await shipping({ rc: {} })).toMatchObject({ costByShop: '', costByCustomer: '' });
    });

    it('names no address while none is set', async () => {
      expect(await shipping({ address: null, rc: { statedCostBearer: 'shop' } })).toEqual({ returnAddress: '', costByShop: 'yes', costByCustomer: '' });
    });

    it('names neither the address nor the cost when no goods are expected back', async () => {
      expect(await shipping({ statement: { goodsExpected: false }, rc: { statedCostBearer: 'customer' } })).toEqual({
        returnAddress: '',
        costByShop: '',
        costByCustomer: '',
      });
    });

    it('names no address when a return delivery method fetches the goods, and still says who pays', async () => {
      expect(await shipping({ rc: { returnDeliveryMethodId: 'method-1', statedCostBearer: 'customer' } })).toEqual({
        returnAddress: '',
        costByShop: '',
        costByCustomer: 'yes',
      });
    });

    it('carries the three variables empty without a reader of the address', async () => {
      const { dispatch, sent } = harness({ rc, statement: statement() });
      await dispatch.acknowledge(CASE_ID);
      expect(sent[0]!.variables).toMatchObject({ returnAddress: '', costByShop: '', costByCustomer: '' });
    });
  });

  it('goes to the account’s address too when another one was stated, whatever its letter case', async () => {
    const other = harness({ rc, statement: statement({ confirmationEmail: 'typo@example.test' }) });
    await other.dispatch.acknowledge(CASE_ID);
    expect(other.sent.map((m) => m.to)).toEqual(['typo@example.test', 'filer@example.test']);
    expect(new Set(other.sent.map((m) => m.messageId)).size).toBe(2);
    const same = harness({ rc, statement: statement({ confirmationEmail: 'Filer@Example.test' }) });
    await same.dispatch.acknowledge(CASE_ID);
    expect(same.sent).toHaveLength(1);
  });

  it('is not marked as acknowledged when nothing was sent, and is not sent twice', async () => {
    const failed = harness({ rc, statement: statement(), send: async () => ({ status: 'failed', reason: 'smtp' }) as never });
    await expect(failed.dispatch.acknowledge(CASE_ID).catch(() => false)).resolves.toBe(false);
    expect(failed.deps.store.markAcknowledged).not.toHaveBeenCalled();
    const done = harness({ rc, statement: statement({ confirmationEmail: 'typo@example.test', acknowledgementSentAt: new Date() }) });
    await expect(done.dispatch.acknowledge(CASE_ID)).resolves.toBe(true);
    expect(done.sent.map((m) => m.to), 'only the copy, which nothing recorded').toEqual(['filer@example.test']);
  });

  /** A store that keeps what was recorded, as the statement's columns do between passes. */
  function recording(over: Partial<NotificationStatement>, fails: (to: string) => boolean) {
    let row = statement(over);
    const h = harness({
      rc,
      statement: row,
      send: async (input) => {
        if (fails(input.to)) throw new Error('smtp');
        return { status: 'sent' } as const;
      },
    });
    vi.mocked(h.deps.store.loadStatement).mockImplementation(async () => row);
    vi.mocked(h.deps.store.markAcknowledged).mockImplementation(async (_id, copy, at) => {
      row = copy ? { ...row, copySentAt: at } : { ...row, acknowledgementSentAt: at };
    });
    const to = () => h.sent.filter((m) => m.code === 'return_withdrawal_acknowledgement').map((m) => m.to);
    return { ...h, to };
  }

  it('sends the copy once while the stated address keeps failing', async () => {
    let down = true;
    const h = recording({ confirmationEmail: 'typo@example.test' }, (to) => down && to === 'typo@example.test');
    for (let pass = 0; pass < 3; pass += 1) await expect(h.dispatch.acknowledge(CASE_ID)).resolves.toBe(false);
    expect(h.to()).toEqual(['filer@example.test']);
    down = false;
    await expect(h.dispatch.acknowledge(CASE_ID)).resolves.toBe(true);
    await h.dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });
    expect(h.to(), 'a late job repeats neither').toEqual(['filer@example.test', 'typo@example.test']);
  });

  it('sent three days after it was received states when it was received, never when it is sent', async () => {
    const received = statement().submittedAt;
    const late = new Date(received.getTime() + 3 * 86_400_000);
    const h = harness({ rc, statement: statement(), now: () => late });
    await expect(h.dispatch.acknowledge(CASE_ID)).resolves.toBe(true);
    const at = h.sent[0]!.variables['submittedAt'];
    expect(at).toBe(formatReceivedAt(received, 'pl-PL', 'Europe/Warsaw'));
    expect(at).toMatch(/13/);
    expect(at).not.toMatch(/16/);
    expect(h.deps.store.markAcknowledged).toHaveBeenCalledWith(statement().id, false, late);
  });

  it('reads right when it goes out days later: the time it was received, and nothing about now', () => {
    const content = RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT.defaultContent as { languages: Record<string, unknown> };
    const en = `${RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT.defaultSubject['en-US']} ${JSON.stringify(content.languages['en-US'])}`;
    const pl = `${RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT.defaultSubject['pl-PL']} ${JSON.stringify(content.languages['pl-PL'])}`;
    expect(en).toContain('We received your statement of withdrawal on {{var submittedAt}}');
    expect(pl).toContain('oświadczenie o odstąpieniu od umowy otrzymaliśmy {{var submittedAt}}');
    expect(en).not.toMatch(/\b(today|just now|right now|a moment ago|recently|just received|have just)\b/i);
    expect(pl).not.toMatch(/(dziś|dzisiaj|właśnie|przed chwilą|teraz|niedawno)/i);
  });

  it('gives the operator the text to send, in the statement’s language, with the time it was received', async () => {
    const h = harness({ rc, statement: statement(), now: () => new Date('2026-11-20T08:00:00Z') });
    const out = await h.dispatch.acknowledgementText(CASE_ID);
    expect(out!.language).toBe('pl-PL');
    expect(out!.text).toContain(`otrzymaliśmy ${formatReceivedAt(statement().submittedAt, 'pl-PL', 'Europe/Warsaw')}.`);
    expect(out!.text).toContain('Imię i nazwisko: Ewa Nowak');
    expect(out!.text).toContain('filer@example.test');
    expect(h.send, 'nothing is sent').not.toHaveBeenCalled();
    const erased = harness({ rc, statement: statement({ consumerName: null, confirmationEmail: null }), customerEmail: null });
    expect((await erased.dispatch.acknowledgementText(CASE_ID))!.text).not.toContain('Ewa Nowak');
    expect(await harness({ rc, statement: null }).dispatch.acknowledgementText(CASE_ID)).toBeNull();
  });

  it('sends one try at a time: a statement another send has claimed is answered busy, and the claim is let go after', async () => {
    const taken = harness({ rc, statement: statement(), claimed: false });
    await expect(taken.dispatch.sendAcknowledgementNow(CASE_ID)).resolves.toEqual({ sent: false, reason: 'busy' });
    expect(taken.send).not.toHaveBeenCalled();
    expect(taken.deps.store.releaseAcknowledgement).not.toHaveBeenCalled();

    const free = harness({ rc, statement: statement() });
    await expect(free.dispatch.sendAcknowledgementNow(CASE_ID)).resolves.toEqual({ sent: true });
    expect(free.deps.store.claimAcknowledgement).toHaveBeenCalledWith(statement().id, expect.any(Date), expect.any(Date));
    expect(free.deps.store.releaseAcknowledgement).toHaveBeenCalledWith(statement().id);

    const throwing = harness({ rc, statement: statement() });
    vi.mocked(throwing.deps.store.markAcknowledged).mockRejectedValue(new Error('boom'));
    await expect(throwing.dispatch.sendAcknowledgementNow(CASE_ID)).rejects.toThrow('boom');
    expect(throwing.deps.store.releaseAcknowledgement).toHaveBeenCalledWith(statement().id);

    const sent = harness({ rc, statement: statement({ acknowledgementSentAt: new Date(), copySentAt: new Date() }) });
    await expect(sent.dispatch.sendAcknowledgementNow(CASE_ID)).resolves.toEqual({ sent: true });
    expect(sent.deps.store.claimAcknowledgement, 'nothing to send, nothing to claim').not.toHaveBeenCalled();
  });

  it('tells the operator why one try did not send it', async () => {
    const down = harness({ rc, statement: statement(), send: async () => ({ status: 'no_transport' }) as never });
    await expect(down.dispatch.sendAcknowledgementNow(CASE_ID)).resolves.toEqual({ sent: false, reason: 'no_transport' });
    const nowhere = harness({ rc, statement: statement({ confirmationEmail: null }), customerEmail: null });
    await expect(nowhere.dispatch.sendAcknowledgementNow(CASE_ID)).resolves.toEqual({ sent: false, reason: 'no_recipient' });
    await expect(harness({ rc, statement: statement() }).dispatch.sendAcknowledgementNow(CASE_ID)).resolves.toEqual({ sent: true });
  });

  it('names what a withdrawal from the whole order did not include', async () => {
    const part = harness({ rc, statement: statement({ wholeOrder: false, notIncluded: [{ productName: 'Gift card', quantity: 1 }] }) });
    await part.dispatch.acknowledge(CASE_ID);
    expect(part.sent[0]!.variables).toMatchObject({ wholeOrder: '', partOfOrder: 'yes', notIncludedItems: '1 × Gift card' });
  });

  it('without an address is confirmed as any return, and the administrators are told once', async () => {
    const h = harness({ rc, statement: statement({ confirmationEmail: null }) });
    await h.dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });
    expect(h.sent.filter((m) => m.to === 'filer@example.test').map((m) => m.code)).toEqual(['return_submitted']);
    expect(h.bell.announceUnsentAcknowledgement).toHaveBeenCalledTimes(1);
    const erased = harness({ rc: { ...rc, personalDataErasedAt: new Date() }, statement: statement({ confirmationEmail: null }) });
    await erased.dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });
    expect(erased.bell.announceUnsentAcknowledgement).not.toHaveBeenCalled();
    expect(erased.sent.some((m) => m.code === 'return_submitted')).toBe(false);
  });

  it.each([
    ['customer', 'yes', ''],
    ['shop', '', 'yes'],
  ] as const)('cancelled by the %s says so, with the day until which it can be made again', async (by, byCustomer, byShop) => {
    // 23:30 in New York is the next day in Warsaw: the day is the one of the zone the period is counted in.
    const endsAt = new Date('2099-05-04T03:30:00Z');
    const { dispatch, sent } = harness({ rc, statement: statement(), periodEnd: { endsAt, timeZone: 'America/New_York' } });
    await dispatch.dispatch({ kind: 'withdrawal_cancelled', returnCaseId: CASE_ID, by });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ code: 'return_withdrawal_cancelled', variables: { byCustomer, byShop } });
    expect(sent[0]!.variables['withdrawUntil']).toMatch(/^3 /);
  });
});

describe('case_submitted', () => {
  it('sends the shop e-mail to every valid recipient and the confirmation to the filer, in the channel language', async () => {
    const { dispatch, sent, bell } = harness();
    const report = await dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });

    const shop = sent.filter((m) => m.code === 'return_new_case');
    expect(shop.map((m) => m.to)).toEqual(['a@shop.example', 'b@shop.example']);
    for (const m of shop) {
      expect(m.messageId).toMatch(new RegExp(`^return_new_case:${CASE_ID}:[0-9a-f]{16}$`));
      expect(m.messageId).not.toContain('@');
      expect(m.language).toBe('pl-PL');
      expect(m.salesChannelId).toBe('ch-1');
      expect(m.variables).toEqual({
        caseReference: '#3F9A21C0',
        kindLabel: 'Reklamacja',
        customerName: 'Ewa Nowak',
        organizationName: 'Acme',
        productList: '2 × Widget, 1 × Gadget',
        offPlatform: '',
        submittedAt: expect.stringContaining('2026'),
        adminCaseUrl: `https://admin.example/returns/${CASE_ID}`,
      });
    }
    expect(shop[0]!.messageId).not.toBe(shop[1]!.messageId);

    const confirmation = sent.find((m) => m.code === 'return_submitted')!;
    expect(confirmation.to).toBe('filer@example.test');
    expect(confirmation.messageId).toBe(`return_submitted:${CASE_ID}`);
    expect(confirmation.variables).toEqual({
      caseReference: '#3F9A21C0',
      kindLabel: 'Reklamacja',
      productList: '2 × Widget, 1 × Gadget',
      submittedAt: expect.stringContaining('2026'),
      caseUrl: `https://shop.example/returns/${CASE_ID}`,
    });

    expect(bell.announceNewCase).toHaveBeenCalledTimes(1);
    expect(report.bell).toEqual({ status: 'recorded', adminUserIds: ['a1'] });
    expect(report.messages).toContainEqual({ code: 'return_new_case', recipient: 'shop', status: 'invalid_recipient' });
  });

  it('writes the shop’s copy in the channel language and the filer’s in the filer’s (issue #3346)', async () => {
    const { dispatch, sent } = harness({ filerLanguage: async () => 'en-US' });
    await dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });
    await dispatch.dispatch({ kind: 'comment_notify', returnCaseCommentId: COMMENT_ID });
    await dispatch.dispatch({ kind: 'status_entered', returnCaseId: CASE_ID, statusCode: 'received', eventId: 'e-1' });
    const of = (code: string) => sent.find((m) => m.code === code)!;
    expect(of('return_new_case')).toMatchObject({ language: 'pl-PL', variables: { kindLabel: 'Reklamacja' } });
    expect(of('return_submitted')).toMatchObject({ language: 'en-US', variables: { kindLabel: 'Complaint' } });
    expect(of('return_comment_added').language).toBe('en-US');
    expect(of('return_status_entered')).toMatchObject({ language: 'en-US', variables: { statusName: 'Received' } });
  });

  it('names the RMA number as the reference once there is one, and leaves the admin link empty without a base URL', async () => {
    const { dispatch, sent } = harness({ rc: baseCase({ rmaNumber: 'RMA-1042', kind: 'return' }), adminBaseUrl: null });
    await dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });
    const shop = sent.find((m) => m.code === 'return_new_case')!;
    expect(shop.variables['caseReference']).toBe('RMA-1042');
    expect(shop.variables['kindLabel']).toBe('Zwrot');
    expect(shop.variables['adminCaseUrl']).toBe('');
  });

  it('reports every non-sent outcome with its reason, logs it, and does not throw', async () => {
    const { dispatch, log } = harness({
      send: async (input) => ({ status: input.code === 'return_submitted' ? 'deactivated' : 'no_transport' }),
    });
    const report = await dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });
    expect(report.messages).toEqual(
      expect.arrayContaining([
        { code: 'return_new_case', recipient: 'shop', status: 'invalid_recipient' },
        { code: 'return_new_case', recipient: 'shop', status: 'no_transport' },
        { code: 'return_submitted', recipient: 'customer', status: 'deactivated' },
      ]),
    );
    expect(log).toHaveBeenCalledWith(
      '[returns] the return e-mail was not sent',
      expect.objectContaining({ returnCaseId: CASE_ID, kind: 'return_submitted', reason: 'deactivated' }),
    );
    expect(log).toHaveBeenCalledWith(
      '[returns] the return e-mail was not sent',
      expect.objectContaining({ kind: 'return_new_case', reason: 'invalid_recipient' }),
    );
  });

  it('reports no_recipient when the filer has no address', async () => {
    const { dispatch } = harness({ customerEmail: null });
    const report = await dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID });
    expect(report.messages).toContainEqual({ code: 'return_submitted', recipient: 'customer', status: 'no_recipient' });
  });

  it('rethrows a transport failure after the other messages were tried, keeping what went out', async () => {
    const failure = new Error('SMTP down');
    const { dispatch, sent, bell } = harness({
      send: async (input) => {
        if (input.to === 'a@shop.example') throw failure;
        return { status: 'sent' };
      },
    });
    const record = vi.fn(async () => undefined);
    await expect(dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID }, { done: [], record })).rejects.toBe(failure);
    expect(sent.map((m) => m.to)).toEqual(['b@shop.example', 'filer@example.test']);
    expect(bell.announceNewCase).toHaveBeenCalledTimes(1);
    const done = (record.mock.calls.at(-1) as unknown as [string[]])[0];
    expect(done).toContain('customer');
    expect(done).toContain('bell:a1');
    expect(done.filter((k) => k.startsWith('shop:'))).toHaveLength(1);
  });

  it('on a retry with recorded progress, resends no completed message and records no second bell entry', async () => {
    const first = harness({
      send: async (input) => {
        if (input.to === 'a@shop.example') throw new Error('SMTP down');
        return { status: 'sent' };
      },
    });
    let done: readonly string[] = [];
    await expect(
      first.dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID }, { done, record: async (d) => void (done = d) }),
    ).rejects.toThrow();

    const retry = harness();
    retry.bell.announceNewCase = vi.fn(async (_c, attempt) => {
      expect(attempt.done.has('bell:a1')).toBe(true);
      return { status: 'recorded' as const, adminUserIds: [] };
    });
    await retry.dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID }, { done, record: async () => undefined });
    expect(retry.sent.map((m) => m.to)).toEqual(['a@shop.example']);
  });

  it('does nothing for a case that no longer exists', async () => {
    const { dispatch, send } = harness({ rc: null });
    expect(await dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID })).toEqual({ skipped: 'gone', messages: [] });
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses with ModuleDisabledError while returns is off, before reading anything', async () => {
    const { dispatch, deps } = harness({ present: false });
    await expect(dispatch.dispatch({ kind: 'case_submitted', returnCaseId: CASE_ID })).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(deps.store.loadCase).not.toHaveBeenCalled();
  });
});

describe('comment_notify', () => {
  it('sends the comment to the filer with its body', async () => {
    const { dispatch, sent } = harness();
    await dispatch.dispatch({ kind: 'comment_notify', returnCaseCommentId: COMMENT_ID });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      code: 'return_comment_added',
      to: 'filer@example.test',
      messageId: `return_comment:${COMMENT_ID}`,
      language: 'pl-PL',
      variables: { caseReference: '#3F9A21C0', commentBody: 'Your parcel arrived.', caseUrl: `https://shop.example/returns/${CASE_ID}` },
    });
  });

  it('sends nothing for an internal comment or one without notify, and nothing for a deleted one', async () => {
    for (const comment of [
      { id: COMMENT_ID, returnCaseId: CASE_ID, body: 'x', isCustomerVisible: false, notifyCustomer: true },
      { id: COMMENT_ID, returnCaseId: CASE_ID, body: 'x', isCustomerVisible: true, notifyCustomer: false },
    ]) {
      const { dispatch, send } = harness({ comment });
      expect((await dispatch.dispatch({ kind: 'comment_notify', returnCaseCommentId: COMMENT_ID })).skipped).toBe('not_requested');
      expect(send).not.toHaveBeenCalled();
    }
    const gone = harness({ comment: null });
    expect((await gone.dispatch.dispatch({ kind: 'comment_notify', returnCaseCommentId: COMMENT_ID })).skipped).toBe('gone');
  });
});

describe('status_entered', () => {
  it('names the status in the channel language', async () => {
    const { dispatch, sent } = harness();
    await dispatch.dispatch({ kind: 'status_entered', returnCaseId: CASE_ID, statusCode: 'received', eventId: EVENT_ID });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      code: 'return_status_entered',
      to: 'filer@example.test',
      messageId: `return_status:${EVENT_ID}`,
      variables: { caseReference: '#3F9A21C0', statusName: 'Odebrane', caseUrl: `https://shop.example/returns/${CASE_ID}` },
    });
  });

  it('sends nothing for a status deleted since', async () => {
    const { dispatch, send } = harness();
    const report = await dispatch.dispatch({ kind: 'status_entered', returnCaseId: CASE_ID, statusCode: 'gone', eventId: EVENT_ID });
    expect(report.skipped).toBe('gone');
    expect(send).not.toHaveBeenCalled();
  });
});

/** Issue #3513 — `invoices` writes the debit note's e-mail; the job is what tries it again. */
describe('debit_note_issued', () => {
  const JOB = { kind: 'debit_note_issued', returnCaseId: CASE_ID } as const;

  it('asks for the e-mail of the case as it is now', async () => {
    const { dispatch, deps, send } = harness();
    await expect(dispatch.dispatch(JOB)).resolves.toEqual({ messages: [] });
    expect(deps.debitNoteEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: CASE_ID, customerAccountId: CUSTOMER_ID, organizationId: ORGANIZATION_ID }));
    expect(send).not.toHaveBeenCalled();
  });

  it('fails when it could not be sent, so the job is tried again', async () => {
    const { dispatch } = harness({ debitNoteEmail: async () => Promise.reject(new Error('the mail server is down')) });
    await expect(dispatch.dispatch(JOB)).rejects.toThrow('the mail server is down');
  });

  it('skips a case that is gone, and one there is nothing to ask about', async () => {
    await expect(harness({ rc: null }).dispatch.dispatch(JOB)).resolves.toEqual({ skipped: 'gone', messages: [] });
    await expect(harness({ debitNoteEmail: async () => false }).dispatch.dispatch(JOB)).resolves.toEqual({ skipped: 'gone', messages: [] });
  });
});

/** Issue #3284 — one e-mail says how the case was settled; the shop's own note is not even in the case it reads. */
describe('case_settled', () => {
  const JOB = { kind: 'case_settled', returnCaseId: CASE_ID } as const;
  const settled = (over: Partial<NonNullable<NotificationCase['settlement']>> = {}): NonNullable<NotificationCase['settlement']> => ({
    resolutionType: 'refund',
    currency: 'PLN',
    total: '15.00',
    creditDebt: null,
    withheld: [],
    ...over,
  });
  const NOTHING = {
    refundAmount: '',
    creditAmount: '',
    debtLowered: '',
    amountDueLowered: '',
    payoutAmount: '',
    remainingCredit: '',
    outstandingCredit: '',
    withheldAmount: '',
    isReplacement: '',
    isRepair: '',
    isSettledOutside: '',
  };
  const plain = (vars: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v).replace(/\s/g, ' ')]));

  it.each([
    ['a refund and what was withheld', settled({ withheld: ['9.60', '0.40'] }), { refundAmount: '15,00 zł', withheldAmount: '10,00 zł' }],
    ['a refund that lowered what is left to pay (issue #3757)', settled({ amountDueLowered: '15.00' }), { amountDueLowered: '15,00 zł' }],
    ['a credit', settled({ resolutionType: 'credit' }), { creditAmount: '15,00 zł' }],
    [
      'a refund that lowered a debt, and the part to pay out',
      settled({ creditDebt: { lowered: '10.00', rest: '5.00', outstanding: false } }),
      { debtLowered: '10,00 zł', payoutAmount: '5,00 zł' },
    ],
    ['a refund that only lowered a debt', settled({ creditDebt: { lowered: '15.00', rest: '0.00', outstanding: false } }), { debtLowered: '15,00 zł' }],
    [
      'a credit that lowered a debt',
      settled({ resolutionType: 'credit', creditDebt: { lowered: '10.00', rest: '5.00', outstanding: false } }),
      { debtLowered: '10,00 zł', remainingCredit: '5,00 zł' },
    ],
    [
      'a credit without a limit, after a debt',
      settled({ resolutionType: 'credit', creditDebt: { lowered: '10.00', rest: '5.00', outstanding: true } }),
      { debtLowered: '10,00 zł', outstandingCredit: '5,00 zł' },
    ],
    [
      'a credit without a limit',
      settled({ resolutionType: 'credit', creditDebt: { lowered: '0.00', rest: '15.00', outstanding: true } }),
      { outstandingCredit: '15,00 zł' },
    ],
    ['a replacement', settled({ resolutionType: 'replacement', total: '0.00' }), { isReplacement: 'yes' }],
    ['a repair', settled({ resolutionType: 'repair', total: '0.00' }), { isRepair: 'yes' }],
    ['a settlement outside the shop', settled({ resolutionType: 'settled_outside', total: '0.00' }), { isSettledOutside: 'yes' }],
  ])('says %s, and nothing else', async (_name, settlement, said) => {
    const { dispatch, sent } = harness({ rc: baseCase({ settlement }) });
    await dispatch.dispatch(JOB);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ code: 'return_settled', to: 'filer@example.test', messageId: `return_settled:${CASE_ID}` });
    expect(plain(sent[0]!.variables)).toEqual({
      ...NOTHING,
      ...said,
      caseReference: '#3F9A21C0',
      caseUrl: `https://shop.example/returns/${CASE_ID}`,
    });
  });

  it('writes it in the language of who filed the case', async () => {
    const settlement = settled({ resolutionType: 'refund', total: '9.60' });
    const { dispatch, sent } = harness({ rc: baseCase({ settlement }), filerLanguage: async () => 'en-US' });
    await dispatch.dispatch(JOB);
    expect(sent[0]).toMatchObject({ language: 'en-US', variables: { refundAmount: expect.stringContaining('9.60') } });
  });

  it('sends a guest the twin, with the tracking link and no amount', async () => {
    const { dispatch, sent } = harness({
      rc: baseCase({
        customerAccountId: null,
        organizationId: null,
        orderId: null,
        trackingVersion: 2,
        contact: { name: 'Ola', email: 'guest@example.test' },
        settlement: settled({ resolutionType: 'repair', total: '0.00' }),
      } as Partial<NotificationCase>),
    });
    await dispatch.dispatch(JOB);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      code: 'return_guest_settled',
      to: 'guest@example.test',
      messageId: `return_guest_settled:${CASE_ID}`,
      variables: { isRepair: 'yes', isReplacement: '', isSettledOutside: '', trackingUrl: expect.stringContaining('/returns/track/') },
    });
    expect(sent[0]!.variables).not.toHaveProperty('refundAmount');
  });

  it('sends nothing for a case that is not settled', async () => {
    const { dispatch, send } = harness();
    expect((await dispatch.dispatch(JOB)).skipped).toBe('gone');
    expect(send).not.toHaveBeenCalled();
  });
});

/**
 * Issue #3206 — a shop with two channels on two hosts: every link a buyer gets is on the
 * host of the case's own channel.
 */
describe('the links of a case on a channel with its own address', () => {
  const SECOND = 'https://second.example';

  it.each([
    ['return_submitted', { kind: 'case_submitted', returnCaseId: CASE_ID }],
    ['return_comment_added', { kind: 'comment_notify', returnCaseCommentId: COMMENT_ID }],
    ['return_status_entered', { kind: 'status_entered', returnCaseId: CASE_ID, statusCode: 'received', eventId: EVENT_ID }],
  ] as const)('%s links the case page on that channel', async (code, job) => {
    const { dispatch, sent } = harness({ rc: baseCase({ salesChannelId: 'ch-2' }) });
    await dispatch.dispatch(job);
    expect(sent.find((m) => m.code === code)!.variables['caseUrl']).toBe(`${SECOND}/returns/${CASE_ID}`);
  });

  it('a guest’s tracking link, first and reissued, is on that channel', async () => {
    const rc = baseCase({
      salesChannelId: 'ch-2',
      customerAccountId: null,
      organizationId: null,
      trackingVersion: 2,
      contact: { name: 'Ola', email: 'guest@example.test' },
    } as Partial<NotificationCase>);
    const { dispatch, sent } = harness({ rc });
    await dispatch.dispatch({ kind: 'comment_notify', returnCaseCommentId: COMMENT_ID });
    await dispatch.dispatch({ kind: 'guest_link_reissued', caseId: CASE_ID, trackingVersion: 2 });
    expect(sent.map((m) => m.variables['trackingUrl'])).toEqual([
      `${SECOND}/returns/track/track-${CASE_ID}-2`,
      `${SECOND}/returns/track/track-${CASE_ID}-2`,
    ]);
  });

  it('a guest’s confirmation link and sign-in link are on that channel', async () => {
    const { dispatch, sent } = harness({
      guestVerification: {
        id: 'v-1',
        salesChannelId: 'ch-2',
        email: 'guest@example.test',
        language: 'en-US',
        linkExpiresAt: new Date(Date.now() + 60_000),
        redeemedAt: null,
      } as never,
    });
    await dispatch.dispatch({ kind: 'guest_verification', verificationId: 'v-1' });
    expect(sent[0]!.variables).toMatchObject({
      verifyUrl: `${SECOND}/returns/guest/verify?token=sealed-v-1`,
      signInUrl: `${SECOND}/login`,
      hasAccount: '',
      accountSignInUrl: '',
    });
  });

  it('offers the guest’s sign-in link of that channel only to an address with an account', async () => {
    const { dispatch, sent, deps } = harness({
      guestVerification: {
        id: 'v-1',
        salesChannelId: 'ch-2',
        email: 'filer@example.test',
        linkExpiresAt: new Date(Date.now() + 60_000),
        redeemedAt: null,
      } as never,
    });
    deps.customers.findByEmail = vi.fn(async () => ({ id: CUSTOMER_ID, deletedAt: null, anonymizedAt: null }) as never);
    await dispatch.dispatch({ kind: 'guest_verification', verificationId: 'v-1' });
    expect(sent[0]!.variables).toMatchObject({ hasAccount: 'yes', accountSignInUrl: `${SECOND}/login` });
  });
});
