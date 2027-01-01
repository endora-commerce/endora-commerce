import type { ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { RouteTabs } from '@endora-commerce/admin-kit/ui';

/**
 * The sections of URL redirects under one sidebar entry: the rules, the channel status, the tester,
 * the imports, the bulk deletions and the not-found log.
 */
export function SectionTabs(): ReactNode {
  const t = useTranslation('url_redirects');
  return (
    <RouteTabs
      className="mb-4"
      tabs={[
        { to: '/url-redirects', label: t('tabs.rules') },
        { to: '/url-redirects/status', label: t('tabs.status') },
        { to: '/url-redirects/tester', label: t('tabs.tester') },
        { to: '/url-redirects/imports', label: t('tabs.imports') },
        { to: '/url-redirects/deletions', label: t('tabs.deletions') },
        { to: '/url-redirects/not-found', label: t('tabs.notFound') },
      ]}
    />
  );
}
