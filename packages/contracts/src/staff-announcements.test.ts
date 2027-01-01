import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from './errors.js';
import {
  STAFF_ANNOUNCEMENT_BODY_MAX,
  STAFF_ANNOUNCEMENT_ERROR_CODES,
  STAFF_ANNOUNCEMENT_TITLE_MAX,
  STAFF_ANNOUNCEMENTS_PERMISSIONS,
  STAFF_ANNOUNCEMENTS_SETTING_CODES,
  myStaffAnnouncementOpenResponseSchema,
  myStaffAnnouncementsListResponseSchema,
  staffAnnouncementAcknowledgeResponseSchema,
  staffAnnouncementAudienceSchema,
  staffAnnouncementCreateBodySchema,
  staffAnnouncementDetailSchema,
  staffAnnouncementListQuerySchema,
  staffAnnouncementPublishBodySchema,
  staffAnnouncementReportQuerySchema,
  staffAnnouncementReportResponseSchema,
  staffAnnouncementUpdateBodySchema,
} from './staff-announcements.js';

const ROLE_A = '7d3f7a2e-0c55-4a3b-9b8c-1f2e3d4c5b6a';
const ROLE_B = '0b6c1e8a-5d4f-4e3a-8b2c-9d8e7f6a5b4c';
const ADMIN = 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d';
const NOW = '2026-12-14T10:00:00.000Z';

describe('staffAnnouncementAudienceSchema (FR-002, FR-002a)', () => {
  it('accepts everyone alone', () => {
    expect(staffAnnouncementAudienceSchema.parse([{ kind: 'everyone' }])).toEqual([
      { kind: 'everyone' },
    ]);
  });

  it('accepts roles by uuid, and an empty list (a draft may be incomplete)', () => {
    expect(
      staffAnnouncementAudienceSchema.parse([
        { kind: 'role', refId: ROLE_A },
        { kind: 'role', refId: ROLE_B },
      ]),
    ).toHaveLength(2);
    expect(staffAnnouncementAudienceSchema.parse([])).toEqual([]);
  });

  it('refuses a role without a uuid', () => {
    expect(staffAnnouncementAudienceSchema.safeParse([{ kind: 'role', refId: 'admins' }]).success).toBe(
      false,
    );
    expect(staffAnnouncementAudienceSchema.safeParse([{ kind: 'role' }]).success).toBe(false);
  });

  it('refuses everyone combined with a role', () => {
    expect(
      staffAnnouncementAudienceSchema.safeParse([{ kind: 'everyone' }, { kind: 'role', refId: ROLE_A }])
        .success,
    ).toBe(false);
  });

  it('refuses duplicates', () => {
    expect(
      staffAnnouncementAudienceSchema.safeParse([
        { kind: 'role', refId: ROLE_A },
        { kind: 'role', refId: ROLE_A },
      ]).success,
    ).toBe(false);
    expect(
      staffAnnouncementAudienceSchema.safeParse([{ kind: 'everyone' }, { kind: 'everyone' }]).success,
    ).toBe(false);
  });

  it('accepts at most 50 entries', () => {
    const roles = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        kind: 'role' as const,
        refId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      }));
    expect(staffAnnouncementAudienceSchema.safeParse(roles(50)).success).toBe(true);
    expect(staffAnnouncementAudienceSchema.safeParse(roles(51)).success).toBe(false);
  });

  it('refuses an unknown kind and unknown keys', () => {
    expect(staffAnnouncementAudienceSchema.safeParse([{ kind: 'team', refId: ROLE_A }]).success).toBe(
      false,
    );
    expect(staffAnnouncementAudienceSchema.safeParse([{ kind: 'everyone', refId: ROLE_A }]).success).toBe(
      false,
    );
  });
});

describe('create / update / publish bodies', () => {
  it('accepts an empty create body (a draft may be incomplete)', () => {
    expect(staffAnnouncementCreateBodySchema.parse({})).toEqual({});
  });

  it('trims the title and the body and bounds them', () => {
    expect(
      staffAnnouncementCreateBodySchema.parse({ title: '  Hello  ', body: '\n Body \n' }),
    ).toEqual({ title: 'Hello', body: 'Body' });
    expect(
      staffAnnouncementCreateBodySchema.safeParse({ title: 'x'.repeat(STAFF_ANNOUNCEMENT_TITLE_MAX) })
        .success,
    ).toBe(true);
    expect(
      staffAnnouncementCreateBodySchema.safeParse({ title: 'x'.repeat(STAFF_ANNOUNCEMENT_TITLE_MAX + 1) })
        .success,
    ).toBe(false);
    expect(
      staffAnnouncementCreateBodySchema.safeParse({ title: ` ${'x'.repeat(STAFF_ANNOUNCEMENT_TITLE_MAX)} ` })
        .success,
    ).toBe(true);
    expect(
      staffAnnouncementCreateBodySchema.safeParse({ body: 'x'.repeat(STAFF_ANNOUNCEMENT_BODY_MAX) }).success,
    ).toBe(true);
    expect(
      staffAnnouncementCreateBodySchema.safeParse({ body: 'x'.repeat(STAFF_ANNOUNCEMENT_BODY_MAX + 1) })
        .success,
    ).toBe(false);
  });

  it('ignores a client-sent labelSnapshot (server-written)', () => {
    const parsed = staffAnnouncementCreateBodySchema.parse({
      audience: [{ kind: 'role', refId: ROLE_A, labelSnapshot: 'Forged' }],
    });
    expect(parsed.audience).toEqual([{ kind: 'role', refId: ROLE_A }]);
    const updated = staffAnnouncementUpdateBodySchema.parse({
      expectedVersion: 1,
      audience: [{ kind: 'role', refId: ROLE_A, labelSnapshot: 'Forged' }],
    });
    expect(updated.audience).toEqual([{ kind: 'role', refId: ROLE_A }]);
  });

  it('requires expectedVersion on update and publish', () => {
    expect(staffAnnouncementUpdateBodySchema.safeParse({ title: 'A' }).success).toBe(false);
    expect(staffAnnouncementUpdateBodySchema.safeParse({ expectedVersion: 2, title: 'A' }).success).toBe(
      true,
    );
    expect(staffAnnouncementPublishBodySchema.safeParse({}).success).toBe(false);
    expect(staffAnnouncementPublishBodySchema.safeParse({ expectedVersion: 0 }).success).toBe(false);
    expect(staffAnnouncementPublishBodySchema.parse({ expectedVersion: 3 })).toEqual({ expectedVersion: 3 });
  });

  it('refuses an unknown key on a write body', () => {
    expect(staffAnnouncementCreateBodySchema.safeParse({ status: 'published' }).success).toBe(false);
  });
});

describe('queries', () => {
  it('defaults the management list page size and bounds it', () => {
    expect(staffAnnouncementListQuerySchema.parse({})).toEqual({ limit: 25 });
    expect(staffAnnouncementListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(staffAnnouncementListQuerySchema.parse({ status: 'draft', limit: '5' })).toEqual({
      status: 'draft',
      limit: 5,
    });
  });

  it('defaults the report filter to all', () => {
    expect(staffAnnouncementReportQuerySchema.parse({})).toEqual({ filter: 'all' });
    expect(staffAnnouncementReportQuerySchema.safeParse({ filter: 'unread' }).success).toBe(false);
  });
});

describe('response schemas', () => {
  it('parses an announcement detail', () => {
    expect(
      staffAnnouncementDetailSchema.parse({
        id: ROLE_A,
        title: 'T',
        body: 'B',
        status: 'published',
        requiresAcknowledgement: true,
        version: 3,
        author: { id: ADMIN, name: null },
        audience: [{ kind: 'role', refId: ROLE_B, labelSnapshot: 'Sales' }],
        recipientCount: 0,
        publishedAt: NOW,
        publishedBy: { id: ADMIN, name: 'Ann' },
        withdrawnAt: null,
        withdrawnBy: null,
        createdAt: NOW,
        updatedAt: NOW,
      }).recipientCount,
    ).toBe(0);
  });

  it('parses a report, an erased row included', () => {
    const report = staffAnnouncementReportResponseSchema.parse({
      announcement: {
        id: ROLE_A,
        title: 'T',
        status: 'withdrawn',
        requiresAcknowledgement: false,
        publishedAt: NOW,
        withdrawnAt: NOW,
      },
      totals: { recipients: 2, read: 1, acknowledged: null, outstanding: 0, noLongerActive: 1 },
      rows: [
        {
          recipientId: ROLE_B,
          person: { id: ADMIN, name: 'Ann' },
          roleAtPublication: { id: ROLE_A, name: 'Sales' },
          state: 'read',
          noLongerActive: false,
          firstReadAt: NOW,
          acknowledgedAt: null,
        },
        {
          recipientId: ADMIN,
          person: null,
          roleAtPublication: null,
          state: 'former',
          noLongerActive: true,
          firstReadAt: null,
          acknowledgedAt: null,
        },
      ],
    });
    expect(report.rows[1]?.state).toBe('former');
    expect(
      staffAnnouncementReportResponseSchema.safeParse({
        ...report,
        announcement: { ...report.announcement, status: 'draft' },
      }).success,
    ).toBe(false);
  });

  it('parses the inbox list, the opened announcement and the acknowledgement', () => {
    expect(
      myStaffAnnouncementsListResponseSchema.parse({
        items: [
          {
            id: ROLE_A,
            title: 'T',
            publishedAt: NOW,
            requiresAcknowledgement: true,
            firstReadAt: null,
            acknowledgedAt: null,
          },
        ],
        nextCursor: null,
        unreadCount: 1,
      }).unreadCount,
    ).toBe(1);
    expect(
      myStaffAnnouncementOpenResponseSchema.parse({
        id: ROLE_A,
        title: 'T',
        body: 'B',
        publishedAt: NOW,
        requiresAcknowledgement: false,
        author: { id: ADMIN, name: null },
        firstReadAt: NOW,
        acknowledgedAt: null,
      }).firstReadAt,
    ).toBe(NOW);
    expect(
      staffAnnouncementAcknowledgeResponseSchema.safeParse({ firstReadAt: NOW, acknowledgedAt: null })
        .success,
    ).toBe(false);
  });
});

describe('vocabularies', () => {
  it('names the permission and the two settings', () => {
    expect(STAFF_ANNOUNCEMENTS_PERMISSIONS).toEqual({ MANAGE: 'staff_announcements:manage' });
    expect(STAFF_ANNOUNCEMENTS_SETTING_CODES).toEqual({
      ENABLED: 'staff_announcements.enabled',
      ACKNOWLEDGEMENT_REQUIRED_DEFAULT: 'staff_announcements.acknowledgement_required_default',
    });
  });

  it('enumerates its six error codes in ERROR_CODES', () => {
    expect([...STAFF_ANNOUNCEMENT_ERROR_CODES].sort()).toEqual([
      'STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED',
      'STAFF_ANNOUNCEMENT_INCOMPLETE',
      'STAFF_ANNOUNCEMENT_NOT_DRAFT',
      'STAFF_ANNOUNCEMENT_NOT_PUBLISHED',
      'STAFF_ANNOUNCEMENT_VERSION_CONFLICT',
      'STAFF_ANNOUNCEMENT_WITHDRAWN',
    ]);
    for (const code of STAFF_ANNOUNCEMENT_ERROR_CODES) {
      expect(ERROR_CODES[code]).toBe(code);
    }
  });
});
