import type { ReactElement } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { EditorRead } from '@endora-commerce/admin-kit/lib';
import { Button, Skeleton } from '@endora-commerce/admin-kit/ui';

/** What stands in a canvas's place until its document is there. The screen itself shows `read.error`. */
export function CanvasPlaceholder({ read }: { read: EditorRead }): ReactElement {
  const t = useTranslation('core');
  return (
    <div role="status" aria-busy={read.state === 'loading'}>
      {read.state === 'failed' ? (
        <Button type="button" variant="outline" onClick={read.retry}>
          {t('common.action.retry')}
        </Button>
      ) : (
        <>
          <p className="mb-2 text-sm text-muted-foreground">{t('common.state.loading')}</p>
          <Skeleton className="h-96 w-full" />
        </>
      )}
    </div>
  );
}
