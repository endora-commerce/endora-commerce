import type { AdminUserReadPort } from '@endora-commerce/contracts';

/** Administrator names by id, for the *Recent imports* list (spec 216, FR-030). */
export type AdminNameReader = (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;

/**
 * `admin_users` is a `degrades-without` edge: its presence is asked on every call, before the port
 * is touched, and while it is absent the answer is empty, so the caller shows no name. "First Last",
 * else the e-mail; an administrator deleted since is still named.
 */
export function createAdminNameReader(deps: {
  readonly isPresent: () => boolean;
  readonly admins: Pick<AdminUserReadPort, 'findByIds'>;
}): AdminNameReader {
  return async (ids) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0 || !deps.isPresent()) return new Map();
    const rows = await deps.admins.findByIds(unique);
    return new Map(
      rows.map((row) => {
        const full = [row.firstName, row.lastName].map((part) => part?.trim() ?? '').filter((part) => part !== '').join(' ');
        return [row.id, full === '' ? row.email : full];
      }),
    );
  };
}
