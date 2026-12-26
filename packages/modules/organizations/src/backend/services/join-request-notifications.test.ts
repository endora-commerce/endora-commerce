import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type {
  AdminNotificationRecordPort,
  CustomerAccountReadPort,
  CustomerAccountRecord,
  CustomerNotificationRecordPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { Organization } from '../entities/organization.entity.js';
import { JoinRequestNotifications } from './join-request-notifications.js';

/**
 * `specs/191-membership-join-requests/` T058, T070 and T067's notice
 * (FR-053, FR-060 – FR-063, FR-070; `contracts/join-requests.md` §4,
 * research R-17, R-31): what the `afterCommit` outbox rows of the join-request
 * Commands deliver. A request routed to the company e-mails its active
 * Administrators, each in their language; routed to the operator, one bell
 * entry. A decision e-mails the registrant and, where `customer_notifications`
 * is present, records a centre entry. Branch Administrators are never told.
 */

const TARGET = '10000000-0000-4000-8000-000000000001';
const BRANCH = '10000000-0000-4000-8000-000000000002';
const REGISTRANT = '20000000-0000-4000-8000-000000000001';
const ADMIN_ROLE = '30000000-0000-4000-8000-000000000001';
const MEMBER_ROLE = '30000000-0000-4000-8000-000000000002';
const REQUEST = '40000000-0000-4000-8000-000000000001';

const account = (id: string, over: Partial<CustomerAccountRecord> = {}): CustomerAccountRecord =>
  ({
    id,
    email: `${id.slice(-4)}@example.test`,
    firstName: 'Jan',
    lastName: 'Kowalski',
    organizationId: TARGET,
    organizationRoleId: ADMIN_ROLE,
    blockedAt: null,
    anonymizedAt: null,
    preferredLanguage: null,
    ...over,
  }) as CustomerAccountRecord;

function harness(options: {
  request?: Partial<OrganizationJoinRequest>;
  members?: CustomerAccountRecord[];
  centre?: boolean;
  bell?: boolean;
} = {}) {
  const request = {
    id: REQUEST,
    organizationId: TARGET,
    customerAccountId: REGISTRANT,
    state: 'pending',
    routing: 'organization_administrators',
    requestedName: 'Acme as typed',
    requestedTaxId: 'PL5260001246',
    rejectionReason: null,
    placementOrganizationId: null,
    salesChannelId: null,
    language: 'pl',
    // Already 15 December in Warsaw, still the 14th in UTC.
    expiresAt: new Date('2026-12-14T23:30:00Z'),
    ...options.request,
  } as unknown as OrganizationJoinRequest;
  const organizations: Record<string, Partial<Organization>> = {
    [TARGET]: { id: TARGET, name: 'Acme Holding' },
    [BRANCH]: { id: BRANCH, name: 'Acme Kraków' },
  };
  const em = {
    findOne: async (entity: unknown, where: { id: string }) =>
      entity === OrganizationJoinRequest ? (where.id === REQUEST ? request : null) : entity === Organization ? (organizations[where.id] ?? null) : null,
  } as unknown as EntityManager;
  const sent: Array<{ code: string; to: string; language: string; variables: Record<string, unknown> }> = [];
  const centre: Array<{ customerAccountId: string; kind: string }> = [];
  const bell: Array<{ kind: string; subjectId: string; linkPath: string }> = [];
  const members = options.members ?? [
    account('20000000-0000-4000-8000-0000000000a1', { preferredLanguage: 'pl-PL' }),
    account('20000000-0000-4000-8000-0000000000a2', { preferredLanguage: 'en-US' }),
    account('20000000-0000-4000-8000-0000000000a3', { blockedAt: new Date().toISOString() } as never),
    account('20000000-0000-4000-8000-0000000000a4', { organizationRoleId: MEMBER_ROLE }),
  ];
  const registrant = account(REGISTRANT, { organizationId: BRANCH, organizationRoleId: MEMBER_ROLE, preferredLanguage: 'pl-PL', email: 'registrant@example.test' });
  const notifications = new JoinRequestNotifications({
    emFactory: () => em,
    accounts: () =>
      ({
        findById: async (id: string) => (id === REGISTRANT ? registrant : null),
        listByOrganization: async (organizationId: string) => (organizationId === TARGET ? members : []),
      }) as unknown as Pick<CustomerAccountReadPort, 'findById' | 'listByOrganization'>,
    administratorRoleId: async () => ADMIN_ROLE,
    sender: () =>
      ({
        send: async (input: { code: string; to: string; language: string; variables: Record<string, unknown> }) => {
          sent.push({ code: input.code, to: input.to, language: input.language, variables: input.variables });
          return { status: 'sent' };
        },
      }) as unknown as TransactionalEmailSender,
    channelOf: async () => ({ defaultLanguage: 'en-US', languages: ['en-US', 'pl-PL'] }),
    storefrontOrigin: async () => 'https://shop.example',
    timeZone: async () => 'Europe/Warsaw',
    centre: () =>
      options.centre === false
        ? null
        : ({ record: async (entry: { customerAccountId: string; kind: string }) => void centre.push(entry) } as unknown as CustomerNotificationRecordPort),
    bell: () =>
      options.bell === false
        ? null
        : ({ record: async (entry: { kind: string; subjectId: string; linkPath: string }) => void bell.push(entry) } as unknown as AdminNotificationRecordPort),
    log: () => undefined,
  });
  return { notifications, sent, centre, bell };
}

describe('a request routed to the company (T058)', () => {
  it('e-mails every active Administrator of the target, each in their language, and nobody else', async () => {
    const h = harness();

    await h.notifications.submitted(REQUEST, { state: 'pending', routing: 'organization_administrators' });

    expect(h.sent.map((m) => [m.code, m.to, m.language])).toEqual([
      ['organization_join_request_received', '00a1@example.test', 'pl-PL'],
      ['organization_join_request_received', '00a2@example.test', 'en-US'],
    ]);
    expect(h.sent[0]!.variables).toMatchObject({
      requestedName: 'Acme as typed',
      taxId: 'PL5260001246',
      registrantName: 'Jan Kowalski',
      registrantEmail: 'registrant@example.test',
      reviewUrl: expect.stringMatching(/^https:\/\/shop\.example\//),
      expiresOn: '15 grudnia 2026',
    });
    // Each recipient reads the day in their own language (issue #2991).
    expect(h.sent[1]!.variables).toMatchObject({ expiresOn: 'December 15, 2026' });
    expect(h.bell).toEqual([]);
  });

  it('writes in the channel’s default language to a recipient whose own it does not offer (#3346)', async () => {
    const h = harness({ members: [account('20000000-0000-4000-8000-0000000000a1', { preferredLanguage: 'de-DE' })] });
    await h.notifications.submitted(REQUEST, { state: 'pending', routing: 'organization_administrators' });
    expect(h.sent.map((m) => m.language)).toEqual(['en-US']);
  });

  it('tells nobody when the request is no longer pending', async () => {
    const h = harness({ request: { state: 'withdrawn' } as never });
    await h.notifications.submitted(REQUEST, { state: 'pending', routing: 'organization_administrators' });
    expect(h.sent).toEqual([]);
  });
});

describe('a request routed to the operator (T070)', () => {
  it('records one bell entry and sends no e-mail', async () => {
    const h = harness({ request: { routing: 'operator' } as never });

    await h.notifications.submitted(REQUEST, { state: 'pending', routing: 'operator' });

    expect(h.bell).toEqual([expect.objectContaining({ kind: 'organizations.join_request_queued', subjectId: REQUEST, linkPath: `/organizations/join-requests?request=${REQUEST}` })]);
    expect(h.sent).toEqual([]);
  });

  it('records nothing and does not fail when admin_notifications is absent', async () => {
    const h = harness({ request: { routing: 'operator' } as never, bell: false });
    await expect(h.notifications.submitted(REQUEST, { state: 'pending', routing: 'operator' })).resolves.toBeUndefined();
    expect(h.bell).toEqual([]);
  });
});

describe('a decision tells the registrant (T058, T067)', () => {
  it('approved into the target names the target only', async () => {
    const h = harness({ request: { state: 'approved', placementOrganizationId: TARGET } as never });

    await h.notifications.decided(REQUEST, { state: 'approved' });

    expect(h.sent).toEqual([
      { code: 'organization_join_request_approved', to: 'registrant@example.test', language: 'pl-PL', variables: { organizationName: 'Acme Holding', companyName: '' } },
    ]);
    expect(h.centre).toEqual([expect.objectContaining({ customerAccountId: REGISTRANT, kind: 'organizations.join_request_approved' })]);
  });

  it('approved into a branch names the branch and the company; the branch\'s Administrators hear nothing (R-31)', async () => {
    const h = harness({ request: { state: 'approved', placementOrganizationId: BRANCH } as never });

    await h.notifications.decided(REQUEST, { state: 'approved' });

    expect(h.sent.map((m) => [m.to, m.variables])).toEqual([['registrant@example.test', { organizationName: 'Acme Kraków', companyName: 'Acme Holding' }]]);
  });

  it('rejected carries the reason when one was given', async () => {
    const h = harness({ request: { state: 'rejected', rejectionReason: 'We do not know you.' } as never });

    await h.notifications.decided(REQUEST, { state: 'rejected' });

    expect(h.sent).toEqual([
      expect.objectContaining({ code: 'organization_join_request_rejected', variables: { requestedName: 'Acme as typed', reason: 'We do not know you.' } }),
    ]);
  });

  it('expired is told too', async () => {
    const h = harness({ request: { state: 'expired' } as never });
    await h.notifications.decided(REQUEST, { state: 'expired' });
    expect(h.sent.map((m) => m.code)).toEqual(['organization_join_request_expired']);
    expect(h.centre.map((c) => c.kind)).toEqual(['organizations.join_request_expired']);
  });

  it('a withdrawal tells nobody', async () => {
    const h = harness({ request: { state: 'withdrawn' } as never });
    await h.notifications.decided(REQUEST, { state: 'withdrawn' });
    expect(h.sent).toEqual([]);
    expect(h.centre).toEqual([]);
  });

  it('with customer_notifications absent, the e-mail only', async () => {
    const h = harness({ request: { state: 'rejected' } as never, centre: false });
    await h.notifications.decided(REQUEST, { state: 'rejected' });
    expect(h.sent).toHaveLength(1);
    expect(h.centre).toEqual([]);
  });
});
