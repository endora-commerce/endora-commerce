import type { ReactNode } from 'react';
import { CircleCheck, CircleDashed, CircleSlash, House } from 'lucide-react';
import type { SeoDirectiveStatus } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Badge } from '@endora-commerce/admin-kit/ui';
import { inactiveReasonKey } from '../lib/directives.js';

export interface DirectiveStatusListProps {
  /** One element per channel × language, as the admin `GET` reports it. */
  status: readonly SeoDirectiveStatus[];
  /** A channel's name, for its id. */
  channelLabel: (channelId: string) => string;
}

/**
 * `specs/220-page-robots-canonical/` T019 (FR-007) — where a page's directives apply: per channel and
 * language, the canonical override's state — active (with the address it names), active but not
 * checked (a path that is no page address there), not active and why, or the home page, whose
 * directives have no effect — and whether that version is left out of the sitemap and of its
 * siblings' alternates. Each state is an icon **and** a sentence, never colour alone.
 */
export function DirectiveStatusList({ status, channelLabel }: DirectiveStatusListProps): ReactNode {
  const t = useTranslation('seo');
  if (status.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('directives.status.empty')}</p>;
  }
  return (
    <section aria-label={t('directives.status.title')}>
      <ul className="space-y-2">
        {status.map((element) => (
          <li key={`${element.channelId}:${element.languageCode}`} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">
              {channelLabel(element.channelId)} · {element.languageCode}
            </span>
            <StatusText element={element} />
            {element.excluded ? <Badge variant="secondary">{t('directives.status.excluded')}</Badge> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function StatusText({ element }: { element: SeoDirectiveStatus }): ReactNode {
  const t = useTranslation('seo');
  const icon = 'h-4 w-4 shrink-0';
  if (element.isHome) {
    return (
      <span className="inline-flex items-center gap-1">
        <House className={icon} aria-hidden="true" />
        {t('directives.status.home')}
      </span>
    );
  }
  const canonical = element.canonical;
  if (canonical.state === 'active') {
    return (
      <span className="inline-flex items-center gap-1">
        {canonical.verified ? <CircleCheck className={icon} aria-hidden="true" /> : <CircleDashed className={icon} aria-hidden="true" />}
        {t(canonical.verified ? 'directives.status.active' : 'directives.status.activeUnverified', { path: canonical.path })}
      </span>
    );
  }
  if (canonical.state === 'inactive') {
    const reasonKey = inactiveReasonKey(canonical.reason);
    return (
      <span className="inline-flex items-center gap-1">
        <CircleSlash className={icon} aria-hidden="true" />
        {reasonKey === null ? t('directives.status.inactive') : t('directives.status.inactiveReason', { reason: t(reasonKey) })}
      </span>
    );
  }
  return <span className="text-muted-foreground">{t('directives.status.none')}</span>;
}
