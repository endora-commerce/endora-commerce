import type { ReactNode } from 'react';
import type { StaffAnnouncementStatus } from '@endora-commerce/contracts';
import { Badge } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

const VARIANT: Record<StaffAnnouncementStatus, 'secondary' | 'success' | 'outline'> = {
  draft: 'secondary',
  published: 'success',
  withdrawn: 'outline',
};

/**
 * An announcement's status in words from the bundle — never the raw code. The
 * colour only repeats what the word says (WCAG 1.4.1).
 */
export function StatusBadge(props: { status: StaffAnnouncementStatus; className?: string }): ReactNode {
  const t = useTranslation('staff_announcements');
  return (
    <Badge variant={VARIANT[props.status]} className={`shrink-0 font-medium ${props.className ?? ''}`}>
      {t(`status.${props.status}`)}
    </Badge>
  );
}
