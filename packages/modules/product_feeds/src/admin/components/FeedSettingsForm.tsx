import { useRef, useState, type ReactNode } from 'react';
import type { ProductSelectionRule } from '@endora-commerce/contracts';
import {
  Button,
  Card,
  CardContent,
  Checkbox,
  EditorSection,
  Input,
  Label,
  Select,
} from '@endora-commerce/admin-kit/ui';
import { StickyFormActions } from '@endora-commerce/admin-kit/components';
import { ApiError, useAuth, useFocusFirstInvalid } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { productFeedsClient, type ProductFeedDto } from '../api.js';
import { FeedCriteriaPanel } from './FeedCriteriaPanel.js';
import { FeedPriceBookField } from './FeedPriceBookField.js';
import { SchedulePresetField, type FeedScheduleValue } from './SchedulePresetField.js';

/**
 * Feed settings — ux-design §2.2.
 *
 * Four `EditorSection`s of the tab's one card, not separate cards (issue
 * #1503, UX audit SHELL-22; the DS-03 rule, #1437: one card per editor tab,
 * sections inside it). The fifth region, a "danger zone", held nothing but the
 * on/off switch, which is reversible and not dangerous; it moved into the
 * first section, beside the name (issue #1530, CAT-20). The save's refusal and
 * its result are in the `StickyFormActions` bar with the button, the status
 * region mounted before it has anything to say (WCAG 4.1.3).
 *
 * The price region is the one with a real cross-field rule: gross prices need a
 * tax country, because a feed has no buyer to infer one from (FR-044). It also
 * carries the price book the feed is pinned to (issue #414), sent only when
 * the operator changed it — a pin to a book that no longer exists would
 * otherwise refuse every save of the other fields.
 *
 * The schedule is sent only when the operator changed it too (issue #3271): a
 * feed stored with a schedule that can never run keeps it until the operator
 * corrects it, and saving a rename is not refused for it. A refusal of the
 * schedule is shown on the schedule field rather than in the save bar.
 */

export interface FeedSettingsFormProps {
  feed: ProductFeedDto;
  onSaved: (feed: ProductFeedDto) => void;
}

export function FeedSettingsForm(props: FeedSettingsFormProps): ReactNode {
  const { feed, onSaved } = props;
  const t = useTranslation('product_feeds');
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('product_feeds:write');
  const writeTitle = canWrite ? undefined : t('permission.needWrite');

  const [name, setName] = useState(feed.name);
  const [enabled, setEnabled] = useState(feed.enabled);
  const [presentation, setPresentation] = useState(feed.pricePresentation);
  const [taxCountry, setTaxCountry] = useState(feed.taxCountry ?? '');
  const [priceListId, setPriceListId] = useState<string | null>(feed.priceListId);
  const [selectionRule, setSelectionRule] = useState<ProductSelectionRule>(
    feed.selectionRule ?? { kind: 'all' },
  );
  const [earlyRun, setEarlyRun] = useState(feed.earlyRunOnChange);
  const [schedule, setSchedule] = useState<FeedScheduleValue | null>(feed.schedule);
  const [error, setError] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Issue #3808 — a condition holds values that must not be saved. */
  const ruleInvalid = useRef(false);
  const { containerRef, refuse } = useFocusFirstInvalid<HTMLDivElement>();
  const tCore = useTranslation('core');

  const grossWithoutCountry = presentation === 'gross' && taxCountry.trim() === '';

  const save = async (): Promise<void> => {
    const ruleChanged = JSON.stringify(selectionRule) !== JSON.stringify(feed.selectionRule ?? { kind: 'all' });
    // The rest of a feed can be saved around a stored rule that needs a decision; switching the feed on cannot.
    if (ruleInvalid.current && (ruleChanged || (enabled && !feed.enabled))) {
      setSavedMessage(null);
      setError(tCore('ruleBuilder.values.invalid'));
      refuse();
      return;
    }
    setBusy(true);
    setError(null);
    setScheduleError(null);
    setSavedMessage(null);
    // Spec 202 FR-110 — what the file selects or prices is sent only when the operator changed it, so
    // a rename or a schedule change carries none of it (an administrator with restricted product
    // visibility may save those, and is refused a change to the rest). The presentation and the tax
    // country travel together: a gross price needs its country.
    const nextTaxCountry = presentation === 'gross' ? taxCountry.trim().toUpperCase() : null;
    const pricesChanged =
      presentation !== feed.pricePresentation ||
      (presentation === 'gross' && nextTaxCountry !== (feed.taxCountry ?? null));
    const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(feed.schedule);
    try {
      const result = await productFeedsClient.update(feed.id, {
        name: name.trim(),
        enabled,
        ...(pricesChanged ? { pricePresentation: presentation, taxCountry: nextTaxCountry } : {}),
        ...(priceListId !== feed.priceListId ? { priceListId } : {}),
        ...(ruleChanged ? { selectionRule } : {}),
        ...(scheduleChanged ? { schedule } : {}),
        ...(earlyRun !== feed.earlyRunOnChange ? { earlyRunOnChange: earlyRun } : {}),
      });
      onSaved(result.data);
      setSavedMessage(t('feeds.settings.saved'));
    } catch (err) {
      // A refusal is shown in its own words (the server's translated sentence), without its code;
      // one about the schedule under the schedule, where the operator corrects it.
      if (err instanceof ApiError && isScheduleRefusal(err)) {
        setScheduleError(err.envelope.error.message);
        return;
      }
      setError(err instanceof ApiError ? err.envelope.error.message : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={containerRef} className="flex flex-col gap-4">
      <Card>
        <CardContent className="space-y-(--section-gap)">
          <EditorSection title={t('feeds.settings.binding')} contentClassName="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="feed-name">{t('feeds.create.name')}</Label>
              <Input
                id="feed-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!canWrite}
                title={writeTitle}
              />
            </div>
            <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
              <Checkbox
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                disabled={!canWrite}
                title={writeTitle}
              />
              {t('feeds.settings.enabled')}
            </label>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">{t('feeds.create.channel')}</dt>
                <dd>{feed.salesChannelCode}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('feeds.create.language')}</dt>
                <dd>{feed.languageCode}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('feeds.create.template')}</dt>
                <dd>{feed.feedTemplateName}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('feeds.settings.prices')}</dt>
                <dd>{feed.currencyCode}</dd>
              </div>
            </dl>
          </EditorSection>

          <EditorSection title={t('feeds.settings.prices')} contentClassName="flex flex-col gap-4">
            <FeedPriceBookField
              feedId={feed.id}
              pinnedId={feed.priceListId}
              value={priceListId}
              onChange={setPriceListId}
              disabled={!canWrite}
              disabledTitle={writeTitle}
            />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="feed-price-presentation">{t('feeds.settings.presentation')}</Label>
              <Select
                id="feed-price-presentation"
                value={presentation}
                onChange={(e) => setPresentation(e.target.value as 'net' | 'gross')}
                disabled={!canWrite}
                title={writeTitle}
              >
                <option value="net">{t('feeds.settings.presentation.net')}</option>
                <option value="gross">{t('feeds.settings.presentation.gross')}</option>
              </Select>
            </div>
            {presentation === 'gross' && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="feed-tax-country">{t('feeds.settings.taxCountry')}</Label>
                <Input
                  id="feed-tax-country"
                  value={taxCountry}
                  className="w-20 uppercase"
                  maxLength={2}
                  autoComplete="off"
                  onChange={(e) => setTaxCountry(e.target.value)}
                  aria-invalid={grossWithoutCountry}
                  aria-describedby={grossWithoutCountry ? 'feed-tax-country-error' : undefined}
                  disabled={!canWrite}
                  title={writeTitle}
                />
                {grossWithoutCountry && (
                  <p id="feed-tax-country-error" className="text-xs text-destructive">
                    {t('feeds.settings.taxCountry.required')}
                  </p>
                )}
              </div>
            )}
          </EditorSection>

          <EditorSection title={t('feeds.settings.criteria')}>
            <FeedCriteriaPanel
              salesChannelId={feed.salesChannelId}
              value={selectionRule}
              onChange={setSelectionRule}
              onInvalidChange={(invalid) => {
                ruleInvalid.current = invalid;
              }}
              disabled={!canWrite}
              disabledTitle={writeTitle}
            />
          </EditorSection>

          <EditorSection title={t('feeds.settings.schedule')} contentClassName="flex flex-col gap-4">
            <SchedulePresetField
              value={schedule}
              onChange={(next): void => {
                setSchedule(next);
                setScheduleError(null);
              }}
              serverError={scheduleError}
              nextRunAt={feed.nextRunAt}
              tooTight={feed.scheduleTooTightWarning}
              disabled={!canWrite}
              disabledTitle={writeTitle}
            />
            <div className="flex flex-col gap-1.5">
              <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
                <Checkbox
                  checked={earlyRun}
                  onChange={(e) => setEarlyRun(e.target.checked)}
                  disabled={!canWrite}
                  title={writeTitle}
                  aria-describedby="feed-early-run-hint"
                />
                {t('feeds.settings.earlyRun')}
              </label>
              <p id="feed-early-run-hint" className="max-w-prose text-xs text-muted-foreground">
                {t('feeds.settings.earlyRun.hint')}
              </p>
            </div>
          </EditorSection>
        </CardContent>
      </Card>

      {/* The refusal and the result sit in the bar with the button that caused them (Doherty). */}
      <StickyFormActions
        error={error}
        status={savedMessage}
        primary={
          <Button
            onClick={() => void save()}
            disabled={!canWrite || busy || grossWithoutCountry}
            aria-busy={busy}
            title={writeTitle}
          >
            {t('feeds.settings.save')}
          </Button>
        }
      />
    </div>
  );
}

/** A refusal whose `details.field` is the schedule or inside it (`schedule.cron`). */
function isScheduleRefusal(error: ApiError): boolean {
  const details = error.envelope.error.details;
  if (details === null || typeof details !== 'object' || Array.isArray(details)) return false;
  const field = (details as { field?: unknown }).field;
  return typeof field === 'string' && (field === 'schedule' || field.startsWith('schedule.'));
}
