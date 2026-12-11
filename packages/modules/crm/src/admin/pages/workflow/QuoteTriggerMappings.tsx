import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { OpportunityWorkflow, QuoteTriggerMappings as QuoteTriggerMappingsData } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  EditorSection,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { StickyFormActions, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmApi } from '../../api.js';
import { errorMessage, workflowStatusLabel } from '../../lib/labels.js';

/**
 * `specs/209-quote-led-crm/` T071, FR-040 — *Quote triggers*: which stage a quote's progress
 * moves its Opportunity to. One row per trigger — the seven built in and any another module
 * registered — each with the stage it moves to, or none (FR-040: unmapped moves nothing). The
 * `OrderStatusMappings` pattern: a draft, one *Save* for the whole set (`PUT` replaces it), the
 * unsaved-changes guard.
 *
 * The section exists in quote-led mode only (its tab is not offered otherwise); reached anyway,
 * the server's `409 CRM_QUOTE_LED_OFF` is the state shown — the mode is off, or the Quote Requests
 * module is not installed (`details.reason = 'quote_requests_absent'`), which says what to do.
 */
type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'off'; readonly reason: 'mode_off' | 'quote_requests_absent' }
  | { readonly kind: 'ready'; readonly data: QuoteTriggerMappingsData };

function offReason(error: unknown): 'mode_off' | 'quote_requests_absent' | null {
  if (!(error instanceof ApiError) || error.envelope.error.code !== 'CRM_QUOTE_LED_OFF') return null;
  const details = (error.envelope.error as { details?: { reason?: unknown } }).details;
  return details?.reason === 'quote_requests_absent' ? 'quote_requests_absent' : 'mode_off';
}

function draftOf(data: QuoteTriggerMappingsData): Record<string, string> {
  return Object.fromEntries(data.mappings.map((mapping) => [mapping.triggerCode, mapping.opportunityStatusCode]));
}

export function QuoteTriggerMappings(props: { workflow: OpportunityWorkflow; language: string }): ReactNode {
  const { workflow, language } = props;
  const t = useTranslation('crm');
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setPhase({ kind: 'loading' });
    try {
      const data = await crmApi.getQuoteTriggerMappings(language);
      setPhase({ kind: 'ready', data });
      setDraft(draftOf(data));
    } catch (failure) {
      const reason = offReason(failure);
      setPhase(
        reason === null
          ? { kind: 'failed', message: errorMessage(failure, t('quoteTriggers.error.load'), t) }
          : { kind: 'off', reason },
      );
    }
  }, [t, language]);

  useEffect(() => {
    void load();
  }, [load]);

  const statuses = useMemo(
    () => [...workflow.statuses].sort((a, b) => a.weight - b.weight || a.code.localeCompare(b.code)),
    [workflow.statuses],
  );

  const saved = phase.kind === 'ready' ? draftOf(phase.data) : {};
  const key = (value: Record<string, string>): string =>
    JSON.stringify(
      Object.entries(value)
        .filter(([, code]) => code !== '')
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  const dirty = phase.kind === 'ready' && key(draft) !== key(saved);

  const save = async (): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = await crmApi.setQuoteTriggerMappings({
        mappings: Object.entries(draft)
          .filter(([, code]) => code !== '')
          .map(([triggerCode, opportunityStatusCode]) => ({ triggerCode, opportunityStatusCode })),
      }, language);
      setPhase({ kind: 'ready', data });
      setDraft(draftOf(data));
      setNotice(t('workflow.mapping.saved'));
      return true;
    } catch (failure) {
      const reason = offReason(failure);
      if (reason !== null) {
        setPhase({ kind: 'off', reason });
        return false;
      }
      setError(errorMessage(failure, t('workflow.error.save'), t));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const guard = useUnsavedChangesGuard({
    dirty,
    onSave: save,
    onDiscard: (): void => setDraft(saved),
  });

  if (phase.kind === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('quoteTriggers.loading')}
      </p>
    );
  }
  if (phase.kind === 'failed') {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>{phase.message}</span>
          <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={(): void => void load()}>
            {t('quoteTabs.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (phase.kind === 'off') {
    return (
      <Alert variant="warning">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {phase.reason === 'quote_requests_absent' ? t('quoteTriggers.needsQuoteRequests') : t('quoteTriggers.modeOff')}
          </span>
          {phase.reason === 'quote_requests_absent' ? (
            <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" asChild>
              <Link to="/platform/modules">{t('quoteTriggers.openModules')}</Link>
            </Button>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <>
      <Card>
        <CardContent className="space-y-(--section-gap)">
          <EditorSection title={t('quoteTriggers.title')} description={t('quoteTriggers.description')}>
            <Table aria-label={t('quoteTriggers.title')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('quoteTriggers.col.trigger')}</TableHead>
                  <TableHead>{t('quoteTriggers.col.stage')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {phase.data.triggers.map((trigger) => {
                  const value = draft[trigger.code] ?? '';
                  // A mapping to a stage since deleted keeps its row readable.
                  const stale = value !== '' && !statuses.some((status) => status.code === value);
                  return (
                    <TableRow key={trigger.code}>
                      <TableCell>
                        <span className="font-medium">{trigger.label}</span>
                        {trigger.builtIn ? null : (
                          <Badge variant="outline" className="ml-2 font-normal">
                            {t('quoteTriggers.fromModule', { module: trigger.owner })}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <Select
                          className="max-w-sm"
                          value={value}
                          disabled={busy}
                          aria-label={t('quoteTriggers.stageFor', { trigger: trigger.label })}
                          onChange={(event): void => {
                            setNotice(null);
                            setDraft((previous) => ({ ...previous, [trigger.code]: event.target.value }));
                          }}
                        >
                          <option value="">{t('quoteTriggers.none')}</option>
                          {stale ? <option value={value}>{t('workflow.mapping.unknown', { code: value })}</option> : null}
                          {statuses.map((status) => (
                            <option key={status.code} value={status.code}>
                              {workflowStatusLabel(status, language)}
                            </option>
                          ))}
                        </Select>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </EditorSection>
        </CardContent>
      </Card>
      <StickyFormActions
        desktop="sticky"
        dirty={dirty}
        error={error}
        status={notice}
        primary={
          <Button
            className="min-h-11 sm:min-h-9"
            disabled={!dirty || busy}
            aria-busy={busy}
            onClick={(): void => void save()}
          >
            {t('workflow.mapping.save')}
          </Button>
        }
      />
      {guard.dialog}
    </>
  );
}
