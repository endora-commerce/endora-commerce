import { createHash } from 'crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountMemberCommandPort, CustomerAccountReadPort } from '@endora-commerce/contracts';
import type { Command, CommandContext, CommandOutcome } from '@endora-commerce/platform/commands';
import { describe, expect, it } from 'vitest';

import { EmailVerificationToken } from '../entities/email-verification-token.entity.js';
import { Organization, type OrganizationStatus } from '../entities/organization.entity.js';
import { recipientProofOf } from './verification-token.js';
import { EmailVerificationService, type EmailVerificationJoinRequests } from './email-verification-service.js';

/**
 * Issue #1893 — verifying the address activated the Organization unconditionally, so under
 * `manual` moderation a self-registered organization traded as soon as its first user clicked
 * the link, before an operator decided; with a 48-hour token it even revived a rejected or a
 * blocked one. Verification now stamps the account and consumes the token only: moderation is
 * the status's one writer (`status-write-paths.test.ts`).
 *
 * Issue #2128 — the verification is **one** Command, `organization.email_verified`, on the
 * bus: the account's stamp and the join request's submit are its children, the token is
 * consumed under a row lock inside it, and the bus — not the service — records the entry and
 * emits `organization.verified.v1`. The database half (the rollback, the race) is
 * `backend/test/integration/organizations/email-verification-command.test.ts`.
 */

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const ACCOUNT_ID = '22222222-2222-2222-2222-222222222222';
const TOKEN_ID = '33333333-3333-3333-3333-333333333333';
const RAW_TOKEN = 'raw-token';
const EMAIL = 'ola@example.test';

interface RunRecord {
  readonly command: Command<unknown>;
  readonly outcome: CommandOutcome<unknown>;
  readonly children: string[];
}

function harness(
  status: OrganizationStatus,
  options: {
    isPersonal?: boolean;
    submit?: () => Promise<void>;
    /** What the locked read inside the Command finds: a click that won the race consumed it. */
    consumedUnderLock?: boolean;
    withoutJoinRequests?: boolean;
    /** The account's stamp; `null` for one that is not verified, or changed its address since. */
    emailVerifiedAt?: Date;
  } = {},
) {
  const organization = { id: ORG_ID, status, version: 1, isPersonal: options.isPersonal ?? false } as unknown as Organization;
  const token = {
    id: TOKEN_ID,
    tokenHash: createHash('sha256').update(RAW_TOKEN, 'utf8').digest('hex'),
    customerAccountId: ACCOUNT_ID,
    recipientProof: recipientProofOf(RAW_TOKEN, EMAIL) as string | null,
    consumedAt: null as Date | null,
    expiresAt: new Date(Date.now() + 60_000),
  } as unknown as EmailVerificationToken;
  const reads: Array<{ entity: unknown; where: unknown; options: unknown }> = [];
  const em = {
    findOne: async (entity: unknown, where: unknown, findOptions?: { lockMode?: LockMode }) => {
      reads.push({ entity, where, options: findOptions });
      if (entity === EmailVerificationToken) {
        if (findOptions?.lockMode === LockMode.PESSIMISTIC_WRITE && options.consumedUnderLock) {
          return { ...token, consumedAt: new Date() };
        }
        return token;
      }
      if (entity === Organization) return organization;
      return null;
    },
    async flush(): Promise<void> {},
  };
  const runs: RunRecord[] = [];
  const stampInputs: object[] = [];
  const submitted: Array<{ customerAccountId: string; sameEm: boolean }> = [];
  const order: string[] = [];
  // The bus as far as this service sees it: one `run`, a context on one `em`
  // whose `run` executes children on that same `em`.
  const commandBus = {
    async run<T>(command: Command<T>): Promise<T> {
      const children: string[] = [];
      const ctx: CommandContext = {
        em: em as unknown as EntityManager,
        actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' },
        run: async <C>(child: Command<C>): Promise<C> => {
          children.push(child.action);
          order.push(`child:${child.action}:${token.consumedAt ? 'consumed' : 'open'}`);
          return (await child.run(ctx)).result;
        },
      };
      const outcome = await command.run(ctx);
      runs.push({ command: command as Command<unknown>, outcome, children });
      return outcome.result;
    },
  };
  const commands: Pick<CustomerAccountMemberCommandPort, 'markEmailVerifiedCommand'> = {
    markEmailVerifiedCommand: (customerAccountId, input) => {
      stampInputs.push(input);
      return {
        action: 'customer_account.email_verified',
        objectType: 'customer_account',
        objectId: customerAccountId,
        run: async () => ({ result: { customerAccountId, emailVerifiedAt: input.verifiedAt } }),
      };
    },
  };
  const joinRequests: EmailVerificationJoinRequests = {
    submitOpenWithin: async (ctx, customerAccountId) => {
      submitted.push({ customerAccountId, sameEm: ctx.em === (em as unknown) });
      order.push('submit');
      await options.submit?.();
    },
  };
  const service = new EmailVerificationService({
    emFactory: () => em as unknown as EntityManager,
    commandBus,
    accounts: {
      read: {
        async findById() {
          return { id: ACCOUNT_ID, organizationId: ORG_ID, email: EMAIL, emailVerifiedAt: options.emailVerifiedAt ?? null };
        },
      } as unknown as Pick<CustomerAccountReadPort, 'findById'>,
      commands,
    },
    ...(options.withoutJoinRequests ? {} : { joinRequests }),
  });
  const lockedReads = () => reads.filter((read) => (read.options as { lockMode?: LockMode } | undefined)?.lockMode !== undefined);
  return { service, organization, token, stampInputs, runs, submitted, order, reads, lockedReads };
}

const STAMP = new Date('2026-12-01T10:00:00Z');
const FIRST_ANSWER = { organizationId: ORG_ID, customerAccountId: ACCOUNT_ID, verifiedAt: STAMP };

describe('EmailVerificationService.verify — one Command (issue #2128)', () => {
  it('runs organization.email_verified once, with the stamp as its child; the bus records and emits', async () => {
    const h = harness('pending_verification');

    const result = await h.service.verify(RAW_TOKEN);

    expect(result).toMatchObject({ organizationId: ORG_ID, customerAccountId: ACCOUNT_ID });
    expect(h.runs).toHaveLength(1);
    const [run] = h.runs;
    expect(run!.command).toMatchObject({ action: 'organization.email_verified', objectType: 'organization', objectId: ORG_ID });
    expect(run!.children).toEqual(['customer_account.email_verified']);
    // The entry records the verification, not a status change it did not make.
    expect(run!.outcome.before ?? null).toBeNull();
    expect(run!.outcome.after).toEqual({ customerAccountId: ACCOUNT_ID });
    expect(run!.outcome.skipAudit).toBeUndefined();
    // The event is the Command's, so the bus dispatches it on commit and drops it on rollback.
    expect(run!.command.event?.(result)).toEqual({
      eventName: 'organization.verified.v1',
      payload: {
        eventId: expect.any(String),
        occurredAt: result.verifiedAt.toISOString(),
        organizationId: ORG_ID,
        customerAccountId: ACCOUNT_ID,
      },
    });
    expect(h.token.consumedAt).toEqual(result.verifiedAt);
  });

  it('reads the token again under a row lock inside the Command', async () => {
    const h = harness('active');

    await h.service.verify(RAW_TOKEN);

    expect(h.reads.filter((read) => read.entity === EmailVerificationToken)).toEqual([
      { entity: EmailVerificationToken, where: { tokenHash: h.token.tokenHash }, options: undefined },
      { entity: EmailVerificationToken, where: { id: TOKEN_ID }, options: { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true } },
    ]);
  });

  it('answers the click that lost the race from the stamp the other one left: no entry, no submit', async () => {
    const h = harness('active', { isPersonal: true, consumedUnderLock: true, emailVerifiedAt: STAMP });

    await expect(h.service.verify(RAW_TOKEN)).resolves.toEqual(FIRST_ANSWER);

    // The Command locked the account through its child, found the token consumed and failed.
    expect(h.runs).toEqual([]);
    expect(h.order).toEqual(['child:customer_account.email_verified:open']);
    expect(h.submitted).toEqual([]);
  });

  it('answers a link followed again as the first time, without opening a Command', async () => {
    const h = harness('active', { emailVerifiedAt: STAMP });
    (h.token as { consumedAt: Date | null }).consumedAt = new Date();

    await expect(h.service.verify(RAW_TOKEN)).resolves.toEqual(FIRST_ANSWER);

    expect(h.lockedReads()).toEqual([]);
    expect(h.runs).toEqual([]);
  });

  it.each([
    ['the account changed its address since', { emailVerifiedAt: undefined, expired: false }],
    ['the link has expired', { emailVerifiedAt: STAMP, expired: true }],
  ])('refuses a link followed again when %s', async (_why, { emailVerifiedAt, expired }) => {
    const h = harness('active', emailVerifiedAt ? { emailVerifiedAt } : {});
    Object.assign(h.token, { consumedAt: new Date(), ...(expired ? { expiresAt: new Date(Date.now() - 1) } : {}) });

    await expect(h.service.verify(RAW_TOKEN)).rejects.toMatchObject({ statusCode: 400, code: 'TOKEN_INVALID_OR_EXPIRED' });

    expect(h.runs).toEqual([]);
  });

  it('raises a failing step out of the Command, so the bus rolls every step back', async () => {
    const h = harness('active', {
      isPersonal: true,
      submit: async () => {
        throw new Error('submit failed');
      },
    });

    await expect(h.service.verify(RAW_TOKEN)).rejects.toThrow('submit failed');
    // No outcome reached the bus: nothing recorded, no event to dispatch.
    expect(h.runs).toEqual([]);
  });
});

describe('EmailVerificationService.verify — the address the link was sent to (issue #3174)', () => {
  it('names the proven address to the stamp, which compares it under its lock', async () => {
    const h = harness('active');
    const { verifiedAt } = await h.service.verify(RAW_TOKEN);
    expect(h.stampInputs).toEqual([{ verifiedAt, expectedEmail: EMAIL }]);
  });

  it.each([
    ['sent to another address', recipientProofOf(RAW_TOKEN, 'old@example.test')],
    ['issued before tokens named one', null],
  ])('refuses a link %s, and opens no Command', async (_which, recipientProof) => {
    const h = harness('active');
    Object.assign(h.token, { recipientProof });

    await expect(h.service.verify(RAW_TOKEN)).rejects.toMatchObject({ statusCode: 400, code: 'TOKEN_INVALID_OR_EXPIRED' });

    expect(h.runs).toEqual([]);
    expect(h.token.consumedAt).toBeNull();
  });
});

describe('EmailVerificationService.verify — a link that a newer one retired (issue #3174)', () => {
  it('is refused while the address is not verified', async () => {
    const h = harness('active');
    Object.assign(h.token, { consumedAt: new Date() });
    await expect(h.service.verify(RAW_TOKEN)).rejects.toMatchObject({ statusCode: 400, code: 'TOKEN_INVALID_OR_EXPIRED' });
    expect(h.runs).toEqual([]);
  });

  it('is refused when it was sent to another address, though the account is verified', async () => {
    const h = harness('active', { emailVerifiedAt: STAMP });
    Object.assign(h.token, { consumedAt: new Date(), recipientProof: recipientProofOf(RAW_TOKEN, 'old@example.test') });
    await expect(h.service.verify(RAW_TOKEN)).rejects.toMatchObject({ statusCode: 400, code: 'TOKEN_INVALID_OR_EXPIRED' });
  });
});

describe('EmailVerificationService.verify — the Organization status (issue #1893)', () => {
  it('leaves a pending organization pending: the operator, not the link, approves it', async () => {
    const h = harness('pending_verification');

    await h.service.verify(RAW_TOKEN);

    expect(h.organization.status).toBe('pending_verification');
  });

  it.each(['rejected', 'blocked', 'active'] as const)('does not move a %s organization', async (status) => {
    const h = harness(status);

    await h.service.verify(RAW_TOKEN);

    expect(h.organization.status).toBe(status);
  });
});

describe('EmailVerificationService.verify — the registrant\'s join request (191 T040, R-11)', () => {
  it.each(['active', 'pending_verification'] as const)(
    'leaves a %s personal Organization as it is, and submits the account\'s open request inside the Command',
    async (status) => {
      const h = harness(status, { isPersonal: true });

      await h.service.verify(RAW_TOKEN);

      expect(h.organization.status).toBe(status);
      expect(h.runs[0]!.children).toEqual(['customer_account.email_verified']);
      expect(h.submitted).toEqual([{ customerAccountId: ACCOUNT_ID, sameEm: true }]);
    },
  );

  it('stamps the account, claims the token, then submits — all on the Command\'s em', async () => {
    const h = harness('active', { isPersonal: true });

    await h.service.verify(RAW_TOKEN);

    expect(h.order).toEqual(['child:customer_account.email_verified:open', 'submit']);
  });

  it('submits nothing when the join requests are not composed', async () => {
    const h = harness('active', { withoutJoinRequests: true });

    await h.service.verify(RAW_TOKEN);

    expect(h.submitted).toEqual([]);
    expect(h.runs[0]!.children).toEqual(['customer_account.email_verified']);
  });
});
