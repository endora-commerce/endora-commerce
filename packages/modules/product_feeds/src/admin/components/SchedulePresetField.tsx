import { useMemo, useState, type ReactNode } from 'react';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import {
  SCHEDULE_PRESETS,
  builderFromCron,
  cronExpressionProblem,
  describeCronExpression,
  isValidCronExpression,
  presetForCron,
} from '@endora-commerce/contracts';
import { Input, Label, Select } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { CronBuilderField } from './CronBuilderField.js';

/**
 * How often the feed regenerates — ux-design §2.2 (FR-031).
 *
 * The design rule this implements is "never make a merchandiser write cron".
 * A short preset `Select` covers what almost everyone wants; *Custom…* reveals
 * the raw expression with a **live plain-language echo** underneath, so an
 * operator who does write cron can read back what they actually asked for
 * before saving.
 *
 * Three deliberate behaviours:
 *
 *  - **Validation on blur, never on the first keystroke** (Postel). `0 *` is
 *    not a mistake, it is someone half way through typing `0 * * * *`, and
 *    shouting at them mid-word trains people to ignore the message.
 *  - **The echo and the error are never on screen together.** An invalid
 *    expression has no meaning to echo, so the field shows the error instead.
 *  - **`Next run` is always visible**, including the honest "once you save this
 *    schedule" before the server has computed one. Occurrence times come from
 *    BullMQ via `nextRunAt`; nothing here evaluates cron, because DST
 *    arithmetic belongs to one implementation and it is not this one.
 *
 * An error names the field that is wrong ("The hour must be between 0 and
 * 23."), from the same sentences the API answers with (issue #3271). A feed
 * stored before the API refused such schedules may hold one that can never
 * run: it opens with that error already shown, and with the sentence saying it
 * never runs in place of the next run, so the operator learns why nothing is
 * generated without being stopped from saving anything else. One that names a
 * value twice in a field ran until BullMQ 6 began refusing it (issue #2950), so
 * its sentence says the feed has stopped rather than that it never ran.
 */

export interface FeedScheduleValue {
  cron: string;
  timezone: string;
}

export interface SchedulePresetFieldProps {
  value: FeedScheduleValue | null;
  onChange: (next: FeedScheduleValue | null) => void;
  /** Server-computed next occurrence, ISO-8601. Null while unscheduled or unsaved. */
  nextRunAt?: string | null;
  /** FR-033 — the run usually takes longer than half the interval. */
  tooTight?: boolean;
  disabled?: boolean;
  disabledTitle?: string | undefined;
  /** The server's refusal of the schedule, already in the operator's language. */
  serverError?: string | null;
}

const NEVER = 'never';
const CUSTOM = 'custom';
const CUSTOM_MODES = ['build', 'write'] as const;

/**
 * A short, curated list. The platform default is the one the operator's own
 * browser reports, so the common case needs no thought; the rest exist because
 * a merchant's business timezone is not always their laptop's.
 */
function timezoneOptions(current: string): string[] {
  const detected = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const base = ['UTC', 'Europe/Warsaw', 'Europe/London', 'Europe/Berlin', 'America/New_York'];
  return [...new Set([detected, current, ...base].filter((tz) => tz.trim() !== ''))];
}

export function defaultTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function SchedulePresetField(props: SchedulePresetFieldProps): ReactNode {
  const { value, onChange, nextRunAt = null, tooTight = false, disabled = false, serverError = null } = props;
  const t = useTranslation('product_feeds');
  const { language } = useTranslationContext();

  const activePreset = value === null ? NEVER : (presetForCron(value.cron) ?? CUSTOM);
  const [mode, setMode] = useState<string>(activePreset);
  const [draftCron, setDraftCron] = useState(value?.cron ?? '');
  // A stored schedule that can never run is shown as wrong from the start:
  // there is no typing to wait for, and it is the reason the feed is idle.
  const storedInvalid = value !== null && !isValidCronExpression(value.cron);
  // A value named twice in one field ran until BullMQ 6 refused it (issue
  // #2950): the feed was generated and has stopped, which the sentence says.
  const storedRepeated =
    value !== null && storedInvalid && (cronExpressionProblem(value.cron)?.code.endsWith('_value_repeated') ?? false);
  const [showError, setShowError] = useState(storedInvalid);
  /**
   * Which half of *Custom* is showing. Seeded from the schedule already saved:
   * an expression the builder cannot represent (a step, a list, a range) opens
   * on the text input, because opening on dropdowns that cannot show it would
   * misreport the operator's own schedule back to them.
   */
  const [customMode, setCustomMode] = useState<'build' | 'write'>(() =>
    value === null || builderFromCron(value.cron) !== null ? 'build' : 'write',
  );

  const timezone = value?.timezone ?? defaultTimezone();
  const zones = useMemo(() => timezoneOptions(timezone), [timezone]);

  const problem = draftCron.trim() === '' ? null : cronExpressionProblem(draftCron);
  const customValid = problem === null;
  const echo = describeCronExpression(draftCron);

  const selectPreset = (next: string): void => {
    setMode(next);
    setShowError(false);
    if (next === NEVER) {
      onChange(null);
      return;
    }
    if (next === CUSTOM) {
      // Seed the input from whatever is configured, so switching to Custom
      // shows the current schedule rather than an empty box.
      setDraftCron(value?.cron ?? '');
      return;
    }
    const preset = SCHEDULE_PRESETS.find((p) => p.id === next);
    if (preset) onChange({ cron: preset.cron, timezone });
  };

  const commitCustom = (): void => {
    setShowError(true);
    if (draftCron.trim() !== '' && isValidCronExpression(draftCron)) {
      onChange({ cron: draftCron.trim(), timezone });
    }
  };

  return (
    <div className="flex flex-col gap-4" title={props.disabledTitle}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="feed-schedule-preset">{t('feeds.schedule.preset')}</Label>
        <Select
          id="feed-schedule-preset"
          value={mode}
          disabled={disabled}
          title={props.disabledTitle}
          onChange={(e) => selectPreset(e.target.value)}
        >
          <option value={NEVER}>{t('feeds.schedule.preset.never')}</option>
          {SCHEDULE_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {t(`feeds.schedule.preset.${preset.id}`)}
            </option>
          ))}
          <option value={CUSTOM}>{t('feeds.schedule.preset.custom')}</option>
        </Select>
      </div>

      {mode !== NEVER && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="feed-schedule-timezone">{t('feeds.schedule.timezone')}</Label>
          <Select
            id="feed-schedule-timezone"
            value={timezone}
            disabled={disabled}
            title={props.disabledTitle}
            onChange={(e) => {
              const cron = value?.cron ?? draftCron.trim();
              if (cron !== '' && isValidCronExpression(cron)) {
                onChange({ cron, timezone: e.target.value });
              }
            }}
          >
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </Select>
        </div>
      )}

      {mode === CUSTOM && (
        <div className="flex flex-col gap-3">
          {/* Two ways in, because the two audiences are different: an operator
              who does not know cron needs the dropdowns, and one who does finds
              them slower than typing. Neither is hidden behind the other. */}
          <fieldset>
            {/* A choice of input method, not a page section: a radio group, with
                the browser's own arrow keys (issue #1491). It sits inside the
                feed page's Settings tab, where a second tab strip is not allowed. */}
            <legend className="mb-1.5 text-sm font-medium">{t('feeds.schedule.custom.mode')}</legend>
            <div className="flex flex-wrap gap-x-6">
              {CUSTOM_MODES.map((id) => (
                <label key={id} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
                  <input
                    type="radio"
                    name="feed-schedule-custom-mode"
                    className="h-4 w-4 accent-primary"
                    checked={customMode === id}
                    disabled={disabled}
                    onChange={(): void => setCustomMode(id)}
                  />
                  {t(`feeds.schedule.custom.${id}`)}
                </label>
              ))}
            </div>
          </fieldset>

          {customMode === 'build' ? (
            <CronBuilderField
              cron={draftCron}
              disabled={disabled}
              disabledTitle={props.disabledTitle}
              onChange={(next): void => {
                setDraftCron(next);
                setShowError(false);
                // The builder can only produce valid expressions, so there is
                // nothing to wait for a blur to find out.
                onChange({ cron: next, timezone });
              }}
            />
          ) : (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="feed-schedule-cron">{t('feeds.schedule.custom')}</Label>
              <Input
                id="feed-schedule-cron"
                value={draftCron}
                placeholder="0 */4 * * *"
                disabled={disabled}
                title={props.disabledTitle}
                aria-invalid={showError && !customValid}
                aria-describedby="feed-schedule-cron-echo"
                onChange={(e) => {
                  setDraftCron(e.target.value);
                  // Postel: an expression being typed is not yet an expression
                  // that is wrong. The error waits for blur.
                  setShowError(false);
                }}
                onBlur={commitCustom}
              />
              <p
                id="feed-schedule-cron-echo"
                className={
                  showError && !customValid
                    ? 'text-sm text-destructive'
                    : 'text-sm text-muted-foreground'
                }
                role={showError && !customValid ? 'alert' : undefined}
              >
                {showError && problem !== null
                  ? t(`errors.PRODUCT_FEED_SCHEDULE_INVALID.${problem.code}`)
                  : (echo ?? t('feeds.schedule.customHint'))}
              </p>
            </div>
          )}
        </div>
      )}

      {serverError !== null && (
        <p className="text-sm text-destructive" role="alert">
          {serverError}
        </p>
      )}

      <p className={storedInvalid ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
        {mode === NEVER
          ? t('feeds.schedule.nextRun.manual')
          : storedInvalid
            ? t(storedRepeated ? 'feeds.schedule.storedRepeated' : 'feeds.schedule.storedInvalid')
            : nextRunAt
              ? t('feeds.schedule.nextRun', { when: formatDateTime(nextRunAt, language) })
              : t('feeds.schedule.nextRun.unknown')}
      </p>

      {tooTight && (
        <p className="text-sm text-amber-700" role="status">
          {t('feeds.schedule.tooTight')}
        </p>
      )}
    </div>
  );
}
