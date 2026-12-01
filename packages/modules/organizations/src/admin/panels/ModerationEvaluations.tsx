import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import type { ModerationEvaluationListResponse, ModerationEvaluationRecord } from '@endora-commerce/contracts';
import { apiClient, formatDateTime } from '@endora-commerce/admin-kit/lib';
import { Button, Skeleton } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { moderationTriggerLabels, moderationVerdictLabels, policyFailureKindLabels } from '../lib/labels.js';

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'ready'; readonly items: readonly ModerationEvaluationRecord[] };

/**
 * The automatic evaluation of a pending Organization (`specs/188-policy-points/`
 * FR-040, FR-044): the latest one — verdict, trigger and time, its reasons,
 * the rules that failed (each counted as a hold) and those skipped because
 * their module was switched off — and the earlier ones behind a disclosure.
 * "No automatic evaluation" for an Organization registered before the policy
 * existed. Read-only: the moderation actions above stay the operator's.
 */
export function ModerationEvaluations({ organizationId }: { organizationId: string }): ReactNode {
  const t = useTranslation('organizations');
  const { language } = useTranslationContext();
  const headingId = useId();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    let alive = true;
    setLoad({ kind: 'loading' });
    Promise.resolve()
      .then(() =>
        apiClient.get<ModerationEvaluationListResponse>(`/api/v1/admin/organizations/${organizationId}/moderation-evaluations`),
      )
      .then((res) => {
        if (alive) setLoad({ kind: 'ready', items: res?.items ?? [] });
      })
      .catch(() => {
        if (alive) setLoad({ kind: 'error' });
      });
    return () => {
      alive = false;
    };
  }, [organizationId, attempt]);

  const rule = (entry: { moduleId: string; participantId: string }): string =>
    t('moderation.policy.rule', { module: entry.moduleId, rule: entry.participantId });

  const evaluation = (item: ModerationEvaluationRecord): ReactNode => (
    <div className="space-y-2">
      <p className="text-sm font-medium">
        {t('moderation.policy.summary', {
          verdict: moderationVerdictLabels.label(t, item.verdict),
          trigger: moderationTriggerLabels.label(t, item.trigger),
          time: formatDateTime(item.createdAt, language),
        })}
      </p>
      <div>
        <p className="text-xs text-muted-foreground">{t('moderation.policy.reasons')}</p>
        <ul className="list-disc pl-5 text-sm">
          {item.reasons.map((reason) => (
            <li key={`${reason.moduleId}:${reason.participantId}:${reason.code}`}>{reason.label}</li>
          ))}
        </ul>
      </div>
      {item.failed.length > 0 ? (
        <div>
          <p className="text-xs text-muted-foreground">{t('moderation.policy.failed')}</p>
          <ul className="list-disc pl-5 text-sm">
            {item.failed.map((entry) => (
              <li key={`${entry.moduleId}:${entry.participantId}`}>
                {rule(entry)} — {policyFailureKindLabels.label(t, entry.kind)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {item.skipped.length > 0 ? (
        <div>
          <p className="text-xs text-muted-foreground">{t('moderation.policy.skipped')}</p>
          <ul className="list-disc pl-5 text-sm">
            {item.skipped.map((entry) => (
              <li key={`${entry.moduleId}:${entry.participantId}`}>{rule(entry)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );

  return (
    <section aria-labelledby={headingId} aria-busy={load.kind === 'loading'} className="space-y-2" data-section="moderation-evaluations">
      <h3 id={headingId} className="text-sm font-semibold">
        {t('moderation.policy.heading')}
      </h3>
      {/* Mounted before it has text, so the loading state is announced (WCAG 4.1.3). */}
      <div role="status" aria-live="polite" className="sr-only">
        {load.kind === 'loading' ? t('moderation.policy.loading') : ''}
      </div>
      {load.kind === 'loading' ? <Skeleton className="h-12 w-full" /> : null}
      {load.kind === 'error' ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {/* The failure is announced by its own alert: the status region above empties on error. */}
          <p role="alert">{t('moderation.policy.loadFailed')}</p>
          <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={retry}>
            {t('moderation.policy.retry')}
          </Button>
        </div>
      ) : null}
      {load.kind === 'ready' && load.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('moderation.policy.noEvaluation')}</p>
      ) : null}
      {load.kind === 'ready' && load.items.length > 0 ? (
        <>
          {evaluation(load.items[0]!)}
          {load.items.length > 1 ? (
            <details className="text-sm">
              <summary className="cursor-pointer py-2">{t('moderation.policy.history', { count: load.items.length - 1 })}</summary>
              <ol className="space-y-3 pl-1">
                {load.items.slice(1).map((item) => (
                  <li key={item.id}>{evaluation(item)}</li>
                ))}
              </ol>
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
