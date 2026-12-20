import type { AdminUserReadPort } from '@endora-commerce/contracts';

/**
 * Administrator names by id (`specs/213-url-redirects/` T160, owner ruling): what the *Bulk
 * deletions* page and the tester runs show beside an administrator id.
 *
 * `admin_users` is a `degrades-without` edge (`manifest.ts`), not a dependency: presence is probed
 * on every call, before the port is touched, and with `admin_users` absent the answer is an empty
 * map, so the caller keeps the id and answers a `null` name. A call made while it is present is
 * never caught: a refusal then is a fault, not the degrade.
 *
 * Modelled on `organizations`' `adminDisplayNames()`: "First Last", else the e-mail, and the wider
 * read (no `activeOnly`), so an administrator deleted since is still named.
 */
export type AdminNameReader = (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;

export function createAdminNameReader(deps: {
  /** Whether `admin_users` is present; read on every call. */
  readonly isPresent: () => boolean;
  readonly admins: Pick<AdminUserReadPort, 'findByIds'>;
}): AdminNameReader {
  return async (ids) => {
    const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
    if (unique.length === 0 || !deps.isPresent()) return new Map();
    const rows = await deps.admins.findByIds(unique);
    return new Map(
      rows.map((row) => {
        const full = [row.firstName ?? '', row.lastName ?? ''].map((part) => part.trim()).filter((part) => part.length > 0).join(' ');
        return [row.id, full.length > 0 ? full : row.email];
      }),
    );
  };
}
