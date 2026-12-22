import { describe, expect, it } from 'vitest';
import { STAFF_ANNOUNCEMENTS_AUDIT_KEYS, snapshotAnnouncement } from './audit-state.js';

const ROLE = '11111111-1111-4111-8111-111111111111';

describe('staff announcement audit state (audit-state.md §6, data-model §6)', () => {
  const announcement = {
    status: 'draft' as const,
    requiresAcknowledgement: true,
    title: 'S212-TITLE',
    body: 'S212-BODY',
    version: 4,
  };
  const audience = [
    { kind: 'role', refId: ROLE, labelSnapshot: 'S212-ROLE-NAME' },
    { kind: 'everyone', refId: null, labelSnapshot: null },
  ];

  it('records names and structure only — keys within the allowlist', () => {
    const snapshot = snapshotAnnouncement(announcement, audience);
    for (const key of Object.keys(snapshot)) {
      expect(STAFF_ANNOUNCEMENTS_AUDIT_KEYS.has(key), key).toBe(true);
    }
    expect(snapshot).toEqual({
      status: 'draft',
      requiresAcknowledgement: true,
      audienceKinds: ['everyone', 'role'],
      audienceCount: 2,
      titleLength: 10,
      bodyLength: 9,
      version: 4,
    });
  });

  it('never carries the title, the body or a role name', () => {
    const text = JSON.stringify(snapshotAnnouncement(announcement, audience));
    expect(text).not.toContain('S212-TITLE');
    expect(text).not.toContain('S212-BODY');
    expect(text).not.toContain('S212-ROLE-NAME');
  });

  it('lists every key the data model names for the module’s audited writes', () => {
    expect([...STAFF_ANNOUNCEMENTS_AUDIT_KEYS].sort()).toEqual(
      [
        'acknowledgedAt',
        'audienceCount',
        'audienceKinds',
        'bodyLength',
        'changedFields',
        'erasedRecipientRows',
        'firstReadAt',
        'publishedAt',
        'recipientCount',
        'removedBellEntries',
        'requiresAcknowledgement',
        'roleIds',
        'status',
        'titleLength',
        'version',
        'withdrawnAt',
      ].sort(),
    );
  });
});
