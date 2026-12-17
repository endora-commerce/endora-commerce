import type { ReactNode } from 'react';
import { PageHeader } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * The screens of `url_redirects` before their editors land (`specs/213-url-redirects/` T031):
 * each palette action and the sidebar entry already lead somewhere, and the page says so in the
 * module's own words. Replaced screen by screen in T071.
 */
function Placeholder({ titleKey }: { readonly titleKey: string }): ReactNode {
  const t = useTranslation('url_redirects');
  return (
    <>
      <PageHeader title={t(titleKey)} />
      <p className="text-sm text-muted-foreground">{t('pages.placeholder.body')}</p>
    </>
  );
}

export function RulesPage(): ReactNode {
  return <Placeholder titleKey="pages.rules.title" />;
}

export function NewRulePage(): ReactNode {
  return <Placeholder titleKey="pages.newRule.title" />;
}

export function NotFoundLogPage(): ReactNode {
  return <Placeholder titleKey="pages.notFound.title" />;
}

export function TesterPage(): ReactNode {
  return <Placeholder titleKey="pages.tester.title" />;
}
