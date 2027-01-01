import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Calculator, PencilLine } from 'lucide-react';
import type {
  OpportunityDetail,
  OpportunityExcludedDocument,
  OpportunityValueMode,
} from '@endora-commerce/contracts';
import { ApiError, useAuth } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, Input } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { crmApi } from '../api.js';
import { errorMessage, moneyLabel, normaliseAmount } from '../lib/labels.js';
import { useOpportunityUpdate } from '../lib/use-opportunity-update.js';
import { InlineEdit } from '@endora-commerce/admin-kit/components';
import { useReturnHere } from '../lib/return-here.js';

/** The workflow screen's section that says which statuses count (issue #1561). */
const VALUE_COUNTING_LINK = '/crm/workflow#value-counting';

/** The reasons a counting document is left out that this screen has a sentence for. */
const KNOWN_REASONS: ReadonlySet<string> = new Set(['currency_mismatch']);

export interface OpportunityValueProps {
  opportunity: OpportunityDetail;
  /** `crm:write` — without it the value is shown and its mode cannot be changed. */
  canWrite: boolean;
  onChange: (next: OpportunityDetail) => void;
  reload: () => Promise<void>;
  /** A form override's label (`specs/193-admin-form-extensions/` WP-E4), in place of the screen's own. */
  label?: string;
  /** A form override's help (D-300.59): behind a help tip beside the fact; its text describes its *Edit* button and its control. */
  help?: string;
}

/**
 * The value of an Opportunity and where it comes from (User Story 8,
 * FR-030 – FR-033): the figure, whether it is typed in or computed from the
 * linked documents, and — for a computed one — the documents that would count
 * but were left out, each with the reason. Where the figure comes from is one
 * line; which statuses count is configured on the workflow screen, and the
 * line links there for whoever may change it.
 *
 * **Switching the mode is one press and loses nothing.** The typed estimate is
 * kept while the value is computed, shown beside it, and is back the moment the
 * mode is switched again. In manual mode the amount itself is edited where it
 * is read (`specs/158-crm-opportunity-inline-editing/`, FR-001). The switch sends the version it was read at: when somebody changed
 * the Opportunity meanwhile it is read again and the operator is told, instead
 * of a mode being set on a state they have not seen.
 *
 * It is one labelled fact of the screen's sidebar — a group under an `h3`, not
 * a landmark of its own — so the figure, its mode and the switch stack in a
 * narrow column.
 *
 * A document is named by its number when the link carries one, and links to its
 * own screen; one this reader cannot see is named by its kind alone.
 */
export function OpportunityValue(props: OpportunityValueProps): ReactNode {
  const returnHere = useReturnHere();
  const { opportunity, onChange, reload } = props;
  // `specs/209-quote-led-crm/` T070 — a quote's value is computed from the quote and its order:
  // shown, never edited, and its mode is not offered.
  const canWrite = props.canWrite && opportunity.quoteRequest === undefined;
  const { language } = useTranslationContext();
  const t = useTranslation('crm');
  // Which statuses count is `crm:configure`'s to change: only its holder is sent there.
  const canConfigure = useAuth().hasPermission('crm:configure');
  const headingId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const computed = opportunity.valueMode === 'computed';
  const update = useOpportunityUpdate(opportunity, onChange);
  const figure = (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {/* One unbroken line: the display box breaks anywhere, a figure must not (#1567). */}
      <span className="whitespace-nowrap text-xl font-semibold tabular-nums">
        {moneyLabel(computed ? opportunity.computedValue : opportunity.manualValue, opportunity.currency, language)}
      </span>
      <Badge variant="outline" className="gap-1 font-normal">
        {computed ? (
          <Calculator aria-hidden="true" className="size-3.5" />
        ) : (
          <PencilLine aria-hidden="true" className="size-3.5" />
        )}
        {computed ? t('value.mode.computed') : t('value.mode.manual')}
      </Badge>
    </p>
  );

  const switchTo = async (valueMode: OpportunityValueMode): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      onChange(await crmApi.updateOpportunity(opportunity.id, { valueMode }, opportunity.version));
      setNotice(
        valueMode === 'computed' ? t('value.switched.computed') : t('value.switched.manual'),
      );
    } catch (failure) {
      if (
        failure instanceof ApiError &&
        failure.status === 409 &&
        failure.envelope.error.code === 'VERSION_CONFLICT'
      ) {
        await reload();
        setError(t('value.error.conflict'));
      } else {
        setError(errorMessage(failure, t('value.error.switch'), t));
      }
    } finally {
      setBusy(false);
    }
  };

  const describe = (excluded: OpportunityExcludedDocument): ReactNode => {
    const link = opportunity.links.find(
      (item) => item.documentKind === excluded.kind && item.documentId === excluded.id,
    );
    const kind = t(`value.excluded.kind.${excluded.kind}`);
    const reason = KNOWN_REASONS.has(excluded.reason)
      ? t(`value.excluded.reason.${excluded.reason}`, { currency: opportunity.currency })
      : t('value.excluded.reason.other');
    const to = returnHere(excluded.kind === 'order' ? `/orders/${excluded.id}` : `/quote-requests/${excluded.id}`);
    return (
      <>
        <span className="font-medium">
          {kind}{' '}
          {link?.available && link.number ? (
            <Link to={to} className="text-primary underline-offset-4 hover:underline">
              {link.number}
            </Link>
          ) : null}
        </span>
        {link?.available && link.total ? (
          <span className="tabular-nums text-muted-foreground">
            {' '}
            ({moneyLabel(link.total, link.currency ?? opportunity.currency, language)})
          </span>
        ) : null}
        {link?.available && link.total && link.agreement && link.agreement !== 'agreed' ? (
          <Badge variant="outline" className="ml-1 font-normal">
            {t(link.agreement === 'partial' ? 'links.quote.partiallyAgreed' : 'links.quote.notYetAgreed')}
          </Badge>
        ) : null}
        <span>{' — '}{reason}</span>
      </>
    );
  };

  return (
    <div role="group" aria-labelledby={headingId} className="space-y-2" aria-busy={busy}>
      {/*
        * Stacked, not a row: in the 20rem sidebar a row gave the switch its
        * full width and squeezed the figure to one character per line (#1567).
        */}
      <div className="space-y-2">
        <div className="space-y-0.5">
          <h3 id={headingId} className="text-xs font-normal text-muted-foreground">
            {props.label ?? t('value.title')}
          </h3>
          {/* A typed estimate is edited where it is read; a computed one is the documents'. */}
          <InlineEdit<string>
            label={props.label ?? t('value.title')}
            labelVisible={false}
            canEdit={canWrite && !computed}
            {...(props.help === undefined ? {} : { help: props.help })}
            display={figure}
            initial={(): string => opportunity.manualValue ?? ''}
            validate={(draft): string | null =>
              draft.trim() !== '' && normaliseAmount(draft.trim()) === null
                ? t('opportunity.create.error.value')
                : null
            }
            unchanged={(draft): boolean =>
              (draft.trim() === '' ? null : normaliseAmount(draft.trim())) === (opportunity.manualValue ?? null)
            }
            save={(draft): Promise<void> =>
              update({ manualValue: draft.trim() === '' ? null : normaliseAmount(draft.trim()) })
            }
            editor={({ id, draft, setDraft, busy, errorId, describedBy }): ReactNode => (
              <div className="space-y-1">
                <Input
                  id={id}
                  inputMode="decimal"
                  value={draft}
                  disabled={busy}
                  aria-invalid={errorId !== undefined}
                  aria-describedby={[`${id}-hint`, describedBy].filter(Boolean).join(' ')}
                  onChange={(event): void => setDraft(event.target.value)}
                />
                <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                  {t('opportunity.edit.valueHint', { currency: opportunity.currency })}
                </p>
              </div>
            )}
          />
        </div>
        {canWrite ? (
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-9"
            disabled={busy}
            aria-busy={busy}
            onClick={(): void => void switchTo(computed ? 'manual' : 'computed')}
          >
            {computed ? t('value.switch.toManual') : t('value.switch.toComputed')}
          </Button>
        ) : null}
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {computed ? (
        <p className="text-xs text-muted-foreground">
          {t('value.hint.computed')}
          {canConfigure ? (
            <>
              {' '}
              <Link
                to={VALUE_COUNTING_LINK}
                className="text-primary underline underline-offset-4 hover:no-underline"
              >
                {t('value.hint.configure')}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}

      {computed && opportunity.manualValue !== null ? (
        <p className="text-sm text-muted-foreground">
          {t('value.estimateKept', {
            amount: moneyLabel(opportunity.manualValue, opportunity.currency, language),
          })}
        </p>
      ) : null}

      {computed && opportunity.excludedDocuments.length > 0 ? (
        <div className="space-y-1">
          <h4 className="text-sm font-medium">{t('value.excluded.title')}</h4>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {opportunity.excludedDocuments.map((excluded) => (
              <li key={`${excluded.kind}:${excluded.id}`}>{describe(excluded)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Mounted before it has text, so the announcement is reliable. */}
      <p role="status" className="sr-only">
        {notice}
      </p>
    </div>
  );
}
