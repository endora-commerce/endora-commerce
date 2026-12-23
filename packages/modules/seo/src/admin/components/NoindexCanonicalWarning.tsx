import type { ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { SeoPageRobotsToken } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { noindexCanonicalConflict } from '../lib/directives.js';

export interface NoindexCanonicalWarningProps {
  robots: SeoPageRobotsToken | null;
  canonical: string | null;
}

/**
 * `specs/220-page-robots-canonical/` FR-004 — a canonical page has no effect while the page is
 * `noindex`: search engines drop the page and ignore where it points. Computed from the values the
 * editor shows, never returned by a save. The live region stays mounted, empty until it applies, so
 * the warning is announced when a change makes it apply (WCAG 4.1.3).
 */
export function NoindexCanonicalWarning({ robots, canonical }: NoindexCanonicalWarningProps): ReactNode {
  const t = useTranslation('seo');
  const applies = noindexCanonicalConflict(robots, canonical);
  return (
    <div role="status" aria-live="polite">
      {applies ? (
        // The region around it announces; the banner itself is not a second live region.
        <Alert variant="warning" live="off">
          <TriangleAlert className="h-4 w-4" aria-hidden="true" />
          <AlertDescription>{t('directives.warning.noindexCanonical')}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
