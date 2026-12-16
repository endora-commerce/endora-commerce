import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import { commandPortOperator } from './command-port-operator.js';

/**
 * Spec 202 (security review 3a, WARN 3) — the operator `quoteRequestCommandPort` writes as. The
 * system is named only for a context that has no administrator by its kind (a worker under
 * `withSystemScope`, an API key); an administrator's context with no id fails, so the operator's
 * line check never reads a lost id as the system scope.
 */
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a9';
const label = vi.fn(async () => 'Sales');

describe('quoteRequestCommandPort — the operator', () => {
  it('an administrator with an id is that administrator, with their role label', async () => {
    await expect(commandPortOperator({ kind: 'admin', actorAdminUserId: ADMIN_ID }, label)).resolves.toEqual({
      kind: 'admin',
      adminUserId: ADMIN_ID,
      roleLabel: 'Sales',
    });
  });

  it('an impersonating administrator is the real administrator', async () => {
    await expect(commandPortOperator({ kind: 'customer', actorAdminUserId: ADMIN_ID }, label)).resolves.toMatchObject({
      kind: 'admin',
      adminUserId: ADMIN_ID,
    });
  });

  it('the system and an API key are the named system', async () => {
    for (const kind of ['system', 'api_key'] as const) {
      await expect(commandPortOperator({ kind, actorAdminUserId: null }, label)).resolves.toEqual({
        kind: 'system',
        adminUserId: null,
        roleLabel: 'System',
      });
    }
  });

  it('an administrator context without an id throws rather than acting as the system', async () => {
    const refusal = commandPortOperator({ kind: 'admin', actorAdminUserId: null }, label);
    await expect(refusal).rejects.toThrow(/administrator/);
    await expect(refusal).rejects.not.toBeInstanceOf(HttpError);
  });

  /**
   * Spec 202 FR-095 (D3, P3; T118) — a customer acting for themselves is not the system. The
   * port refuses them with the platform's `403 FORBIDDEN`: no `details`, no refusal token (it is
   * the port's own authorisation, not a visibility rule), and no role label is read.
   */
  it('a customer context that is not an impersonation is refused with 403 FORBIDDEN and no details', async () => {
    const roleLabel = vi.fn(async () => 'Sales');
    const refusal = commandPortOperator({ kind: 'customer', actorAdminUserId: null }, roleLabel);
    await expect(refusal).rejects.toBeInstanceOf(HttpError);
    await expect(refusal).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN', details: undefined });
    expect(roleLabel).not.toHaveBeenCalled();
  });
});
