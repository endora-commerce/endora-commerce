import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort, EmailMailerPort, TemplateEmailSendInput } from '@endora-commerce/contracts';
import { OrganizationModerationService, type ModerationStatusChange } from './organization-moderation-service.js';

/**
 * `specs/186-aggregate-ports/` research R-16.4 — the customer moderation notice
 * is sent by this module's subscriber of `organization.status_changed.v1`, by
 * the event alone: an approval out of `pending_verification`, and a rejection
 * the caller did not silence (`notifyCustomer`). Block, unblock and a silenced
 * rejection send nothing, and a failure to send never reaches the transition.
 */

const ORG = '00000000-0000-4000-8000-000000186401';
const ADMIN_ROLE = '00000000-0000-4000-8000-000000186402';

interface HarnessOptions {
  mailerFails?: boolean;
  registeredOn?: string | null;
  connected?: ReadonlyArray<{ id: string; active: boolean }>;
  language?: string | null;
}

function harness(options: HarnessOptions = {}) {
  const org = { id: ORG, name: 'Notice Co', version: 4, registeredSalesChannelId: options.registeredOn ?? null };
  const templated: TemplateEmailSendInput[] = [];
  const reads: Array<Record<string, unknown> | undefined> = [];
  const em = {
    async findOne(entity: { name?: string }, _where: unknown, findOptions?: Record<string, unknown>) {
      if (entity?.name === 'OrganizationRole') return { id: ADMIN_ROLE };
      reads.push(findOptions);
      return org;
    },
  } as unknown as EntityManager;
  const sent: Array<{ messageId: string; subject: string; text: string }> = [];
  const mailer = {
    async send(input: { messageId: string; subject: string; text: string }) {
      if (options.mailerFails) throw new Error('smtp down');
      sent.push(input);
      return { status: 'sent' };
    },
  } as unknown as EmailMailerPort;
  const accounts = {
    async listByOrganization() {
      return [{ email: 'buyer@example.test', organizationRoleId: ADMIN_ROLE, preferredLanguage: options.language ?? null }];
    },
  } as unknown as CustomerAccountReadPort;
  const service = new OrganizationModerationService(
    () => em,
    { run: async () => { throw new Error('not used'); } },
    mailer,
    accounts,
    // No moderation policy: this test drives the transitions, not the reactor.
    undefined,
    {
      async trySend(input) {
        templated.push(input);
        return options.connected !== undefined;
      },
    },
    async () => options.connected ?? [],
    async () => ({ defaultLanguage: 'pl-PL', languages: ['pl-PL', 'en-US'] }),
  );
  return { service, sent, reads, templated };
}

const SHOP_A = '00000000-0000-4000-8000-000000310701';
const SHOP_B = '00000000-0000-4000-8000-000000310702';
const on = (id: string, active = true) => ({ id, active });

const change = (over: Partial<ModerationStatusChange>): ModerationStatusChange => ({
  organizationId: ORG,
  newStatus: 'active',
  previousStatus: 'pending_verification',
  reason: null,
  notifyCustomer: true,
  ...over,
});

describe('OrganizationModerationService.notifyStatusChanged (186 R-16.4)', () => {
  it('sends the approval notice, naming the version the transition left, read fresh', async () => {
    const h = harness();
    await h.service.notifyStatusChanged(change({}));
    expect(h.sent).toEqual([
      expect.objectContaining({ messageId: `organization.approved.${ORG}.4`, subject: 'Your organization has been verified' }),
    ]);
    expect(h.reads).toEqual([{ refresh: true }]);
  });

  it('sends the rejection notice with the reason the event carries', async () => {
    const h = harness();
    await h.service.notifyStatusChanged(change({ newStatus: 'rejected', reason: 'Missing documents' }));
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.text).toContain('Missing documents');
  });

  it('sends nothing for a silenced rejection, a block, or an unblock', async () => {
    const h = harness();
    await h.service.notifyStatusChanged(change({ newStatus: 'rejected', reason: 'x', notifyCustomer: false }));
    await h.service.notifyStatusChanged(change({ newStatus: 'blocked', previousStatus: 'active', notifyCustomer: false }));
    await h.service.notifyStatusChanged(change({ newStatus: 'active', previousStatus: 'blocked', notifyCustomer: false }));
    // Even an event that asked for it: unblocking is not an approval.
    await h.service.notifyStatusChanged(change({ newStatus: 'active', previousStatus: 'blocked' }));
    expect(h.sent).toEqual([]);
  });

  it('swallows and logs a failure to send', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness({ mailerFails: true });
    await expect(h.service.notifyStatusChanged(change({}))).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('the language and the channel of the e-mail (issue #3107)', () => {
  const DECISIONS = [change({}), change({ newStatus: 'rejected', reason: 'Missing documents' })];

  it.each([
    ['the channel the company registered on, among several', { registeredOn: SHOP_B, connected: [on(SHOP_A), on(SHOP_B)] }, SHOP_B],
    ['the only channel left when the company is no longer connected to it', { registeredOn: SHOP_B, connected: [on(SHOP_A)] }, SHOP_A],
    ['the only active channel when it is not active', { registeredOn: SHOP_B, connected: [on(SHOP_A), on(SHOP_B, false)] }, SHOP_A],
    ['the only channel of a company registered before it was recorded', { connected: [on(SHOP_B)] }, SHOP_B],
    ['the default channel when that only channel is not active', { connected: [on(SHOP_B, false)] }, null],
    ['the default channel when it was not recorded and there are several', { connected: [on(SHOP_A), on(SHOP_B)] }, null],
  ])('uses %s', async (_name, options, expected) => {
    for (const decision of DECISIONS) {
      const h = harness({ ...options, language: 'en-US' });
      await h.service.notifyStatusChanged(decision);
      expect(h.templated).toEqual([expect.objectContaining({ salesChannelId: expected, language: 'en-US' })]);
      expect(h.sent).toEqual([]);
    }
  });

  it.each([
    ['has none', null],
    ['has one the channel does not offer (issue #3346)', 'de-DE'],
  ])('takes the channel’s default language when the account %s', async (_name, language) => {
    const h = harness({ registeredOn: SHOP_A, connected: [on(SHOP_A)], language });
    await h.service.notifyStatusChanged(change({}));
    expect(h.templated).toEqual([expect.objectContaining({ salesChannelId: SHOP_A, language: 'pl-PL' })]);
  });
});
