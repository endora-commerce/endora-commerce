import { describe, expect, it, vi } from 'vitest';
import { resolveQuoteLedOwner } from './quote-led-owner.js';

/** `specs/203-quote-led-crm/` T023 (FR-017) — assigned → creator → default rule. */
const ORG = 'org';

function deps(assignable: readonly string[]) {
  return {
    isAssignable: vi.fn(async (id: string) => assignable.includes(id)),
    resolveDefault: vi.fn(async () => 'default-rep'),
    warn: vi.fn(),
  };
}

describe('the owner of a quote’s opportunity', () => {
  it('is the quote’s assignee first', async () => {
    const d = deps(['assignee', 'creator']);
    expect(await resolveQuoteLedOwner(ORG, { assignedAdminUserId: 'assignee', createdByAdminUserId: 'creator' }, d)).toBe('assignee');
    expect(d.resolveDefault).not.toHaveBeenCalled();
  });

  it('is the creating administrator when nobody is assigned', async () => {
    const d = deps(['creator']);
    expect(await resolveQuoteLedOwner(ORG, { assignedAdminUserId: null, createdByAdminUserId: 'creator' }, d)).toBe('creator');
  });

  it('is the default rule for a customer’s unassigned request', async () => {
    const d = deps([]);
    expect(await resolveQuoteLedOwner(ORG, { assignedAdminUserId: null, createdByAdminUserId: null }, d)).toBe('default-rep');
    expect(d.isAssignable).not.toHaveBeenCalled();
    expect(d.warn).not.toHaveBeenCalled();
  });

  it('falls back to the default rule, logged, when the named owner cannot hold it', async () => {
    const d = deps(['creator']);
    expect(await resolveQuoteLedOwner(ORG, { assignedAdminUserId: 'gone', createdByAdminUserId: 'creator' }, d)).toBe('default-rep');
    expect(d.warn).toHaveBeenCalledWith(expect.objectContaining({ adminUserId: 'gone', from: 'quote_assignee' }), expect.any(String));
  });
});
