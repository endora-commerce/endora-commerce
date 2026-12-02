import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useSurfaceVisibility } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { joinRequestsApi } from '../api/join-requests.js';

/**
 * `specs/191-membership-join-requests/` (`contracts/admin-api.md` §3) — the
 * Organization detail's *Join requests (n)* link, in the members section's
 * header, to the queue filtered by the Organization. Shown only to an operator
 * holding `organizations:read-join-requests`, and only while `n > 0` pending
 * requests wait. The count is one row's read of the queue (`pageSize=1`); a
 * failed read shows nothing, as zero would.
 */
export function JoinRequestsLink({ organizationId }: { organizationId: string }): ReactNode {
  const own = useTranslation('organizations');
  const isVisible = useSurfaceVisibility();
  const canRead = isVisible({ module: 'organizations', requiredPermission: 'organizations:read-join-requests' });
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!canRead) return;
    let live = true;
    joinRequestsApi
      .list({ state: 'pending', organizationId, pageSize: 1 })
      .then((page) => {
        const total = page?.meta?.total;
        if (live) setCount(typeof total === 'number' ? total : 0);
      })
      .catch(() => {
        if (live) setCount(0);
      });
    return () => {
      live = false;
    };
  }, [canRead, organizationId]);

  if (!canRead || count <= 0) return null;
  return (
    <Link
      className="inline-flex min-h-11 items-center text-sm underline underline-offset-2 sm:min-h-8"
      to={`/organizations/join-requests?organizationId=${organizationId}`}
    >
      {own('joinRequests.link.organizationDetail', { count: String(count) })}
    </Link>
  );
}
