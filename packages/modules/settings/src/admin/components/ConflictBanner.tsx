import type { ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Button } from '@endora-commerce/admin-kit/ui';
interface Props {
  message: string;
  onRefresh: () => void;
}

/**
 * Surface used when the server returns 409 VERSION_CONFLICT (someone else
 * modified the setting between this client's load and save). Asks the user
 * to refresh and retry — matches the pattern used in feature 003 governance.
 */
export function ConflictBanner({ message, onRefresh }: Props): ReactNode {
  const t = useTranslation('settings');
  return (
    <Alert className="border-amber-300 bg-amber-50 text-amber-900">
      <AlertDescription className="flex items-center justify-between gap-4">
        <span>{message}</span>
        <Button variant="outline" size="sm" onClick={onRefresh}>
          {t('conflict.refresh')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
