import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { returnsClient } from '../api/returns-client.js';

/** The returns whose unconfirmed refunds a refused one would have fitted without (issue #3419). */
export function heldByReturns(err: unknown): string[] {
  const keys = err instanceof ApiError ? (err.envelope.error.details as { unconfirmedKeys?: unknown } | undefined)?.unconfirmedKeys : null;
  return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string') : [];
}

export function HeldByUnconfirmedRefunds({ caseIds }: { caseIds: readonly string[] }): ReactNode {
  const tr = useTranslation('returns');
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    for (const id of caseIds) {
      returnsClient.get(id).then(
        (rc) => live && setNumbers((known) => ({ ...known, [id]: rc.rmaNumber ?? id })),
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, [caseIds]);
  if (caseIds.length === 0) return null;
  return (
    <Alert variant="warning">
      <AlertDescription>
        <p>{tr('detail.closedRefund.held')}</p>
        <ul className="list-disc pl-5">
          {caseIds.map((id) => (
            <li key={id}>
              <Link to={`/returns/${id}`} className="underline underline-offset-2">
                {numbers[id] ?? id}
              </Link>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
