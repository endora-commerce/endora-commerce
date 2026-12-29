import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { returnsClient } from '../api/returns-client.js';

/**
 * Private customers can order and no product is marked as returnable, so none of them can withdraw
 * from a contract in the shop (issue #905). Nothing while that is not so, or cannot be read.
 */
export function NoReturnableProductsAlert(): ReactNode {
  const t = useTranslation('returns');
  const { hasPermission } = useAuth();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    void returnsClient
      .withdrawalReadiness()
      .then((answer) => {
        if (live) setMissing(answer.returnableProductsMissing);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!missing) return null;
  return (
    <Alert variant="warning">
      <AlertDescription>
        {t('readiness.noReturnableProducts')}{' '}
        {hasPermission('catalog:read') ? (
          <Link to="/products" className="font-medium underline">
            {t('readiness.openProducts')}
          </Link>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
