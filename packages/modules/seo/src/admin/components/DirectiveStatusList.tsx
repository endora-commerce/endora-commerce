import type { ReactNode } from 'react';
import { CircleCheck, CircleDashed, CircleSlash, House } from 'lucide-react';
import type { SeoDirectiveStatus, SeoEntityType } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Badge, Skeleton } from '@endora-commerce/admin-kit/ui';
import { inactiveReasonKey } from '../lib/directives.js';

export interface DirectiveStatusListProps {
  /** One element per channel × language, as the admin `GET` reports it. */
  status: readonly SeoDirectiveStatus[];
  /** A channel's name, for its id. */
  channelLabel: (channelId: string) => string;
  /**
   * The stored canonical is a path (T029, FR-007): each element whose evaluation found the page
   * holding it there names that page. Identity overrides name their target in the picker already.
   */
  canonicalIsPath?: boolean;
  /** A change is staged and not saved: the list, read from the server, does not show it yet. */
  unsaved?: boolean;
  /** The id of the host's heading for the list: it names the region, so its text is not repeated. */
  labelledBy?: string;
  /** A target page's name, where the host has it; without one the page's type is named. */
  targetLabel?: (target: { entityType: SeoEntityType; entityId: string }) => string | undefined;
}

/**
 * `specs/220-page-robots-canonical/` T019 (FR-007) — where a page's directives apply: per channel and
 * language, the canonical override's state — active (with the address it names), active but not
 * checked (a path that is no page address there), not active and why, or the home page, whose
 * directives have no effect — and whether that version is left out of the sitemap and of its
 * siblings' alternates. For a path, the page it resolves to on that channel and language (T029).
 * Each state is an icon **and** a sentence, never colour alone.
 */
export function DirectiveStatusList({ status, channelLabel, canonicalIsPath = false, unsaved = false, labelledBy, targetLabel }: DirectiveStatusListProps): ReactNode {
  const t = useTranslation('seo');
  const savedNote = unsaved ? <p className="mb-2 text-sm text-muted-foreground">{t('directives.status.unsaved')}</p> : null;
  if (status.length === 0) {
    return (
      <>
        {savedNote}
        <p className="text-sm text-muted-foreground">{t('directives.status.empty')}</p>
      </>
    );
  }
  return (
    <section {...(labelledBy !== undefined ? { 'aria-labelledby': labelledBy } : { 'aria-label': t('directives.status.title') })}>
      {savedNote}
      <ul className="space-y-2">
        {status.map((element) => (
          <li key={`${element.channelId}:${element.languageCode}`} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">
              {channelLabel(element.channelId)} · {element.languageCode}
            </span>
            <StatusText element={element} />
            {canonicalIsPath ? <ResolvesTo element={element} targetLabel={targetLabel} /> : null}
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
  if (canonical.state === 'active' && element.pageNoindex === true) {
    // The override itself holds, but this page's own `noindex` leaves it without effect (FR-004).
    return (
      <span className="inline-flex items-center gap-1">
        <CircleSlash className={icon} aria-hidden="true" />
        {t('directives.status.inactiveReason', { reason: t('directives.status.pageNoindex') })}
      </span>
    );
  }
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

/** The page a path resolves to there, whatever the override's state; nothing when no page holds it. */
function ResolvesTo({ element, targetLabel }: { element: SeoDirectiveStatus; targetLabel: DirectiveStatusListProps['targetLabel'] }): ReactNode {
  const t = useTranslation('seo');
  const canonical = element.canonical;
  if (canonical.state === 'none' || canonical.target === null) return null;
  const type = t(`entityType.${canonical.target.entityType}`);
  const name = targetLabel?.(canonical.target);
  return (
    <span className="text-muted-foreground">
      {name === undefined ? t('directives.status.resolvesToType', { type }) : t('directives.status.resolvesTo', { type, name })}
    </span>
  );
}

/**
 * The status list while the channel names load: one placeholder row per status row, in a region
 * marked busy and named by the host's heading, so no channel id is shown in the meantime.
 */
export function DirectiveStatusSkeleton({ rows, labelledBy }: { rows: number; labelledBy: string }): ReactNode {
  return (
    <section aria-labelledby={labelledBy} aria-busy="true" className="space-y-2">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-5 w-72 max-w-full" />
      ))}
    </section>
  );
}
