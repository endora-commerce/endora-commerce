import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { AdminOrganizationDetail, OrganizationTaxIdValidationRecord } from '@endora-commerce/contracts';
import { ApiError, apiClient, formatDateTime } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, EditorSection, InlineStatus, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  attemptNotes,
  newestRegistrationRow,
  registryComparisonRows,
  vatStatusKey,
  vatValidationResultTone,
} from './vat-validation-view.js';
import { ImmediateBadge } from '@endora-commerce/admin-kit/components';

type Outcome = 'validated' | 'failed' | 'deferred' | 'unverified';
type Provider = OrganizationTaxIdValidationRecord['provider'];
type ValidationRecord = OrganizationTaxIdValidationRecord;

export type TaxIdRetryState = NonNullable<NonNullable<AdminOrganizationDetail['vatValidation']>['retry']>;

export interface VatValidationPanelProps {
  organizationId: string;
  /** Current "last validation" summary fields from the Organization detail. */
  summary: {
    outcome: Outcome | null;
    provider: Provider | null;
    validatedAt: string | null;
    /** Issue #1878 — the automatic retry of a lookup the registry did not answer. */
    retry?: TaxIdRetryState | null;
  };
  /**
   * Whether the actor holds `customers:manage`, which both the history read and
   * the trigger require (issue #2100). Without it the panel shows only the
   * summary the Organization detail already carries: no history fetch, no
   * buttons, never a 403.
   */
  canManage: boolean;
  /** Called after a successful trigger so the parent can re-fetch the Organization. */
  onChanged: () => void | Promise<void>;
  /** Feature 173 — the heading's id, so the moderation notice can link here. */
  headingId?: string;
  /** Feature 173 — the history as loaded, for the moderation notice's divergence count. */
  onHistoryLoaded?: (items: readonly ValidationRecord[]) => void;
}

/**
 * A provider's label. `gus_pl` (feature 173) is worded in this module's bundle;
 * the three older providers keep their `core` keys.
 */
function useProviderLabel(): (provider: Provider) => string {
  const t = useTranslation('core');
  const tm = useTranslation('organizations');
  return (provider) =>
    provider === 'gus_pl' ? tm('vatValidation.provider.gus_pl') : t(`organizations.vatValidation.provider.${provider}`);
}

/**
 * VatValidationPanel — admin surface for feature 026 US7.
 *
 * Top section: summary chip + "Validate now" + "Validate now (auto-fill)".
 * Bottom section: validation-attempt history (newest first), one row
 * per call against VIES / Ministerstwo Finansów / format-only path.
 *
 * The auto-fill button is only enabled when the most recent result was
 * `validated` AND carried a `legalNameReturned`. Clicking it re-runs
 * validation with `applyAutoFill: true` — the backend stamps the org's
 * `legalName` + bumps `version` atomically.
 */
export function VatValidationPanel(props: VatValidationPanelProps): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('core');
  const tm = useTranslation('organizations');
  const providerLabel = useProviderLabel();
  // Held in a ref: a parent's inline callback must not re-create `refresh`
  // and so re-run the load on every render.
  const onHistoryLoaded = useRef(props.onHistoryLoaded);
  onHistoryLoaded.current = props.onHistoryLoaded;
  const [items, setItems] = useState<ValidationRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Issue #1499 (UX audit SALES-17, DEC-12 a) — the outcome is said beside the
  // buttons, in a region mounted before it has text, not as a success banner.
  const { props: statusProps, show: showStatus, clear: clearStatus } = useInlineStatus();

  const { canManage } = props;
  const refresh = useCallback(async (): Promise<void> => {
    if (!canManage) return;
    setError(null);
    try {
      const res = await apiClient.get<{ items: ValidationRecord[] }>(
        `/api/v1/admin/organizations/${props.organizationId}/vat-validations`,
      );
      setItems(res.items);
      onHistoryLoaded.current?.(res.items);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.envelope.error.message
          : t('organizations.vatValidation.error.load'),
      );
    }
  }, [canManage, props.organizationId, t]);

  useEffect((): void => {
    void refresh();
  }, [refresh]);

  const trigger = useCallback(
    async (applyAutoFill: boolean): Promise<void> => {
      if (busy) return;
      setBusy(true);
      setError(null);
      clearStatus();
      try {
        const res = await apiClient.post<{ outcome: Outcome; errorKind: string | null }>(
          `/api/v1/admin/organizations/${props.organizationId}/vat-validations`,
          { providerHint: 'auto', applyAutoFill },
        );
        showStatus(t(`organizations.vatValidation.success.${res.outcome}`), vatValidationResultTone(res.outcome));
        await Promise.all([refresh(), props.onChanged()]);
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.envelope.error.message
            : t('organizations.vatValidation.error.trigger'),
        );
      } finally {
        setBusy(false);
      }
    },
    [busy, props, refresh, t, showStatus, clearStatus],
  );

  const retryText = (retry: TaxIdRetryState): string =>
    retry.nextAttemptAt
      ? tm('vatValidation.retry.waiting', {
          when: formatDateTime(retry.nextAttemptAt, language),
          attempt: retry.attempts + 1,
          max: retry.maxAttempts,
        })
      : tm('vatValidation.retry.ended', {
          since: formatDateTime(retry.since, language),
          attempts: retry.attempts,
          max: retry.maxAttempts,
        });

  const registration = newestRegistrationRow(items);
  const lastOutcome = items[0]?.outcome ?? props.summary.outcome;
  const lastHasLegalName = Boolean(items[0]?.legalNameReturned);
  const canAutoFill = lastOutcome === 'validated' && lastHasLegalName;

  return (
    // Issue #1515 — a section of the Tax tab's card, not a card of its own. `headingId` names
    // the section, so the moderation notice's link lands on (and focuses) it.
    <EditorSection
      {...(props.headingId ? { id: props.headingId, tabIndex: -1 } : {})}
      className="scroll-mt-4 focus-visible:outline-none"
      title={
        <>
          {t('organizations.vatValidation.title')}
          <ImmediateBadge className="align-middle" />
        </>
      }
    >
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">
            {t('organizations.vatValidation.lastResult')}:
          </span>
          <OutcomeBadge outcome={props.summary.outcome} />
          {props.summary.provider ? (
            <span className="text-muted-foreground">
              {providerLabel(props.summary.provider)}
            </span>
          ) : null}
          {props.summary.validatedAt ? (
            <span className="text-muted-foreground">
              · {formatDateTime(props.summary.validatedAt, language)}
            </span>
          ) : null}
        </div>

        {props.summary.retry ? <p className="m-0 text-sm text-muted-foreground">{retryText(props.summary.retry)}</p> : null}

        {canManage ? (
        <div className="flex flex-wrap items-center gap-2">
          {/* Outline: the page Save is the screen's one primary (Von Restorff). */}
          <Button variant="outline" onClick={(): void => void trigger(false)} disabled={busy}>
            {t('organizations.vatValidation.action.validateNow')}
          </Button>
          <Button
            variant="outline"
            onClick={(): void => void trigger(true)}
            disabled={busy || !canAutoFill}
            title={
              !canAutoFill
                ? t('organizations.vatValidation.action.autoFillHint')
                : undefined
            }
          >
            {t('organizations.vatValidation.action.validateAndAutoFill')}
          </Button>
          <InlineStatus {...statusProps} />
        </div>
        ) : null}

        {registration ? <RegistrySnapshotCard row={registration} /> : null}

        {items.length > 0 ? (
          <div className="pt-2">
            <h3 className="mb-2 text-sm font-medium text-muted-foreground">
              {t('organizations.vatValidation.historyTitle')}
            </h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('organizations.vatValidation.column.when')}</TableHead>
                  <TableHead>{tm('vatValidation.column.origin')}</TableHead>
                  <TableHead>{t('organizations.vatValidation.column.provider')}</TableHead>
                  <TableHead>{t('organizations.vatValidation.column.outcome')}</TableHead>
                  <TableHead>{t('organizations.vatValidation.column.legalName')}</TableHead>
                  <TableHead>{t('organizations.vatValidation.column.error')}</TableHead>
                  <TableHead>{tm('vatValidation.column.details')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-xs">{formatDateTime(r.createdAt, language)}</TableCell>
                    <TableCell className="text-xs">{tm(`vatValidation.origin.${r.origin}`)}</TableCell>
                    <TableCell className="text-xs">{providerLabel(r.provider)}</TableCell>
                    <TableCell>
                      <OutcomeBadge outcome={r.outcome} />
                    </TableCell>
                    <TableCell className="text-xs">{r.legalNameReturned ?? '—'}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {r.errorKind ?? '—'}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      <RegistrationDetails row={r} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
    </EditorSection>
  );
}

/**
 * Feature 173 — a registration row's details: the Polish sources in force, the
 * VAT and activity status, the REGON, and every registry that failed or was not
 * asked. Nothing for an administrator's row.
 */
function RegistrationDetails({ row }: { row: ValidationRecord }): ReactNode {
  const tm = useTranslation('organizations');
  const details = row.registryDetails;
  if (!details) return '—';
  const vat = vatStatusKey(row);
  const lines: string[] = [];
  if (details.plSources) {
    lines.push(tm('vatValidation.sources', { sources: tm(`vatValidation.plSources.${details.plSources}`) }));
  }
  if (vat) lines.push(tm(`vatValidation.vatStatus.${vat}`));
  if (details.activityStatus === 'ceased') lines.push(tm('vatValidation.activity.ceased'));
  if (details.regon) lines.push(tm('vatValidation.regon', { regon: details.regon }));
  for (const note of attemptNotes(row)) {
    lines.push(
      tm('vatValidation.attempt.failed', {
        provider: tm(`vatValidation.provider.${note.provider}`),
        reason: tm(`vatValidation.attempt.reason.${note.reason}`),
      }),
    );
  }
  return (
    <ul className="m-0 list-none space-y-0.5 p-0">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/**
 * Feature 173 — "Registry data at registration": what the registry answered
 * beside what the customer submitted, field by field. A differing field carries
 * an icon **and** the word, never colour alone (WCAG 1.4.1).
 */
function RegistrySnapshotCard({ row }: { row: ValidationRecord }): ReactNode {
  const { language } = useTranslationContext();
  const tm = useTranslation('organizations');
  const providerLabel = useProviderLabel();
  const rows = registryComparisonRows(row);
  const details = row.registryDetails;
  const hasRegistryData = rows.some((entry) => entry.registry !== null && entry.registry !== '');
  const anyDiffers = rows.some((entry) => entry.differs);
  return (
    <section className="rounded-md border p-3" aria-labelledby={`registry-snapshot-${row.id}`}>
      <h3 id={`registry-snapshot-${row.id}`} className="m-0 text-sm font-medium">
        {tm('vatValidation.registry.heading')}
      </h3>
      <p className="mt-1 mb-2 text-xs text-muted-foreground">
        {tm('vatValidation.registry.fetchedFrom', {
          source: providerLabel(details?.dataSource ?? row.provider),
          when: formatDateTime(details?.fetchedAt ?? row.createdAt, language),
        })}
      </p>
      {!hasRegistryData ? (
        <p className="m-0 text-sm text-muted-foreground">{tm('vatValidation.registry.empty')}</p>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tm('vatValidation.registry.column.field')}</TableHead>
                <TableHead>{tm('vatValidation.registry.column.registry')}</TableHead>
                <TableHead>{tm('vatValidation.registry.column.submitted')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((entry) => (
                <TableRow key={entry.field}>
                  <TableCell className="text-xs font-medium">
                    {tm(`vatValidation.registry.field.${entry.field}`)}
                  </TableCell>
                  <TableCell className="text-xs">{entry.registry ?? '—'}</TableCell>
                  <TableCell className="text-xs">
                    <span>{entry.submitted}</span>
                    {entry.differs ? (
                      // The admin kit's warning badge (Principle IX): its own dark-mode
                      // pair, where a bare amber text colour fell below 4.5:1.
                      <Badge variant="warning" className="ml-2 gap-1">
                        <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5" />
                        {tm('vatValidation.registry.differs')}
                      </Badge>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!anyDiffers ? (
            <p className="mt-2 mb-0 text-sm text-muted-foreground">{tm('vatValidation.registry.matches')}</p>
          ) : null}
        </>
      )}
    </section>
  );
}

function OutcomeBadge({ outcome }: { outcome: Outcome | null }): ReactNode {
  const t = useTranslation('core');
  if (!outcome) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  const palette: Record<Outcome, string> = {
    validated: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    failed: 'bg-rose-100 text-rose-900 border-rose-300',
    deferred: 'bg-amber-100 text-amber-900 border-amber-300',
    unverified: 'bg-slate-200 text-slate-700 border-slate-300',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${palette[outcome]}`}
    >
      {t(`organizations.vatValidation.outcome.${outcome}`)}
    </span>
  );
}
